// 独立设置夹具：拦截全部 Core 调用。Ctrl+P 模拟手机配对，Ctrl+E 模拟过期，Ctrl+D 切换主题，Ctrl+O 切换离线。
import { keymap, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { coreApi } from "./api";
import { createRemoteApi, REMOTE_GRANTS, type RemoteStatus } from "./remoteApi";
import { SettingsModal } from "./SettingsModal";
import { BRIGHT_WHITE, DARK } from "./theme";
import { createWorkbench } from "./workbench";
import { applyLanguage } from "./i18n";

applyLanguage("zh-CN");

// 本地生成的 example.test PNG，不加载外部图片。
const qr = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAJQAAACUCAAAAABQV18IAAACxUlEQVR4Ac3BQY7kRhAEMEZC//9y+FAHQaNu73rgQ5KpfcZCY6Gx0FhoLDQWGguNhcZCY6Gx0FhoLDQWGgtdfojv6gjqFrc64lbEd/U0FhoLjYUuH9RbPAX1FhT1Vm/xNhYaC42FLl/ErW5BEUccRVBPQd3iVp+NhcZCY6HLL9WtiFtQvzcWGguNhS6/FEcdRRDUEb8zFhoLjYUuX9R38VkdcdRb/dlYaCw0Frp8EP+uCIqgCIqgiCOoI/7OWGgsNBa6/FD/jyJu9ffGQmOhsVDqKSjirW5x1FMcRVBHvNVnY6Gx0Fjo8kFQR1BPcYuneoujCOoW1NNYaCw0Fko9BUUcRRx1xFFHPNUtKOKoPxsLjYXGQpcf6ijiVsRRb0VQR1BHHHUERVBvY6Gx0Fjo8kNQtziCIo44iiJucavPgvpsLDQWGgulPoujbnGrI6gj/k7dgnoaC42FxkKpP4unOuKop6DegiKO+mwsNBYaC11+CIqgCOoI6oinoAjqFtRRBHUE9TYWGguNhVKfxVHEUQR1xFFPcatbUMRRn42FxkJjodRTUAT1WVBHPNURtyJuRVAE9TQWGguNhS5f1FNQR92KeIqjjviu3sZCY6Gx0OWLeCqCOuKoo4ij3oq4FUG9jYXGQmOhy78o4oinIgiKeAqKOOIpjqCexkJjobFQ6r8JiqCe4qgjjrrFWz2NhcZCY6HLD/FdUQRFHHWrI56CeqrPxkJjobHQ5YN6iyOoo25BEdRb3eoW1NNYaCw0Frp8Ebd6Coo4iiKeiiDe4rux0FhoLHT5hTqKIJ6CIqi3OOqzsdBYaCx0+YWgCIq41RFHfBfU21hoLDQWunxRnxXxVEcQ1FHEUUccRXw2FhoLjYUuH8R3QRG3OOopqFscRVCfjYXGQmOh1D5jobHQWGgsNBYaC42FxkJjobHQWGgsNBYaC42F/gFJt7RCf/BrhQAAAABJRU5ErkJggg==";

function Preview() {
  const wb = createWorkbench(new Proxy(coreApi, {
    get(_, key) {
      if (key === "importsSources") return async () => ({ sources: [], importedSessions: 0, catalogFile: "", importDir: "" });
      return async () => { throw new Error(`Unexpected fixture call: ${String(key)}`); };
    },
  }));
  wb.reloadSettings = async () => {};
  wb.settingsCategory.set("about");
  wb.settingsOpen.set(true);
  const dark = signal(false);
  const reads = signal(0);
  let offline = false;
  const offlineHint = "Tailscale 未登录或不在线。请打开桌面客户端，登录并连接后重试。";
  const state: RemoteStatus = {
    running: false, mode: "tailscale", addresses: ["0.0.0.0", "10.0.0.3", "192.168.1.24"], devices: [],
  };
  let mirrorDown = false;
  const request = createRemoteApi(async (route, raw) => {
    const body = JSON.parse(raw);
    if (route === "updater.status") return JSON.stringify({ updateSource: "atomgit", cnbRepo: "team/PiDeck", autoFallback: true });
    if (route === "network.androidDownload") {
      const source = body.source;
      if (offline || (mirrorDown && source === "atomgit")) throw new Error("HTTP 404");
      if (source !== "atomgit" && source !== "cnb" && source !== "github") throw new Error("Unknown source");
      const base = source === "cnb" ? "https://api.cnb.cool/team/PiDeck/-" : `https://${source === "github" ? "github.com" : "atomgit.com"}/ayuayue/PiDeck`;
      return JSON.stringify({ url: `${base}/releases/download/nsh-mobile-stable/PiDeckRemote.apk`, qr });
    }
    switch (route) {
      case "remote.status":
        reads.set(reads() + 1);
        if (state.running && state.mode === "tailscale") state.issue = offline ? "正在等待 Tailscale 恢复连接" : undefined;
        break;
      case "remote.diagnose":
        if (body.mode === "tailscale" && !("address" in body)) {
          state.diagnostic = offline ? offlineHint : state.running ? "私网服务正在运行。" : "Tailscale 已登录且在线，18443 端口可用。首次连接可能需要管理员开启 HTTPS 证书并授权 Serve。";
        } else if (body.mode === "lan") state.diagnostic = body.address ? `已检测地址 ${body.address}` : "请选择本机地址";
        else throw new Error("诊断模式或地址错误");
        break;
      case "remote.update": {
        const device = state.devices.find(d => d.id === body.id);
        if (!device || Object.keys(body).length !== 3 + REMOTE_GRANTS.length || typeof body.note !== "string" ||
            typeof body.readOnly !== "boolean" || REMOTE_GRANTS.some(key => typeof body[key] !== "boolean" || (body.readOnly && body[key]))) {
          throw new Error("设备更新参数错误");
        }
        device.note = body.note;
        device.readOnly = body.readOnly;
        for (const key of REMOTE_GRANTS) device[key] = body[key];
        break;
      }
      case "remote.start":
        if (body.mode === "lan" && body.address !== "192.168.1.24") throw new Error("所选地址不可用");
        state.diagnostic = undefined;
        state.mode = body.mode;
        state.issue = body.mode === "tailscale" && offline ? offlineHint : undefined;
        if (state.issue) break;
        state.running = true;
        state.url = body.mode === "lan" ? `http://${body.address}:8090/` : "https://desk.example.test/?code=01234567#pair=01234567";
        state.code = "01234567";
        state.expiresAt = Date.now() + 120000;
        state.qr = qr;
        break;
      case "remote.refresh":
        state.code = "67890123";
        state.expiresAt = Date.now() + 120000;
        state.qr = undefined;
        break;
      case "remote.decide": {
        const pending = state.pending;
        if (!pending || body.id !== pending.id || typeof body.allow !== "boolean" || typeof body.readOnly !== "boolean") throw new Error("配对请求已失效");
        if (body.allow) state.devices.push({ id: "test-device", name: pending.name, mode: state.mode, readOnly: body.readOnly, online: true, lastSeen: Date.now(), expiresAt: Date.now() + (state.mode === "lan" ? 3600000 : 2592000000) });
        state.pending = undefined;
        break;
      }
      case "remote.revoke": state.devices = state.devices.filter(d => d.id !== body.id); break;
      case "remote.stop":
        state.issue = undefined;
        state.running = false;
        state.pending = undefined;
        state.devices = state.devices.filter(d => d.mode === "tailscale").map(d => ({ ...d, online: false }));
        break;
      default: throw new Error(route);
    }
    return JSON.stringify(state);
  });
  keymap.bind({
    "mod+p": () => {
      state.pending = { id: "pair", name: "测试手机", number: "047256", expiresAt: Date.now() + 60000 };
      state.code = undefined;
      state.qr = undefined;
    },
    "mod+e": () => { state.expiresAt = 1; if (state.pending) state.pending.expiresAt = 1; },
    "mod+d": () => dark.set(!dark()),
    "mod+o": () => { offline = !offline; },
    "mod+m": () => { mirrorDown = !mirrorDown; },
    "mod+l": () => state.devices.push({ id: "long", mode: "tailscale", name: "测试手机 · ".repeat(30), readOnly: true, online: false, lastSeen: Date.now() - 3600000 }),
  });
  return (
    <View style={{ flex: 1, backgroundColor: dark() ? DARK.canvas : BRIGHT_WHITE.canvas }}>
      <If when={!wb.settingsOpen()}>
        <Button accessibilityLabel="打开设置" onPress={() => wb.settingsOpen.set(true)}><Text>{`status: ${reads()}`}</Text></Button>
      </If>
      <If when={wb.settingsOpen() && !dark()}>
        {() => <SettingsModal wb={wb} remote={request} p={BRIGHT_WHITE} scheme="light" />}
      </If>
      <If when={wb.settingsOpen() && dark()}>
        {() => <SettingsModal wb={wb} remote={request} p={DARK} scheme="dark" />}
      </If>
    </View>
  );
}

mount(Preview);
