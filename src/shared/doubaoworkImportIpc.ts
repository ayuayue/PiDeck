/**
 * 豆包工作（DoubaoWork）会话导入通道：数据目录固定在应用 User Data 下
 * （Windows 为 %LOCALAPPDATA%/DoubaoWork/User Data/Default/.doubaowork/agent_mode/workspace/.sessions），
 * 会话按全局工作区存放，扫描列出全部本地会话。
 */
export const doubaoworkImportIpc = {
	doubaoworkSessionsScan: "doubaowork-sessions:scan",
	doubaoworkSessionsImport: "doubaowork-sessions:import",
} as const;
