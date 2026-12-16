import { connect } from "node:net";
import { connect as connectTls } from "node:tls";

function probe(host, port, ca) {
	return new Promise((resolve, reject) => {
		const socket = ca ? connectTls({ host, port, ca }) : connect({ host, port });
		let connected = false;
		let failure;
		const deadline = setTimeout(() => socket.destroy(new Error(`Readiness deadline exceeded at ${host}:${port}`)), 2000);
		socket.once(ca ? "secureConnect" : "connect", () => {
			connected = true;
			socket.end();
		});
		socket.on("error", (error) => {
			failure ??= error;
		});
		socket.once("close", () => {
			clearTimeout(deadline);
			if (failure) reject(failure);
			else if (!connected) reject(new Error(`Listener closed before readiness at ${host}:${port}`));
			else resolve();
		});
	});
}

export async function mobileLoopbackReady(context, server, ca) {
	const address = server.address();
	if (!server.listening || !address?.port || !["127.0.0.1", "0.0.0.0", "::1"].includes(address.address)) throw new Error("Expected an active loopback or IPv4 wildcard fixture");
	const { port } = address;
	const host = address.address === "0.0.0.0" ? "127.0.0.1" : address.address;
	const label = `${ca ? "TLS" : "HTTP"} ${host === "::1" ? "[::1]" : host}:${port}`;
	for (let attempt = 1; ; attempt++) {
		try {
			await probe(host, port, ca);
			context.diagnostic(`${label} ready; connect ETIMEDOUT count=${attempt - 1}`);
			return;
		} catch (error) {
			const timedOut = error.code === "ETIMEDOUT" && error.syscall === "connect" && error.address === host && error.port === port;
			if (timedOut) context.diagnostic(`${label} probe ${attempt}: connect ETIMEDOUT`);
			if (!timedOut || attempt === 3) throw new Error(`${label} readiness failed on probe ${attempt}`, { cause: error });
		}
	}
}
