/** 远程电脑通道。另一台 PiDeck 的连接记录和只读/发送/流式会话，不进本机会话运行时。 */
export const remoteComputerIpc = {
	list: "remote-computers:list",
	pair: "remote-computers:pair",
	remove: "remote-computers:remove",
	state: "remote-computers:state",
	messages: "remote-computers:messages",
	prompt: "remote-computers:prompt",
	streamOpen: "remote-computers:stream-open",
	streamClose: "remote-computers:stream-close",
	streamEvent: "remote-computers:stream-event",
} as const;
