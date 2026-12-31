"""PiDeck protocol 2 peer. Embedded with include_str!, no user Python paths."""
import hashlib
import itertools
import json
import os
import struct
import sys

try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, Gio, GLib
    State = Atspi.StateType
except (ImportError, ValueError, OSError):
    Atspi = None


class Failure(Exception):
    pass


def require(ok, code='gone'):
    if not ok:
        raise Failure(code)


def lock_state():
    # Unknown is not unlocked. Never start a screen saver to query its state.
    def call(bus, name, path, interface, method, args=None):
        return Gio.bus_get_sync(bus, None).call_sync(
            name, path, interface, method, args, None,
            Gio.DBusCallFlags.NO_AUTO_START, 800, None).unpack()[0]

    unlocked = False
    try:
        props = call(Gio.BusType.SYSTEM, 'org.freedesktop.login1',
                     '/org/freedesktop/login1/session/auto',
                     'org.freedesktop.DBus.Properties', 'GetAll',
                     GLib.Variant('(s)', ('org.freedesktop.login1.Session',)))
        if props.get('Active') is not True or props.get('Type') not in ('x11', 'wayland'):
            return 'session'
        if props.get('LockedHint') is True:
            return 'locked'
        unlocked = props.get('LockedHint') is False
    except GLib.Error:
        pass
    for service, path in (('org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver'),
                          ('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver')):
        try:
            active = call(Gio.BusType.SESSION, service, path, service, 'GetActive')
        except GLib.Error as error:
            if not (error.matches(Gio.dbus_error_quark(), Gio.DBusError.SERVICE_UNKNOWN)
                    or error.matches(Gio.dbus_error_quark(), Gio.DBusError.NAME_HAS_NO_OWNER)):
                return 'session'
            continue
        if active is True:
            return 'locked'
        unlocked |= active is False
    return None if unlocked else 'session'


def desktop():
    if Atspi is None:
        raise Failure('dependencies')
    require((os.getenv('DISPLAY') or os.getenv('WAYLAND_DISPLAY')) and
            os.getenv('DBUS_SESSION_BUS_ADDRESS'), 'session')
    reason = lock_state()
    if reason:
        raise Failure(reason)
    require(Atspi.init() in (0, 1), 'accessibility')  # 1: already initialized
    Atspi.set_timeout(1000, 2000)
    context = GLib.MainContext.default()
    for _ in range(128):
        if not context.iteration(False):
            break
    root = Atspi.get_desktop(0)
    require(root is not None and root.get_child_count() >= 0, 'accessibility')
    return root


PARENT = os.getppid()


def process(pid):
    require(type(pid) is int and pid > 0 and pid not in (os.getpid(), PARENT))
    base = f'/proc/{pid}'
    info = os.stat(base)
    require(info.st_uid == os.getuid() == os.geteuid())
    exe = os.readlink(base + '/exe')
    bundle = os.path.basename(exe)
    require(os.path.isabs(exe) and bundle and not bundle.endswith(' (deleted)')
            and 'pideck' not in bundle.casefold() and bundle.isprintable())
    # Keep the proc identity local; only the executable basename goes on the wire.
    return info.st_ino, exe


def states(node, pid):
    node.clear_cache()
    require(node.get_process_id() == pid)
    state = node.get_state_set()
    require(not state.contains(State.DEFUNCT) and not state.contains(State.STALE))
    return state.contains


def visible(has):
    return has(State.SHOWING) and has(State.VISIBLE) and not has(State.ICONIFIED)


def enabled(has):
    return has(State.ENABLED) and has(State.SENSITIVE)


def children(node, limit):
    count = node.get_child_count()
    require(0 <= count <= limit)
    for index in range(count):
        child = node.get_child_at_index(index)
        require(child is not None)
        yield child


def application(app):
    app.clear_cache()
    pid = app.get_process_id()
    identity = process(pid)
    bundle = os.path.basename(identity[1])
    name = app.get_name() or bundle
    require('pideck' not in name.casefold())
    windows = {}
    for node in children(app, 256):
        has = states(node, pid)
        require(node.get_parent() == app)
        if node.get_role_name() not in ('frame', 'window', 'dialog', 'alert', 'file chooser'):
            continue
        windows[node] = dict(title=node.get_name() or '', onScreen=visible(has),
                             unavailable=not enabled(has))
    return (pid, identity, name), windows


