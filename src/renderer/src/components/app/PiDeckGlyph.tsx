import { useId } from "react";

const SQUIRCLE_PATH = "M8 0C12.375 0 13.8 0 14.9 1.1C16 2.2 16 3.625 16 8C16 12.375 16 13.8 14.9 14.9C13.8 16 12.375 16 8 16C3.625 16 2.2 16 1.1 14.9C0 13.8 0 12.375 0 8C0 3.625 0 2.2 1.1 1.1C2.2 0 3.625 0 8 0Z";
const PD_D_PATH = "M2.5 2.5H8A5.5 5.5 0 0 1 8 13.5H6.25V11H8A3 3 0 0 0 8 5H2.5Z";
const PD_P_PATH = "M2.5 6.25H8A1.75 1.75 0 0 1 8 9.75H5V13.5H2.5Z";

/** 与 assets/brand/pideck.svg 共用 16 格画板；有框态采用超椭圆精修，透明标题栏裁到主体并随主题换色。 */
export function PiDeckGlyph({ size, framed = false, playOnClick = false }: { size: number; framed?: boolean; playOnClick?: boolean }) {
	const id = useId();
	const onClick = playOnClick
		? (event: React.MouseEvent<SVGSVGElement>) => {
				event.stopPropagation();
				if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
				for (const node of event.currentTarget.querySelectorAll("[data-pd-accent]")) {
					node.animate(
						[
							{ transform: "translateY(2px)", opacity: 0 },
							{ transform: "translateY(0)", opacity: 1 },
						],
						{ duration: 260, easing: "ease-out" },
					);
				}
			}
		: undefined;

	if (!framed) {
		return (
			<svg viewBox="2.5 2.5 11 11" width={size} height={size} aria-hidden="true" onClick={onClick}>
				<path fill="currentColor" d={PD_D_PATH} />
				<path data-pd-accent="" fill="#ED5528" className="dark:fill-[#FF7445]" d={PD_P_PATH} />
			</svg>
		);
	}

	return (
		<svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" onClick={onClick}>
			<defs>
				<clipPath id={`${id}-clip`}>
					<path d={SQUIRCLE_PATH} />
				</clipPath>
				<linearGradient id={`${id}-lbg`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor="#FFFFFF" />
					<stop offset="100%" stopColor="#F6F8FA" />
				</linearGradient>
				<linearGradient id={`${id}-lp`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor="#F56534" />
					<stop offset="100%" stopColor="#E04A1D" />
				</linearGradient>
				<linearGradient id={`${id}-dbg`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor="#1C2D3D" />
					<stop offset="52%" stopColor="#15222E" />
					<stop offset="100%" stopColor="#0F1923" />
				</linearGradient>
				<linearGradient id={`${id}-drim`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor="rgba(255,255,255,0.22)" />
					<stop offset="100%" stopColor="rgba(255,255,255,0.06)" />
				</linearGradient>
				<linearGradient id={`${id}-dd`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor="#FFFFFF" />
					<stop offset="100%" stopColor="#F6F3EC" />
				</linearGradient>
				<linearGradient id={`${id}-dp`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor="#FF8657" />
					<stop offset="100%" stopColor="#F35C2B" />
				</linearGradient>
			</defs>
			<g clipPath={`url(#${id}-clip)`} className="dark:hidden">
				<rect width="16" height="16" fill={`url(#${id}-lbg)`} />
				<g transform="translate(0.25 0)">
					<path fill="#15222E" d={PD_D_PATH} />
					<path data-pd-accent="" fill={`url(#${id}-lp)`} d={PD_P_PATH} />
				</g>
				<path d={SQUIRCLE_PATH} fill="none" stroke="rgba(15,25,35,0.14)" strokeWidth="0.35" />
			</g>
			<g clipPath={`url(#${id}-clip)`} className="hidden dark:block">
				<rect width="16" height="16" fill={`url(#${id}-dbg)`} />
				<g transform="translate(0.25 0)">
					<path fill={`url(#${id}-dd)`} d={PD_D_PATH} />
					<path data-pd-accent="" fill={`url(#${id}-dp)`} d={PD_P_PATH} />
				</g>
				<path d={SQUIRCLE_PATH} fill="none" stroke={`url(#${id}-drim)`} strokeWidth="0.4" />
			</g>
		</svg>
	);
}
