import assert from "node:assert/strict";
import test from "node:test";
import { deferred } from "./helpers/terminalDockHarness.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

function prompt(id) {
	return {
		id,
		title: `${id} title`,
		description: `${id} description`,
		content: `${id} content`,
		type: "TEXT",
		author: "author",
		category: "category",
		tags: [],
		votes: 0,
		createdAt: "2027-01-01",
	};
}

function result(query) {
	return { query, count: 1, prompts: [prompt(query)] };
}

function promptStoreView(searches) {
	const host = quickMessageHookHost();
	const api = {
		promptStore: {
			search: (query) => searches.get(query).promise,
			import: async () => ({}),
		},
		prompts: {
			list: async () => ({ templates: [] }),
			listByProject: async () => ({ templates: [] }),
		},
	};
	const { PromptStoreTab } = loadTsCommonJs("src/renderer/src/config/PromptStoreTab.tsx", {
		stubs: {
			react: host.react,
			"./useConfigEditorApi": {
				useConfigEditor: () => ({ api, remote: false }),
			},
			"../i18n": { t: (key) => key },
			"../components/ui-shadcn/button": { Button: "button" },
			"./StoreSearchBar": { StoreSearchBar: "search" },
			"./ContentTabs": { ContentTabs: "tabs" },
			"./YaoPromptTab": { YaoPromptTab: "yao" },
			"../utils/notice": { showNotice: assert.fail },
			"lucide-react": {},
		},
	});
	function flatten(node) {
		if (Array.isArray(node)) return node.flatMap(flatten);
		return node?.props ? [node, ...flatten(node.props.children)] : [node];
	}
	function render() {
		return flatten(host.render(() => PromptStoreTab({})));
	}
	return {
		render,
		search() {
			return render().find((node) => node?.type === "search").props;
		},
		async settle() {
			for (let i = 0; i < 8; i++) {
				await Promise.resolve();
				render();
			}
		},
		cards() {
			return render().filter((node) => node?.type === "article");
		},
	};
}

test("the main preview surface is a native keyboard-accessible button", async () => {
	const searches = new Map([["keyboard", deferred()]]);
	const view = promptStoreView(searches);
	view.search().onChange("keyboard");
	view.search().onSearch();
	searches.get("keyboard").resolve(result("keyboard"));
	await view.settle();
	const [card] = view.cards();
	const main = card.props.children[0];
	const preview = card.props.children[1].props.children[0];
	assert.equal(main.type, "button");
	assert.equal(main.props.type, "button");
	assert.equal(main.props.className, "prompt-store-card-main");
	assert.equal(preview.props["aria-label"], "config.promptStorePreview");
	main.props.onClick();
	assert.ok(view.render().includes("keyboard content"));
});

test("a slower prompt search cannot overwrite the latest query result", async () => {
	const searches = new Map([
		["first", deferred()],
		["second", deferred()],
	]);
	const view = promptStoreView(searches);
	view.search().onChange("first");
	view.search().onSearch();
	view.search().onChange("second");
	view.search().onSearch();
	searches.get("second").resolve(result("second"));
	await view.settle();
	assert.ok(view.render().includes("second title"));
	searches.get("first").resolve(result("first"));
	await view.settle();
	const rendered = view.render();
	assert.ok(rendered.includes("second title"));
	assert.equal(rendered.includes("first title"), false);
});

test("an older completion keeps the latest prompt search visibly busy", async () => {
	const searches = new Map([
		["first", deferred()],
		["second", deferred()],
	]);
	const view = promptStoreView(searches);
	view.search().onChange("first");
	view.search().onSearch();
	view.search().onChange("second");
	view.search().onSearch();
	searches.get("first").resolve(result("first"));
	await view.settle();
	assert.equal(view.search().searching, true);
	searches.get("second").resolve(result("second"));
	await view.settle();
	assert.equal(view.search().searching, false);
	assert.ok(view.render().includes("second title"));
});
