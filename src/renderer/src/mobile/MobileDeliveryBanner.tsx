import { useEffect, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui-shadcn/button";
import { t } from "@/i18n";
import type { MobileDelivery } from "./mobileDelivery";

const idle = () => () => {};

function useNotice(delivery: MobileDelivery | undefined, id: string) {
	const attempt = useSyncExternalStore(
		delivery?.subscribe ?? idle,
		() => delivery?.get(id),
		() => undefined,
	);
	useEffect(() => {
		if (!delivery || !attempt) return;
		if (attempt.status !== "pending" && attempt.status !== "trust" && attempt.status !== "unknown") return;
		const timer = setTimeout(() => void delivery.refresh(id), attempt.status === "unknown" ? 3000 : 1200);
		return () => clearTimeout(timer);
	}, [delivery, attempt, id]);
	if (attempt?.status === "trust") return "web.deliveryTrust";
	if (!attempt?.interrupted) return null;
	if (attempt.status === "accepted") return "web.deliveryAccepted";
	if (attempt.status === "cancelled") return "web.deliveryCancelled";
	if (attempt.status === "rejected") return "web.deliveryRejected";
	return "web.deliveryUnconfirmed";
}

export function useMobileDelivery(delivery: MobileDelivery | undefined, id: string) {
	const notice = useNotice(delivery, id);
	return { notice, pending: notice === "web.deliveryTrust" || notice === "web.deliveryUnconfirmed" } as const;
}

type BannerProps = {
	delivery?: MobileDelivery;
	id: string;
	state: ReturnType<typeof useMobileDelivery>;
	streaming: boolean;
	recover: (notify: boolean) => Promise<void>;
	clearError: () => void;
};

export function MobileDeliveryBanner({ delivery, id, state, streaming, recover, clearError }: BannerProps) {
	if (!delivery || !state.notice) return null;
	const refresh = () => {
		void delivery.refresh(id);
		void recover(false);
	};
	const dismiss = () => {
		clearError();
		delivery.dismiss(id);
	};
	return (
		<div className="composer-above flex shrink-0 items-center gap-1 border-t border-border/60 bg-background px-3 py-1.5 text-caption" role="status">
			<span className="min-w-0 flex-1 leading-5">{t(state.notice)}</span>
			<Button type="button" size="sm" variant="ghost" onClick={refresh}>
				{t("web.deliveryRefresh")}
			</Button>
			{state.pending && !streaming ? (
				<Button type="button" size="sm" variant="ghost" onClick={() => void delivery.refresh(id, true)}>
					{t("common.cancel")}
				</Button>
			) : null}
			{state.notice !== "web.deliveryTrust" ? (
				<button type="button" className="flex size-8 shrink-0 items-center justify-center" aria-label={t("common.close")} onClick={dismiss}>
					<X className="size-4" />
				</button>
			) : null}
		</div>
	);
}
