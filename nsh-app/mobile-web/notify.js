// Local notifications only: no fetch handler, caches, push subscription or session data.
const messages = new Set(["等待回答", "等待确认", "回复已完成", "回复中断", "已停止生成"]);
self.addEventListener("message", event => {
	const client = event.source;
	if (client?.type !== "window" || new URL(client.url).origin !== self.location.origin) return;
	const tag = "pideck-" + client.id;
	if (event.data === "clear") {
		event.waitUntil(self.registration.getNotifications({ tag }).then(list => list.forEach(n => n.close())));
	} else if (messages.has(event.data) && client.visibilityState === "hidden") {
		event.waitUntil(self.registration.showNotification("PiDeck", { body: event.data, tag, data: client.id }));
	}
});
self.addEventListener("notificationclick", event => {
	event.notification.close();
	event.waitUntil((async () => {
		const client = await self.clients.get(event.notification.data);
		if (!client) return self.clients.openWindow("/");
		await client.focus();
		client.postMessage("show-task");
	})());
});
