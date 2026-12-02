import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("file tree reports a rejected move or rename and keeps the rename dialog open for a retry", async () => {
	const rejected = async () => ({ ok: false, code: "PROJECT_FILE_MOVE_DESTINATION_EXISTS" });
	const api = { files: { move: rejected, rename: rejected } };
	const stubs = {
		"../../i18n": { t: (key) => key },
		"../../desktopApi": { desktopApi: api },
		"../app/AppUtils": {},
		"../app/AppParts": {},
		"../RenameModals": { RenameModals: () => null },
	};
	const messages = [];
	let refreshes = 0;
	let closes = 0;
	const events = { showToast: (message, _duration, kind) => messages.push([message, kind]), refreshVisibleFiles: () => refreshes++, setRenamingFile: () => closes++ };
	const { useAppFileTreeTransfer } = loadTsCommonJs("src/renderer/src/hooks/app/useAppFileTreeTransfer.ts", { stubs });
	useAppFileTreeTransfer({ api, ...events }).onMoveFiles(["source"], "dir");
	const { WorkbenchFileOverlays } = loadTsCommonJs("src/renderer/src/components/workbench/WorkbenchFileOverlays.tsx", { stubs });
	const fragment = WorkbenchFileOverlays({
		menu: {},
		resources: {},
		events,
		editing: { rename: { renameModalsProps: {} }, renamingFile: { path: "source", name: "source" } },
	});
	const dialog = fragment.props.children.find((child) => child?.props.fileRename);
	dialog.props.fileRename.onConfirm("source", "target");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(messages, [
		["app.fileMoveDestinationExists", "error"],
		["app.fileMoveDestinationExists", "error"],
	]);
	assert.equal(refreshes, 0);
	assert.equal(closes, 0);
});
