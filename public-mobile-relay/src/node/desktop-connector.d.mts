export class DesktopConnector {
	constructor(options: {
		relayOrigin: string;
		hostId: string;
		hostSecret: string;
		localPort: number;
		reconnect?: boolean;
		WebSocketImpl?: new (url: string, options?: { headers?: Record<string, string> }) => {
			readyState: number;
			on(event: string, fn: (...args: unknown[]) => void): void;
			send(data: string): void;
			close(code?: number, reason?: string): void;
			terminate(): void;
		};
		onStatus?: (status: { type: string }) => void;
	});
	connect(): Promise<{ generation: number }>;
	stop(): void;
}
