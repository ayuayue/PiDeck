import type { MobileAction, MobileChannel, MobileRelayConfig, MobileRelayInfo, MobileRelaySaveInput, MobileStatus } from "../../shared/types/mobilePairing";
import { MobilePairing, type ApproveMobile } from "./MobilePairing";
import type { MobileRelay } from "./remoteAccess/mobileRelay";
import { type mobileCloudflare, MobileServeError, openMobileServe } from "./remoteAccess/mobileServe";
import type { OpenPublicRelay, PublicRelayLease } from "./remoteAccess/publicMobileRelay";
import { WebServiceManager, type WebServiceDependencies } from "./WebServiceManager";

/** The browser service and its persisted settings never own the phone listener. */
const RELAY_ISSUES = new Set<MobileStatus["issue"]>(["relayUnconfigured", "relayInvalid", "relayTokenRequired", "relayMissing", "relayAuth", "relayFailed", "relayPortBusy"]);
const PUBLIC_RELAY_ISSUES = new Set<MobileStatus["issue"]>(["publicRelayFailed", "publicRelayAuth"]);

function relayIssue(error: unknown): MobileStatus["issue"] | undefined {
	const issue = (error as { issue?: unknown })?.issue;
	return typeof issue === "string" && RELAY_ISSUES.has(issue as MobileStatus["issue"]) ? (issue as MobileStatus["issue"]) : undefined;
}

function publicRelayIssue(error: unknown): MobileStatus["issue"] | undefined {
	const issue = (error as { issue?: unknown })?.issue;
	return typeof issue === "string" && PUBLIC_RELAY_ISSUES.has(issue as MobileStatus["issue"]) ? (issue as MobileStatus["issue"]) : undefined;
}

export class MobileHost {
	private readonly listener: WebServiceManager;
	private readonly pairing: MobilePairing;
	private lease?: PublicRelayLease;
	private channel: MobileChannel = "cloudflare";
	private issue?: MobileStatus["issue"];
	private serveSetupUrl?: string;
	private pending = Promise.resolve();
	private disposed = false;

	constructor(
		deps: WebServiceDependencies,
		file: string,
		private readonly cloudflare: ReturnType<typeof mobileCloudflare>,
		approve: ApproveMobile,
		private readonly tailscale = openMobileServe,
		private readonly relay?: MobileRelay,
		private readonly publicRelay?: OpenPublicRelay,
	) {
		this.pairing = new MobilePairing(file, async () => this.lease?.origin, approve);
		this.listener = new WebServiceManager({ ...deps, mobilePairing: this.pairing, persistToken: undefined, devRendererUrl: undefined, mobileHost: undefined });
	}

	set workspaceRoutes(routes: WebServiceManager["workspaceRoutes"]) {
		this.listener.workspaceRoutes = routes;
	}

