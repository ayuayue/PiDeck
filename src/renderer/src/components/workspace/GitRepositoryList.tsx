import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ListTree } from "lucide-react";
import { GitSectionContext, useScrollMargin } from "../../hooks/git/useScrollMargin";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";

type Repository = { value: string; label: string; panel: ReactNode };
/** 本机和 SSH 使用同一套导航与外层视口。跳转只移动列表，不改变历史图的独立仓库作用域。 */
export function GitRepositoryList({ items }: { items: Repository[] }) {
	const viewport = useScrollMargin(JSON.stringify(items.map((item) => item.value)));
	return (
		// scroll-ok: bounded —— 仓库发现最多 50 个 section，变更行共享此视口虚拟化。
		<div ref={viewport.scrollRef} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
			{items.map((item) => (
				<RepositorySection key={item.value} item={item} items={items} viewport={viewport} />
			))}
		</div>
	);
}
function RepositorySection({ item, items, viewport }: { item: Repository; items: Repository[]; viewport: ReturnType<typeof useScrollMargin> }) {
	const { register, scrollRef, jump } = viewport;
	const section = useRef<HTMLElement>(null);
	const title = useRef<HTMLButtonElement>(null);
	const destination = useRef<string | null>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const [margin, setMargin] = useState(0);
	const [collapsed, setCollapsed] = useState(false);
	const [visible, setVisible] = useState(false);
	const [total, reportTotal] = useState<number>();
	useEffect(() => {
		const node = section.current;
		if (!node) return;
		return register(node, {
			contentRef,
			setMargin,
			setVisible,
			jump: () => {
				setCollapsed(false);
				requestAnimationFrame(() => {
					const root = scrollRef.current;
					if (!root || !node.isConnected) return;
					root.scrollTop += node.getBoundingClientRect().top - root.getBoundingClientRect().top;
					title.current?.focus({ preventScroll: true });
				});
			},
		});
	}, [register, scrollRef]);
	return (
		<section ref={section} data-git-repository={item.value} className="shrink-0 border-b border-[var(--git-panel-border)] last:border-b-0">
			<div className="sticky top-0 z-10 flex h-8 items-center gap-1 border-b border-[var(--git-panel-border)] bg-bg-page-raised px-2 text-control">
				<button
					ref={title}
					type="button"
					aria-expanded={!collapsed}
					title={item.value || item.label}
					onClick={() => {
						// 折叠正在吸顶的大仓时让标题留在原位，而不是掉到最后一个仓库。
						const root = scrollRef.current;
						if (root && section.current && !collapsed) root.scrollTop += Math.min(0, section.current.getBoundingClientRect().top - root.getBoundingClientRect().top);
						setCollapsed((v) => !v);
					}}
					className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm text-left font-semibold hover:bg-bg-hover focus-visible:ring-1 focus-visible:ring-ring"
				>
					<ChevronDown size={14} className={collapsed ? "shrink-0 -rotate-90" : "shrink-0"} aria-hidden />
					<span className="truncate">{item.label}</span>
				</button>
				<span className="shrink-0 text-caption text-text-secondary tabular-nums" data-testid="git-repository-count">
					{total ?? "—"}
				</span>
				{items.length > 1 && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button variant="ghost" size="icon-sm" className="size-6" title={t("git.jumpRepo")} aria-label={t("git.jumpRepo")}>
								<ListTree size={14} aria-hidden />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							className="max-w-[min(90vw,24rem)]"
							onCloseAutoFocus={(event) => {
								// 等菜单解除焦点锁再跳转，否则 Radix 会把滚动位置带回原触发器。
								const path = destination.current;
								if (path === null) return;
								destination.current = null;
								event.preventDefault();
								jump(path);
							}}
						>
							{items.map((other) => (
								<DropdownMenuItem
									key={other.value}
									onSelect={() => {
										destination.current = other.value;
									}}
									title={other.value || other.label}
								>
									<span className="truncate">{other.value || other.label}</span>
								</DropdownMenuItem>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			<div hidden={collapsed}>
				<GitSectionContext.Provider value={{ scrollRef, contentRef, margin, collapsed, active: visible && !collapsed, reportTotal }}>{item.panel}</GitSectionContext.Provider>
			</div>
		</section>
	);
}
