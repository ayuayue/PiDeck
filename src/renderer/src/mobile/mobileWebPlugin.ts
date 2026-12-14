const bindings: Record<string, [string, string][]> = {
	"webApi.ts": [
		['if (typeof window !== "undefined") {', "if (false) {"],
		["return fetch(input, {", "return mobileFetch(input, {"],
	],
	"WebChatApp.tsx": [["fetch: webChatFetch,", "fetch: mobileFetch,"]],
	"webStateEvents.ts": [["new EventSource(url)", "mobileStream(url)"]],
	"webExternalStream.ts": [
		["new EventSource(externalStreamUrl(sessionId))", "mobileStream(externalStreamUrl(sessionId))"],
		["es.onopen = () => {", "es.onopen = () => { void onSettledRef.current(sessionId);"],
	],
};

export function mobileWebPlugin() {
	return {
		name: "pideck-mobile-web",
		enforce: "pre" as const,
		transform(source: string, id: string) {
			const file = /\/src\/renderer\/src\/web\/([^/?]+)$/.exec(id.replaceAll("\\", "/").split("?")[0])?.[1];
			if (!file || !Object.hasOwn(bindings, file)) return null;
			for (const [anchor, replacement] of bindings[file]) {
				if (source.split(anchor).length !== 2) throw new Error(`Mobile WebChat binding changed in ${file}`);
				source = source.replace(anchor, replacement);
			}
			return { code: `import { mobileFetch, mobileStream } from "../mobile/mobileWeb";\n${source}`, map: null };
		},
	};
}
