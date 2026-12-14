import type { MobileAction, MobileStatus } from "../../shared/types/mobilePairing";
import { MobilePairing } from "./MobilePairing";
import { MobileServeError, openMobileServe } from "./remoteAccess/mobileServe";
import { WebServiceManager, type WebServiceDependencies } from "./WebServiceManager";

/** The browser service and its persisted settings never own the phone listener. */
export class MobileHost {
	private readonly listener: WebServiceManager;
	private lease?: Awaited<ReturnType<typeof openMobileServe>>;
	private issue?: MobileStatus["issue"];
	private pending = Promise.resolve();
	private disposed = false;

	constructor(
		deps: WebServiceDependencies,
		file: string,
		private readonly open = openMobileServe,
	) {
		const mobilePairing = new MobilePairing(file, async () => this.lease?.origin);
		this.listener = new WebServiceManager({ ...deps, mobilePairing, persistToken: undefined, devRendererUrl: undefined, mobileHost: undefined });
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
			await this.close();
		} else if (input.action === "enable" && !this.lease) {
			this.issue = undefined;
			try {
				const port = await this.listener.startMobileListener();
				let lease: Awaited<ReturnType<typeof openMobileServe>> | undefined;
				lease = await this.open(port, () => {
					this.pending = this.pending
						.then(async () => {
							if (!lease || this.lease !== lease) return;
							this.issue = "offline";
							await this.close();
						})
						.catch(() => {
							this.issue = "serve";
						});
				});
				this.lease = lease;
				if (this.disposed) await this.close();
				else {
					const status = await this.listener.manageMobile({ action: "status" });
					return status.devices.length ? status : await this.listener.manageMobile({ action: "invite" });
				}
			} catch (error) {
				await this.close();
				this.issue = error instanceof MobileServeError ? error.issue : "serve";
			}
		}
		return { ...(await this.listener.manageMobile(input)), issue: this.issue };
	}

	async dispose() {
		this.disposed = true;
		await this.manage({ action: "disable" });
		this.listener.workspaceRoutes = null;
	}
}
