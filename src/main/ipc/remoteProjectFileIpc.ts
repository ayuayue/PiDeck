import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { codeOf, opError, opFail, opFailFromCode, opOk, type Op } from "../../shared/op";
import type { RemoteTextOpenResult, RemoteTextSaveResult } from "../../shared/types/remoteFiles";
import type { RemoteHostConnectionService } from "../remote/RemoteHostConnectionService";
import { createRemoteProjectFileService } from "../remote/RemoteProjectFileService";
import { validateRemoteProjectTextPath, REMOTE_PROJECT_TEXT_MAX_BYTES } from "../remote/RemoteProjectFileCommands";
import { createRemoteProjectTextTransfer, type RemoteProjectTextTransferDeps } from "../remote/RemoteProjectTextTransfer";
import { isRemoteProjectTrashPath } from "../remote/RemoteProjectEntryCommands";
import { isUncertainWrite } from "../remote/RemoteProjectWriteFacts";

/**
 * 编辑IPC独立于只读项目handler；locator只从main读取，整次I/O受既有单主机操作锁保护。
 * 信封是契约层 `Op<T>`（v5 §2「单信封」）；正文字节走 `RemoteProjectTextTransfer`（SFTP spool），
 * 这里只做门禁、入参校验与令牌表。
 */
/** 供 `files:read-content` / `files:write-content` 复用的远端正文端口（同一份服务与令牌表）。 */
export type RemoteProjectTextPort = {
	openText(senderId: number, projectId: string, path: string): Promise<{ content: string; version?: string }>;
	saveText(senderId: number, projectId: string, path: string, content: string, version: string): Promise<void>;
	/** 远端二进制读（图片/PDF/Office/压缩包预览）：裸 base64，超限抛 `FILE_TOO_LARGE:size:max`。 */
	readBase64?(senderId: number, projectId: string, path: string, maxBytes: number): Promise<string>;
};

export function registerRemoteProjectFileIpc(input: {
	enabled: boolean;
	service: () => RemoteHostConnectionService | undefined | Promise<RemoteHostConnectionService | undefined>;
	locator: (projectId: string) => { kind: "ssh"; hostId: string; remotePath: string } | undefined;
	/** 事实层失效钩子（W3）：保存成功后只标脏该文件所在目录，不触发装载。 */
	afterWrite?: (projectId: string, paths: readonly string[]) => void;
	/** SFTP 执行器与能力探测：与传输任务注册共用同一份（正文只走 SFTP，绝不进命令）。 */
	textTransfer: RemoteProjectTextTransferDeps;
}): RemoteProjectTextPort {
	const files = createRemoteProjectFileService({
		transfer: createRemoteProjectTextTransfer(input.textTransfer),
		locator: input.locator,
		withProject: async (target, work) => {
			const service = await input.service();
			if (!service) throw new Error("REMOTE_CONNECTION_SERVICE_UNAVAILABLE");
			const result = await service.withProjectSession(target.hostId, target.remotePath, (session) => work(session, service.projectHelperCapabilities(target.hostId, target.remotePath)));
			// 连接层的信封只有 {ok, code}：这里升成完整信封（outcome 由码推出），再以异常交给端口。
			if (!result.ok) throw opError(opFailFromCode(result.code));
			return result.value;
		},
	});
	const senders = new Set<number>();
	/** 端口方法共用的路径校验：回收站是文件面的保留命名空间，文本读/写与二进制读一律拒绝（§4.3）。 */
	function portPath(path: string): string {
		const relative = validateRemoteProjectTextPath(path);
		if (isRemoteProjectTrashPath(relative)) throw new Error("REMOTE_FILE_PROTECTED_PATH");
		return relative;
	}
	function validate(sender: Electron.WebContents, projectId: unknown, relative: unknown): { senderId: number; projectId: string; relative: string } {
		if (!Number.isSafeInteger(sender.id) || sender.id < 1 || sender.isDestroyed() || typeof projectId !== "string" || !projectId.trim() || projectId.length > 256) throw new Error("REMOTE_FILE_INPUT_INVALID");
		const path = validateRemoteProjectTextPath(relative);
		// 回收站是文件面的保留命名空间：文本读/写对第一段 .pideck-trash 一律拒绝（§4.3）。
		if (isRemoteProjectTrashPath(path)) throw new Error("REMOTE_FILE_PROTECTED_PATH");
		if (!senders.has(sender.id)) {
			senders.add(sender.id);
			sender.once("destroyed", () => {
				files.releaseSender(sender.id);
				senders.delete(sender.id);
			});
		}
		return { senderId: sender.id, projectId, relative: path };
	}
	/** 门禁 → 入参校验 → 服务；任何异常折叠成稳定码，绝不把自由文本带过边界。 */
	async function wrap<T>(task: () => Promise<T>): Promise<Op<T>> {
		if (!input.enabled) return opFail("REMOTE_FEATURE_DISABLED");
		try {
			return opOk(await task());
		} catch (error) {
			return opFailFromCode(codeOf(error, "REMOTE_FILE_COMMAND_FAILED"));
		}
	}
	ipcMain.handle(
		ipcChannels.remoteProjectTextOpen,
		async (event, projectId: unknown, relative: unknown): Promise<RemoteTextOpenResult> =>
			wrap(async () => {
				const valid = validate(event.sender, projectId, relative);
				return { document: await files.open(valid.senderId, valid.projectId, valid.relative) };
			}),
	);
	ipcMain.handle(
		ipcChannels.remoteProjectTextSave,
		async (event, projectId: unknown, relative: unknown, content: unknown, version: unknown): Promise<RemoteTextSaveResult> =>
			wrap(async () => {
				const valid = validate(event.sender, projectId, relative);
				if (typeof content !== "string" || typeof version !== "string" || !/^[a-f0-9]{32}$/.test(version)) throw new Error("REMOTE_FILE_INPUT_INVALID");
				if (content.length > REMOTE_PROJECT_TEXT_MAX_BYTES || Buffer.byteLength(content, "utf8") > REMOTE_PROJECT_TEXT_MAX_BYTES) throw new Error("REMOTE_FILE_TOO_LARGE");
				try {
					const saved = await files.save(valid.senderId, valid.projectId, valid.relative, content, version);
					input.afterWrite?.(valid.projectId, [valid.relative]);
					return saved;
				} catch (error) {
					// 结果未知/断连：远端可能已经落盘，事实必须与成功的写一样失效；写本身不重放。
					if (isUncertainWrite(error)) input.afterWrite?.(valid.projectId, [valid.relative]);
					throw error;
				}
			}),
	);
	// 普通预览不持有编辑器的保存基准，文档令牌由每个编辑器自行传回。
	return {
		openText: async (senderId, projectId, path) => files.open(senderId, projectId, portPath(path)),
		readBase64: (senderId, projectId, path, maxBytes) => files.readBase64(senderId, projectId, portPath(path), maxBytes),
		saveText: async (senderId, projectId, path, content, version) => {
			const relative = portPath(path);
			await files.save(senderId, projectId, relative, content, version);
			input.afterWrite?.(projectId, [relative]);
		},
	};
}
