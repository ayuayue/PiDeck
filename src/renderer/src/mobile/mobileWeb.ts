import type { MobileService } from "./mobileService";

let active: MobileService | undefined;

export function bindMobileWeb(service: MobileService) {
	if (active) throw new Error("Unmount the previous mobile WebChat first");
	active = service;
	return () => {
		if (active !== service) return;
		active = undefined;
		service.dispose();
	};
}

function current() {
	if (!active) throw new Error("Missing mobile WebChat transport");
	return active;
}

export const mobileFetch: typeof fetch = async (input, init) => current().fetch(input, init);

export function mobileStream(path: string) {
	return current().openStream(path);
}
