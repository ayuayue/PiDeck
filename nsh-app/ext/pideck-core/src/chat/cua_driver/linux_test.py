"""Run: /usr/bin/python3 -IB linux_test.py. The suite never opens a desktop."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).with_name('linux.py').read_text(encoding='utf-8')
d = NS(__name__='peer')
exec(compile(SOURCE, 'linux.py', 'exec'), vars(d))


def frame(tag, number, body):
    return d.HEADER.pack(len(body) + 5, tag, number) + body


def replies(data):
    stream = io.BytesIO(data)
    result = []
    while stream.tell() < len(data):
        size, tag, number = d.HEADER.unpack(stream.read(9))
        result.append((tag, number, json.loads(stream.read(size - 5))))
    return result


class Protocol(unittest.TestCase):
    def test_embedded_without_gi(self):
        data = frame(130, 7, b'{"do":') + frame(2, 7, b'"status"}')
        data += frame(2, 8, b'{"do":"apps"}') + frame(2, 9, b'{"do":"key"}')
        output = subprocess.check_output([sys.executable, '-IBuS', '-c', SOURCE], input=data)
        hello, status, failure, unsupported = replies(output)
        self.assertEqual(hello, (1, 0, dict(protocol=2, system='linux', version='linux-atspi-v1')))
        self.assertEqual(status, (3, 7, dict(ready=False, reason='dependencies', locked=False)))
        self.assertEqual(failure[:2], (4, 8))
        self.assertEqual(unsupported[2]['code'], 'unsupported')

    def test_short_pipe_reads(self):
        class Pipe(io.BytesIO):
            def read(self, size):
                return super().read(min(2, size))

        out = io.BytesIO()
        with patch.object(d, 'Atspi', None):
            d.serve(Pipe(frame(2, 1, b'{"do":"status"}')), out)
        self.assertEqual(replies(out.getvalue())[-1][:2], (3, 1))

    def test_bad_frames(self):
        for data in (frame(130, 1, b'{') + frame(2, 2, b'}'), frame(3, 1, b'{}'),
                     d.HEADER.pack(2 << 20, 2, 1), frame(130, 1, b'')):
            out = io.BytesIO()
            d.serve(io.BytesIO(data), out)
            self.assertEqual(len(replies(out.getvalue())), 1)

    def test_process(self):
        uid = Mock(return_value=10)
        stat = NS(st_uid=10, st_ino=11)
        with patch.object(d, 'os', NS(path=os.path, getpid=lambda: 42, getuid=uid, geteuid=uid,
                                     stat=lambda _: stat, readlink=lambda _: '/bin/test')):
            self.assertEqual(d.process(99999999), (11, '/bin/test'))
            for pid in (0, None, -1, 42, d.PARENT):
                self.assertRaises(d.Failure, d.process, pid)
            stat.st_uid = 20
            self.assertRaises(d.Failure, d.process, 99999999)

    def test_unavailable(self):
        driver = d.Driver()
        with patch.dict(os.environ, {}, clear=True), patch.object(d, 'Atspi', Mock()), \
                patch.object(d, 'lock_state', return_value='locked') as lock:
            status = lambda: driver.request({'do': 'status'})
            self.assertEqual(status()['reason'], 'session')
            os.environ.update(WAYLAND_DISPLAY='wayland-test', DBUS_SESSION_BUS_ADDRESS='test')
            self.assertEqual(status(), dict(ready=False, locked=True, reason='locked'))
            self.assertRaises(d.Failure, driver.request, {'do': 'apps'})
            lock.return_value = None
            d.Atspi.init.return_value = 2
            self.assertEqual(status()['reason'], 'accessibility')


class Node:
    def __init__(self, role, name='', *children):
        self.role, self.name, self.nodes = role, name, list(children)
        for child in children:
            child.parent = self
        self.pid = 123
        self.text = 'before'
        self.attrs = {}
        self.flags = {'ENABLED', 'SENSITIVE', 'VISIBLE', 'SHOWING', 'EDITABLE'}
        self.set_text_contents = Mock(return_value=True)
        self.do_action = Mock(return_value=True)

    def clear_cache(self): pass
    def get_process_id(self): return self.pid
    def get_child_count(self): return len(self.nodes)
    def get_child_at_index(self, i): return self.nodes[i]
    def get_parent(self): return self.parent
    def get_role(self): return self.role
    def get_role_name(self): return self.role
    def get_name(self): return self.name
    def get_state_set(self): return NS(contains=self.flags.__contains__)
    def get_attributes(self): return self.attrs
    def get_component_iface(self): return None
    def get_text_iface(self): return True
    def get_text(self, start, end): return self.text[start:end]
    def get_editable_text_iface(self): return True
    def get_action_iface(self): return True
    def get_n_actions(self): return 1
    def get_action_name(self, i): return 'click'


class Controls(unittest.TestCase):
    def setUp(self):
        self.entry = Node('text', 'Name')
        self.button = Node('push button', 'Save')
        self.password = Node('password text', 'hidden', Node('text', 'secret'))
        self.password.get_name = Mock(side_effect=AssertionError)
        self.win = Node('frame', 'Example', self.entry, self.button, self.password)
        self.app = Node('application', 'Test', self.win)
        root = Node('desktop', '', self.app)
        names = 'ENABLED SENSITIVE VISIBLE SHOWING ICONIFIED EDITABLE READ_ONLY DEFUNCT STALE CHECKABLE CHECKED'
        patches = patch.multiple(d, create=True, desktop=lambda: root, lock_state=lambda: None,
                                 Atspi=NS(Role=NS(PASSWORD_TEXT='password text')),
                                 State=NS(**{k: k for k in names.split()}), GLib=NS(Error=RuntimeError),
                                 process=lambda pid: (1, '/bin/demo'))
        patches.start()
        self.addCleanup(patches.stop)
        self.request = d.Driver().request
        self.target = dict(window=self.listing()['window'], app='123')

    def listing(self):
        app, = self.request({'do': 'apps'})['apps']
        self.assertEqual(app['bundle'], 'demo')
        return app['windows'][0]

    def tree(self, **filters):
        return self.request(dict(self.target, do='tree', **filters))['elements']

    def test_ids(self):
        first = self.listing()['window']
        self.win.name = 'Renamed'
        self.assertEqual(first, self.listing()['window'])
        self.app.nodes.clear()
        self.assertEqual(self.request({'do': 'apps'})['apps'], [])
        self.app.nodes.append(self.win)
        self.assertGreater(self.listing()['window'], first)
        self.assertRaises(d.Failure, self.tree)

    def test_receipts_and_filter(self):
        field, button = self.tree()
        self.listing()
        self.assertEqual(self.tree(role='Button', label='Save'), [button])
        press = dict(self.target, do='press', ref=button['ref'])
        self.assertEqual(self.request(press), {'did': 'pressed'})
        self.assertRaises(d.Failure, self.request, press)
        self.button.do_action.assert_called_once_with(0)
        entry, = self.tree(role='TextField')
        replace = dict(self.target, do='type', ref=entry['ref'], replace=True, text='杭州')
        self.assertEqual(self.request(replace), dict(did='replaced', arrived='unknown'))
        self.entry.set_text_contents.assert_called_once_with('杭州')
        self.entry.text = '杭州'
        self.listing()
        self.assertEqual(self.tree(role='TextField')[0]['ref'], entry['ref'])

    def test_revalidate(self):
        for change in ('pid', 'parent', 'label', 'value', 'disabled', 'password', 'replacement'):
            with self.subTest(change=change), unittest.mock.patch.object(self.win, 'nodes', [self.entry]):
                ref = self.tree()[0]['ref']
                cmd = dict(self.target, do='type', ref=ref, replace=True, text='test')
                with patch.dict(vars(self.entry)):
                    if change == 'pid': self.entry.pid += 1
                    if change == 'parent': self.entry.parent = self.app
                    if change == 'label': self.entry.name = 'Other'
                    if change == 'value': self.entry.text = 'Edited'
                    if change == 'disabled': self.entry.flags = self.entry.flags - {'SENSITIVE'}
                    if change == 'password': self.entry.attrs = {'type': 'password'}
                    if change == 'replacement': self.win.nodes[0] = Node('text', 'Name')
                    self.assertRaises(d.Failure, self.request, cmd)
        self.entry.set_text_contents.assert_not_called()

    def test_session_lost_before_dispatch(self):
        field, button = self.tree()
        for reason in ('session', 'locked'):
            for command in (dict(do='press', ref=button['ref']),
                            dict(do='type', ref=field['ref'], replace=True, text='new')):
                self.tree()
                with patch.object(d, 'lock_state', return_value=reason):
                    with self.assertRaisesRegex(d.Failure, '^' + reason + '$'):
                        self.request(dict(self.target, **command))
        self.button.do_action.assert_not_called()
        self.entry.set_text_contents.assert_not_called()

    def test_denied(self):
        for action in ('key', 'screenshot', 'scroll', 'click', 'press', 'type'):
            self.assertRaises(d.Failure, self.request, dict(self.target, do=action))
        ref = self.tree()[0]['ref']
        self.assertRaises(d.Failure, self.request, dict(self.target, do='type', ref=ref, text='test'))
        self.assertRaises(d.Failure, self.request, dict(self.target, do='tree', app='456'))
        self.win.name = 'Different'
        self.assertRaises(d.Failure, self.tree)
        self.entry.set_text_contents.assert_not_called()


def isolated_gtk_smoke():
    """Manual only: run inside a private Xvfb + dbus-run-session sandbox."""
    import time
    assert os.environ['DISPLAY'] == ':81' and os.environ['HOME'] == '/tmp'
    assert d.lock_state() == 'session'  # no login manager in the sandbox
    with patch.object(d, 'lock_state', return_value=None):
        driver = d.Driver()
        assert driver.request(dict(do='status'))['ready']
        fixture = subprocess.Popen([sys.executable, '-IBu', '-c', '''
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk
w = Gtk.Window(title='Fixture')
b = Gtk.Box()
w.add(b)
e = Gtk.Entry(text='before')
b.add(e)
b.add(Gtk.Entry(visibility=False, text='secret'))
k = Gtk.Button(label='Go')
k.connect('clicked', lambda *_: w.set_title(e.get_text()))
b.add(k)
w.show_all()
Gtk.main()
'''])
        try:
            for _ in range(30):
                time.sleep(.1)
                apps = driver.request(dict(do='apps'))['apps']
                if apps:
                    break
            app, = apps
            assert app['pid'] == fixture.pid and '/' not in app['bundle']
            target = dict(app=str(fixture.pid), window=app['windows'][0]['window'])
            for role, action in [('TextField', dict(do='type', replace=True, text='杭州')),
                                 ('Button', dict(do='press'))]:
                tree = driver.request(dict(target, do='tree'))
                assert 'secret' not in str(tree)
                item, = [i for i in tree['elements'] if i['role'] == role]
                driver.request(dict(do='apps'))
                assert driver.request(dict(target, do='tree')) == tree
                driver.request(dict(target, **action, ref=item['ref']))
            time.sleep(.2)
            assert driver.request(dict(do='apps'))['apps'][0]['windows'][0]['title'] == '杭州'
        finally:
            fixture.terminate()
            fixture.wait()


if __name__ == '__main__':
    unittest.main()