	manage(input: MobileAction) {
		const result = this.pending.then(() => this.apply(input));
		this.pending = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	private async close() {
		const lease = this.lease;
		this.lease = undefined;
		await Promise.all([this.listener.stop(), lease?.stop()]);
	}

	private async apply(input: MobileAction): Promise<MobileStatus> {
		if (this.disposed || input.action === "disable") {
			this.issue = undefined;
			this.serveSetupUrl = undefined;
			await this.close();
		} else if (input.action === "relay-save") {
			await this.saveRelay(input.relay);
		} else if (input.action === "enable" && !this.lease) {
			const retryLocalProxy = input.retryLocalProxy === true;
			if (retryLocalProxy && (input.channel === "tailscale" || input.channel === "cloudflareRelay" || input.channel === "publicRelay" || this.issue !== "cloudLimitedLocal")) throw new Error("Mobile proxy retry unavailable");
			this.channel = input.channel ?? "cloudflare";
			const cloud = this.channel === "cloudflare";
			const relay = this.channel === "cloudflareRelay";
			const official = this.channel === "publicRelay";
			const failure = cloud ? "cloudFailed" : relay ? "relayFailed" : official ? "publicRelayFailed" : "serve";
			this.issue = undefined;
			this.serveSetupUrl = undefined;
			const config = relay ? await this.relay?.config() : undefined;
			if (relay && !config) {
				this.issue = "relayUnconfigured";
				return { ...(await this.listener.manageMobile({ action: "status" })), state: "unconfigured", issue: this.issue, channel: this.channel, ...(await this.relayInfo()) };
			}
			if (official && !this.publicRelay) {
				this.issue = "publicRelayFailed";
				return { ...(await this.listener.manageMobile({ action: "status" })), state: "unavailable", issue: this.issue, channel: this.channel, ...(await this.relayInfo()) };
			}
			try {
				// 先占端口、再起隧道，最后才提交配对通道：绑定/隧道失败时 selectChannel 尚未执行，
				// 失败路径与后续状态读取不能按未生效的新 origin 裁剪并覆盖 devices。
				// 固定端口在提交前就可能被既有的外部隧道转发进来：激活期间一律拒绝设备请求。
				if (relay || official) this.pairing.beginActivation();
				const port = relay ? await this.startRelayPort(config!.port) : await this.listener.startMobileListener();
				let lease: PublicRelayLease | undefined;
				const disconnected = () => {
					this.pending = this.pending
						.then(async () => {
							if (!lease || this.lease !== lease) return;
							this.issue = cloud ? failure : relay || official ? failure : "offline";
							this.serveSetupUrl = undefined;
							await this.close();
						})
						.catch(() => {
							this.issue = failure;
							this.serveSetupUrl = undefined;
						});
				};
				lease = official ? await this.publicRelay!(port, disconnected) : relay ? await this.relay!.open(config!, disconnected) : cloud ? await this.cloudflare(port, disconnected, retryLocalProxy) : await this.tailscale(port, disconnected);
				this.lease = lease;
				await this.pairing.selectChannel(cloud, relay ? config?.origin : official ? lease.origin : undefined);
				if (this.disposed) await this.close();
				else {
					const status = await this.listener.manageMobile({ action: cloud ? "invite" : "status" });
					const next = cloud || status.devices.length ? status : await this.listener.manageMobile({ action: "invite" });
					return { ...next, channel: this.channel, ...(await this.relayInfo()) };
				}
			} catch (error) {
				if (relay || official) this.pairing.endActivation();
				await this.close();
				this.issue = relayIssue(error) ?? publicRelayIssue(error) ?? (error instanceof MobileServeError ? error.issue : failure);
				this.serveSetupUrl = error instanceof MobileServeError && this.issue === "serveDisabled" ? error.setupUrl : undefined;
			}
		}
		return { ...(await this.listener.manageMobile(input)), issue: this.issue, channel: this.channel, ...(this.issue === "serveDisabled" && this.serveSetupUrl ? { serveSetupUrl: this.serveSetupUrl } : {}), ...(await this.relayInfo()) };
	}

	private async startRelayPort(port: number) {
		try {
			return await this.listener.startMobileRelayListener(port);
		} catch (error) {
			throw new MobileServeError((error as NodeJS.ErrnoException)?.code === "EADDRINUSE" ? "relayPortBusy" : "relayFailed");
		}
	}

	private async saveRelay(input: MobileRelaySaveInput) {
		if (!this.relay) {
			this.issue = "relayUnconfigured";
			return;
		}
		try {
			await this.relay.save(input);
			this.issue = undefined;
		} catch (error) {
			this.issue = relayIssue(error) ?? (error instanceof MobileServeError ? error.issue : "relayInvalid");
			return;
		}
		if (this.lease && this.channel === "cloudflareRelay") await this.close();
	}

	private async relayInfo(): Promise<{ relay?: MobileRelayInfo }> {
		const relay = await this.relay?.info().catch(() => undefined);
		return relay ? { relay } : {};
	}

	async dispose() {
		this.disposed = true;
		await this.manage({ action: "disable" });
		this.listener.workspaceRoutes = null;
	}
}