ROLES = {'push button': 'Button', 'toggle button': 'Button', 'button': 'Button',
         'entry': 'TextField', 'label': 'Text', 'paragraph': 'Text', 'text': 'Text',
         'check box': 'CheckBox', 'radio button': 'RadioButton'}


def inspect(node, pid):
    has = states(node, pid)
    role = node.get_role_name()
    if (not visible(has) or not role or role in ('invalid', 'unknown')
            or 'password' in role.casefold() or node.get_role() == Atspi.Role.PASSWORD_TEXT):
        return None
    attrs = node.get_attributes()
    if any('password' in value.casefold() for value in attrs.values()):
        return None
    kind = ROLES.get(role, role.title().replace(' ', ''))
    if role == 'text' and has(State.EDITABLE):
        kind = 'TextField'
    return kind, has


def element(node, kind, has, label_filter=None):
    label = node.get_name() or ''
    if label_filter is not None and label != label_filter:
        return None
    item = dict(role=kind, label=label, enabled=enabled(has))
    if node.get_component_iface():
        rect = node.get_extents(Atspi.CoordType.WINDOW)
        item['at'] = [rect.x, rect.y, rect.width, rect.height]
    if kind in ('TextField', 'Text') and node.get_text_iface():
        item['value'] = node.get_text(0, 4097)
    if has(State.EDITABLE):
        item['editable'] = not has(State.READ_ONLY)
    if has(State.CHECKABLE):
        item['checked'] = has(State.CHECKED)
    return item


def fingerprint(item):
    return hashlib.sha256(json.dumps(item, sort_keys=True).encode()).digest()


class Driver:
    def __init__(self):
        # Pin the actual AT-SPI proxies, not child indexes, titles or recycled PIDs.
        self.ids = itertools.count(1)
        self.windows = {}
        self.paths = {}  # Preserve raw refs for Rust's post-replacement readback.
        self.refs = {}

    def apps(self, root):
        apps, current = [], {}
        for app in children(root, 512):
            try:
                key, windows = application(app)
            except (Failure, OSError, GLib.Error):
                continue
            if not windows:
                continue
            pid, identity, name = key
            listing = []
            for node, info in windows.items():
                target = (app, pid, identity, node)
                number = self.windows[target][0] if target in self.windows else next(self.ids)
                current[target] = (number, name, windows)
                listing.append(dict(info, window=number))
            apps.append(dict(pid=pid, bundle=os.path.basename(identity[1]), app=name, windows=listing))
        self.refs.clear()
        self.windows = current
        return dict(apps=apps)

    def target(self, root, cmd):
        number = cmd.get('window')
        require(type(number) is int)
        for (app, pid, identity, node), (wid, name, old) in self.windows.items():
            if wid != number:
                continue
            require(cmd.get('app') == str(pid) and app in children(root, 512))
            now, windows = application(app)
            require(now == (pid, identity, name) and windows.keys() == old.keys()
                    and windows[node] == old[node])
            require(not windows[node]['unavailable'], 'disabled')
            require(windows[node]['onScreen'], 'not_on_screen')
            return node, pid, dict(windows[node], window=wid), identity
        raise Failure('gone')

    def tree(self, cmd, window, pid, info, identity):
        old, self.paths = self.paths, {}
        self.refs = {}
        result = dict(window=info, elements=[], truncated=False)
        budget = 1024

        def walk(parent, path):
            nonlocal budget
            count = parent.get_child_count()
            if count < 0 or (count and len(path) >= 32):
                result['truncated'] = True
                return
            for index in range(count):
                if not budget or len(result['elements']) >= 256:
                    result['truncated'] = True
                    return
                budget -= 1
                node = parent.get_child_at_index(index)
                require(node is not None and node.get_parent() == parent)
                details = inspect(node, pid)
                if not details:
                    continue
                kind, has = details
                here = path + ((index, node),)
                if cmd.get('role', kind) == kind:
                    item = element(node, kind, has, cmd.get('label'))
                    if item:
                        wid = info['window']
                        ref = old.get((wid, here)) or f'e{next(self.ids)}'
                        if len(item.get('value', '')) > 4096 or len(item['label']) > 512:
                            result['truncated'] = True
                            item['label'] = item['label'][:512]
                            if 'value' in item:
                                item['value'] = item['value'][:4096]
                        else:
                            self.paths[wid, here] = ref
                            self.refs[ref] = (wid, here, fingerprint(item))
                        result['elements'].append(dict(item, ref=ref))
                walk(node, here)

        walk(window, ())
        return result

    def act(self, cmd, window, pid, info, identity):
        target = self.refs.get(cmd.get('ref'))
        self.refs = {}
        require(target and target[0] == info['window'], 'no_match')
        parent = window
        for index, node in target[1]:
            require(parent.get_child_at_index(index) == node and node.get_parent() == parent)
            details = inspect(node, pid)
            require(details and enabled(details[1]), 'disabled')
            parent = node
        item = element(node, *details)
        require(fingerprint(item) == target[2] and process(pid) == identity)
        if cmd['do'] == 'press':
            require(node.get_action_iface(), 'no_action')
            action = next((i for i in range(min(16, node.get_n_actions()))
                           if node.get_action_name(i).casefold() in ('click', 'press', 'activate')), None)
            require(action is not None, 'no_action')
            require(not lock_state(), 'locked')
            require(node.do_action(action), 'no_action')
            return dict(did='pressed')
        text = cmd.get('text')
        require(cmd.get('replace') is True and isinstance(text, str) and 0 < len(text) <= 2000
                and '\0' not in text and item['role'] == 'TextField' and item.get('editable')
                and 'value' in item and node.get_editable_text_iface(), 'unsupported')
        require(not lock_state(), 'locked')
        require(node.set_text_contents(text), 'not_typed')
        return dict(did='replaced', arrived='unknown')

    def request(self, cmd):
        verb = cmd.get('do')
        require(verb in ('status', 'apps', 'tree', 'press', 'type'), 'unsupported')
        try:
            root = desktop()
        except Exception as exc:
            self.paths.clear()
            self.windows.clear()
            self.refs.clear()
            reason = str(exc) if isinstance(exc, Failure) else 'accessibility'
            if verb != 'status':
                raise Failure(reason)
            return dict(ready=False, locked=reason == 'locked', reason=reason)
        if verb == 'status':
            return dict(ready=True, locked=False)
        if verb == 'apps':
            result = self.apps(root)
            require(not lock_state(), 'locked')
            return result
        if verb == 'tree':
            result = self.tree(cmd, *self.target(root, cmd))
            self.target(root, cmd)
            require(not lock_state(), 'locked')
            return result
        require('ref' in cmd and not {'role', 'label', 'menu'} & cmd.keys(), 'unsupported')
        return self.act(cmd, *self.target(root, cmd))


