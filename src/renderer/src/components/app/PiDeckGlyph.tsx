/** 与 assets/brand/pideck.svg 共用 16 格画板；透明标题栏裁到主体并随主题换色。 */
export function PiDeckGlyph({ size, framed = false, playOnClick = false }: { size: number; framed?: boolean; playOnClick?: boolean }) {
	return (
		<svg
			viewBox={framed ? "0 0 16 16" : "2.5 2.5 11 11"}
			width={size}
			height={size}
			aria-hidden="true"
			onClick={
				playOnClick
					? (event) => {
							event.stopPropagation();
							if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
							event.currentTarget.lastElementChild?.animate(
								[
									{ transform: "translateY(2px)", opacity: 0 },
									{ transform: "translateY(0)", opacity: 1 },
								],
								{ duration: 260, easing: "ease-out" },
							);
						}
					: undefined
			}
		>
			{framed && <rect width="16" height="16" rx="3.5625" fill="#FFFFFF" className="dark:fill-[#16222D]" />}
			<path fill={framed ? "#16222D" : "currentColor"} className={framed ? "dark:fill-[#FAF8F2]" : undefined} d="M2.5 2.5H8A5.5 5.5 0 0 1 8 13.5H6.25V11H8A3 3 0 0 0 8 5H2.5Z" />
			<path fill="#ED5528" className="dark:fill-[#FF7445]" d="M2.5 6.25H8A1.75 1.75 0 0 1 8 9.75H5V13.5H2.5Z" />
		</svg>
	);
}
