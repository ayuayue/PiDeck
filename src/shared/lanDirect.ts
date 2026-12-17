const OCTET = /^(?:0|[1-9]\d{0,2})$/;
const LOOPBACK_REMOTE = new Set(["127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"]);
const LAN_TICKET_RE = /^pdt_[A-Za-z0-9_-]{43}$/;

/** RFC1918 IPv4 only. Leading zeros, loopback, link-local and public addresses are not LAN candidates. */
export function isPrivateLanIpv4(address: string): boolean {
	const parts = address.split(".");
	if (parts.length !== 4 || parts.some((part) => !OCTET.test(part))) return false;
	const numbers = parts.map(Number);
	if (numbers.some((part) => part > 255)) return false;
	const [first, second] = numbers;
	return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

export function unwrapIpv4(address: string): string {
	return address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
}

export function isLoopbackRemote(address: string): boolean {
	return LOOPBACK_REMOTE.has(address.trim().toLowerCase());
}

export function isLanTicket(value: string): boolean {
	return LAN_TICKET_RE.test(value);
}

export function lanDirectBase(address: string, port: number): string | undefined {
	if (!isPrivateLanIpv4(address) || !Number.isInteger(port) || port < 1 || port > 65535) return;
	return `http://${address}:${port}`;
}

export function privateLanBases(addresses: readonly string[], port: number): string[] {
	const bases: string[] = [];
	const seen = new Set<string>();
	for (const address of addresses) {
		const base = lanDirectBase(address, port);
		if (!base || seen.has(base)) continue;
		seen.add(base);
		bases.push(base);
	}
	return bases;
}

export function isLanDirectBase(input: string): boolean {
	try {
		const url = new URL(input);
		const port = Number(url.port);
		return url.protocol === "http:" && isPrivateLanIpv4(url.hostname) && Number.isInteger(port) && port >= 1 && port <= 65535 && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash;
	} catch {
		return false;
	}
}

/** Join an API path onto a private HTTP base. The paired HTTPS origin is never rewritten by this. */
export function joinLanApi(base: string, path: string): URL {
	if (!isLanDirectBase(base)) throw new Error("Invalid LAN base");
	if (!path.startsWith("/api/") || path.includes("#") || path.includes("\\") || path.includes("//") || path.includes("..") || /[\u0000-\u0020\u007f]/.test(path)) {
		throw new Error("Invalid mobile API URL");
	}
	const url = new URL(path, base);
	if (url.origin !== new URL(base).origin || url.username || url.password || url.hash || !url.pathname.startsWith("/api/") || url.searchParams.has("token")) {
		throw new Error("Invalid mobile API URL");
	}
	return url;
}