HEADER = struct.Struct('<IBI')
PIECE = 65536


def send(out, tag, number, value):
    data = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()
    require(len(data) <= 8 << 20, 'failed')
    for offset in range(0, len(data), PIECE):
        chunk = data[offset:offset + PIECE]
        more = 128 if offset + PIECE < len(data) else 0
        packet = memoryview(HEADER.pack(len(chunk) + 5, tag | more, number) + chunk)
        while packet:  # -u exposes raw FileIO, which can short-write.
            written = out.write(packet)
            if not written:
                raise BrokenPipeError
            packet = packet[written:]
    out.flush()


def read_exact(source, size):
    # A pipe read may return only part of a frame, including its header.
    data = bytearray()
    while len(data) < size:
        part = source.read(size - len(data))
        if not part:
            break
        data.extend(part)
    return data


def serve(source, out):
    send(out, 1, 0, dict(protocol=2, version='linux-atspi-v1', system='linux'))
    driver = Driver()
    while True:
        previous = None
        body = bytearray()
        while True:
            header = read_exact(source, HEADER.size)
            if len(header) != HEADER.size:
                return
            size, tag, number = HEADER.unpack(header)
            if (tag not in (2, 130) or not number or (body and number != previous)
                    or not 5 < size <= 1 << 20 or len(body) + size - 5 > 1 << 20):
                return
            chunk = read_exact(source, size - 5)
            if len(chunk) != size - 5:
                return
            body.extend(chunk)
            previous = number
            if tag == 2:
                break
        try:
            send(out, 3, number, driver.request(json.loads(body)))
        except Exception as exc:
            driver.refs.clear()
            code = str(exc) if isinstance(exc, Failure) else 'failed'
            send(out, 4, number, dict(code=code, message='Request refused'))


if __name__ == '__main__':
    serve(sys.stdin.buffer, sys.stdout.buffer)
