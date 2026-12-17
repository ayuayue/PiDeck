import type { TailscaleAccessState } from "../../../shared/types/remoteAccess";
import type { AppLogger } from "../../logging/AppLogger";
import { buildTailscaleServeUrl, type TailscaleAccessReader } from "./tailscaleAccess";

type Action = "refresh" | "start" | "stop" | "sync" | "dispose";
type Root = { nodeId: string; dnsName: string; proxy: string | null };

function matches(expected: Root, current: Root): boolean {
	return expected.nodeId === current.nodeId && expected.dnsName === current.dnsName && expected.proxy === current.proxy;
}

export class TailscaleServeSession {
	private reader: TailscaleAccessReader | null = null;
	private owned: Root | null = null;
	private displayed: Root | null = null;
	private pending = Promise.resolve();
	private disposed = false;

	constructor(
		private readonly state: TailscaleAccessState,
		private readonly logger: AppLogger,
		private readonly getWeb: () => { running: boolean; port: number },
		private readonly createReader: () => TailscaleAccessReader | null,
	) {}

	run(action: Action): Promise<void> {
		if (this.disposed) return this.pending;
		if (action === "dispose") this.disposed = true;
		this.pending = this.pending.then(async () => {
			if (this.disposed && action !== "dispose") return;
			try {
				await this.apply(action);
			} catch (error) {
				this.owned = null;
				this.show(null);
				this.state.error = error instanceof Error ? error.message : String(error);
				this.logger.warn("web-remote", "tailscale serve operation failed", { action, error: this.state.error });
			}
		});
		return this.pending;
	}

	private show(root: Root | null) {
		this.displayed = root;
		this.state.serveActive = !!root;
		this.state.serveUrl = root ? buildTailscaleServeUrl(root.dnsName) : "";
	}

	private async inspect(reader: TailscaleAccessReader): Promise<Root> {
		const { nodeId, ...status } = await reader.probeStatus();
		Object.assign(this.state, status);
		if (!status.loggedIn || !nodeId || !status.dnsName) throw new Error(status.error || "无法确认 Tailscale 登录状态或设备身份");
		return { nodeId, dnsName: status.dnsName, proxy: await reader.readServeRoot(status.dnsName) };
	}

	private async apply(action: Action): Promise<void> {
		if (action === "refresh") this.reader = this.createReader();
		const reader = this.reader;
		const web = this.getWeb();
		if (action === "start" && !web.running) throw new Error("请先在上方开启 Web 服务");
		if (!reader) {
			this.owned = null;
			this.show(null);
			Object.assign(this.state, { loggedIn: false, backendState: "", ip: "", dnsName: "", error: "" });
			if (action === "start") throw new Error("未找到 tailscale，请按操作指南安装后重新检测");
			return;
		}
		if (action === "dispose" && !this.owned?.proxy) return;
		if (action === "stop" && !this.displayed) {
			this.owned = null;
			return;
		}
		if (action === "sync" && !this.owned && !this.displayed && (!web.running || !this.state.loggedIn)) return;
		const current = await this.inspect(reader);
		const target = `http://127.0.0.1:${web.port}`;
		const previous = this.displayed;
		if (this.owned && !matches(this.owned, current)) this.owned = null;
		this.show(web.running && current.proxy === target ? current : null);
		if (action === "refresh") return;

		if (action === "stop") {
			this.owned = null;
			if (!previous || !matches(previous, current) || !this.displayed) throw new Error("Tailscale 入口已变化，请重新检测后再关闭");
			await reader.stopServe();
			this.show(null);
			return;
		}
		if (action !== "start" && !this.owned) return;
		if (action === "dispose" || !web.running) {
			if (current.proxy) await reader.stopServe();
			this.owned = action === "dispose" ? null : { ...current, proxy: null };
			this.show(null);
			return;
		}
		if (current.proxy === target) return;
		if (current.proxy && !this.owned) throw new Error("Tailscale HTTPS 入口已被占用，已保留现有配置");
		if (this.disposed) return;
		await reader.startServe(web.port, async () => {
			if (this.disposed || !matches(current, await this.inspect(reader))) throw new Error("Tailscale 入口已变化，已取消重试");
		});
		const created = await this.inspect(reader);
		if (!matches({ ...current, proxy: target }, created)) throw new Error("无法确认新建的 Tailscale HTTPS 入口，请重新检测");
		this.owned = created;
		this.show(created);
	}
}
