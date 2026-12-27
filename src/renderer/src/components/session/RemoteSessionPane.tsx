import { useEffect, useRef, useState, type FormEvent } from "react";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import type { SessionMessagePage } from "../../../../shared/types/sessionMessagePage";
import type { RemoteStreamEvent } from "../../../../shared/types/remoteComputerStream";
import type { RemoteSessionView } from "../sidebar/remoteSessionView";
import { Button } from "../ui-shadcn/button";
import { applyRemoteStreamFrame, type RemoteLivePart } from "./remoteStreamParts";
import { isComposingImeEvent } from "../../utils/imeKeyboard";

export function RemoteSessionPane(props: { view: RemoteSessionView }) {
	const { view } = props;
	const [page, setPage] = useState<SessionMessagePage | null>(null);
	const [error, setError] = useState("");
	const [draft, setDraft] = useState("");
	const [sending, setSending] = useState(false);
	const [reloadKey, setReloadKey] = useState(0);
	const [live, setLive] = useState<RemoteLivePart[]>([]);
	const [streaming, setStreaming] = useState(false);
	const subscription = useRef("");

	useEffect(() => {
		let cancelled = false;
		setPage(null);
		setError("");
		void desktopApi.settings
			.remoteComputerMessages(view.computerId, view.sessionId)
			.then((next) => {
				if (!cancelled) setPage(next);
			})
			.catch((cause: unknown) => {
				if (!cancelled) setError(cause instanceof Error ? cause.message : t("sidebar.computer.unreachable"));
			});
		return () => {
			cancelled = true;
		};
	}, [view.computerId, view.sessionId, reloadKey]);

	useEffect(() => {
		let cancelled = false;
		setLive([]);
		setStreaming(false);
		void desktopApi.settings.openRemoteComputerStream(view.computerId, view.sessionId).then(({ subscriptionId }) => {
			if (cancelled) {
				void desktopApi.settings.closeRemoteComputerStream(subscriptionId);
				return;
			}
			subscription.current = subscriptionId;
			setStreaming(true);
		});
		const unsubscribe = desktopApi.settings.onRemoteComputerStream((event: RemoteStreamEvent) => {
			if (event.subscriptionId !== subscription.current || event.sessionId !== view.sessionId) return;
			if (event.kind === "frame") setLive((current) => applyRemoteStreamFrame(current, event.frame));
			if (event.kind === "done") setReloadKey((value) => value + 1);
			if (event.kind === "error") setError(event.message ?? t("sidebar.computer.unreachable"));
		});
		return () => {
			cancelled = true;
			unsubscribe();
			if (subscription.current) void desktopApi.settings.closeRemoteComputerStream(subscription.current);
			subscription.current = "";
		};
	}, [view.computerId, view.sessionId]);

	async function send(event: FormEvent) {
		event.preventDefault();
		const message = draft.trim();
		if (!message || sending) return;
		setSending(true);
		setError("");
		try {
			await desktopApi.settings.remoteComputerPrompt(view.computerId, view.sessionId, message);
			setDraft("");
			setReloadKey((value) => value + 1);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : t("sidebar.computer.unreachable"));
		} finally {
			setSending(false);
		}
	}

	return (
		<section className="flex h-full min-h-0 flex-col">
			{/* scroll-ok: bounded——store.messages 请求有界消息页；live 仅保留当前回合。 */}
			<div className="min-h-0 flex-1 overflow-auto p-4">
				<p className="mb-3 text-label text-muted-foreground">{t("sidebar.computer.runningHere")}</p>
				{!page && !error ? <p className="text-control text-muted-foreground">{t("sidebar.computer.loading")}</p> : null}
				{error ? <p className="text-control text-destructive">{error}</p> : null}
				<div className="flex flex-col gap-3">
					{page?.messages.map((message, index) => (
						<article key={`${message.id}-${index}`} className="rounded-lg border border-border-subtle px-3 py-2">
							<p className="text-label text-muted-foreground">{message.role}</p>
							<p className="whitespace-pre-wrap text-control">{message.text}</p>
						</article>
					))}
					{streaming || live.length ? (
						<article className="rounded-lg border border-border-subtle px-3 py-2">
							{live.map((part, index) =>
								part.type === "reasoning" ? (
									<p key={`reasoning-${index}`} className="text-label text-muted-foreground">
										{t("sidebar.computer.thinking")}: {part.text}
									</p>
								) : part.type === "tool" ? (
									<p key={part.toolCallId} className="text-label">
										{t(part.state === "done" ? "sidebar.computer.toolDone" : "sidebar.computer.toolRunning", { name: part.toolName })}
										{part.detail ? ` — ${part.detail}` : ""}
									</p>
								) : (
									<p key={`text-${index}`} className="whitespace-pre-wrap text-control">
										{part.text}
									</p>
								),
							)}
						</article>
					) : null}
				</div>
			</div>
			<form className="flex items-end gap-2 border-t border-border-subtle p-3" onSubmit={(event) => void send(event)}>
				<textarea
					className="min-h-10 flex-1 resize-none rounded-lg border border-border-subtle bg-transparent px-3 py-2 text-control outline-none"
					placeholder={t("sidebar.computer.promptPlaceholder")}
					value={draft}
					disabled={sending}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && !event.shiftKey && !isComposingImeEvent(event)) {
							event.preventDefault();
							event.currentTarget.form?.requestSubmit();
						}
					}}
				/>
				<Button type="submit" disabled={sending || !draft.trim()}>
					{sending ? t("sidebar.computer.sending") : t("sidebar.computer.send")}
				</Button>
			</form>
		</section>
	);
}
