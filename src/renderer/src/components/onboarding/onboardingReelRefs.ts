import { createRef, type RefObject } from "react";

export type ReelRefs = {
	cursor: RefObject<HTMLDivElement | null>;
	cursorRing: RefObject<HTMLDivElement | null>;
	toast: RefObject<HTMLDivElement | null>;
	toastText: RefObject<HTMLSpanElement | null>;
	// scene 1
	s1: RefObject<HTMLDivElement | null>;
	bkMenu: RefObject<HTMLDivElement | null>;
	bkiPi: RefObject<HTMLDivElement | null>;
	bkiDsh: RefObject<HTMLDivElement | null>;
	bkiAcp: RefObject<HTMLDivElement | null>;
	s1Bki: RefObject<HTMLSpanElement | null>;
	s1Bkl: RefObject<HTMLSpanElement | null>;
	s1Model: RefObject<HTMLSpanElement | null>;
	s1Eco: RefObject<HTMLDivElement | null>;
	// scene 2
	s2: RefObject<HTMLDivElement | null>;
	sp1: RefObject<HTMLSpanElement | null>;
	sp2: RefObject<HTMLSpanElement | null>;
	tab2: RefObject<HTMLDivElement | null>;
	paneL: RefObject<HTMLDivElement | null>;
	paneR: RefObject<HTMLDivElement | null>;
	sash: RefObject<HTMLDivElement | null>;
	dropZone: RefObject<HTMLDivElement | null>;
	dragGhost: RefObject<HTMLDivElement | null>;
	s2Shim: RefObject<HTMLSpanElement | null>;
	s2L2: RefObject<HTMLDivElement | null>;
	s2Lr: RefObject<HTMLDivElement | null>;
	s2R2: RefObject<HTMLDivElement | null>;
	s2Rc: RefObject<HTMLDivElement | null>;
	// scene 3
	s3: RefObject<HTMLDivElement | null>;
	sedStrip: RefObject<HTMLDivElement | null>;
	sedMask: RefObject<HTMLDivElement | null>;
	sedDlg: RefObject<HTMLDivElement | null>;
	sedSave: RefObject<HTMLSpanElement | null>;
	slashPop: RefObject<HTMLDivElement | null>;
	s3Input: RefObject<HTMLDivElement | null>;
	// scene 4
	s4: RefObject<HTMLDivElement | null>;
	annoOutline: RefObject<HTMLDivElement | null>;
	annoPin: RefObject<HTMLDivElement | null>;
	annoCap: RefObject<HTMLDivElement | null>;
	brBtn: RefObject<HTMLDivElement | null>;
	s4Chip: RefObject<HTMLSpanElement | null>;
	s4Typed: RefObject<HTMLSpanElement | null>;
	s4Ph: RefObject<HTMLSpanElement | null>;
	s4U1: RefObject<HTMLDivElement | null>;
	s4Pg: RefObject<HTMLDivElement | null>;
	s4A1: RefObject<HTMLDivElement | null>;
};

/** 一次性构造全部动画 DOM ref（组件挂载期间稳定不变）。 */
export function createReelRefs(): ReelRefs {
	return {
		cursor: createRef(),
		cursorRing: createRef(),
		toast: createRef(),
		toastText: createRef(),
		s1: createRef(),
		bkMenu: createRef(),
		bkiPi: createRef(),
		bkiDsh: createRef(),
		bkiAcp: createRef(),
		s1Bki: createRef(),
		s1Bkl: createRef(),
		s1Model: createRef(),
		s1Eco: createRef(),
		s2: createRef(),
		sp1: createRef(),
		sp2: createRef(),
		tab2: createRef(),
		paneL: createRef(),
		paneR: createRef(),
		sash: createRef(),
		dropZone: createRef(),
		dragGhost: createRef(),
		s2Shim: createRef(),
		s2L2: createRef(),
		s2Lr: createRef(),
		s2R2: createRef(),
		s2Rc: createRef(),
		s3: createRef(),
		sedStrip: createRef(),
		sedMask: createRef(),
		sedDlg: createRef(),
		sedSave: createRef(),
		slashPop: createRef(),
		s3Input: createRef(),
		s4: createRef(),
		annoOutline: createRef(),
		annoPin: createRef(),
		annoCap: createRef(),
		brBtn: createRef(),
		s4Chip: createRef(),
		s4Typed: createRef(),
		s4Ph: createRef(),
		s4U1: createRef(),
		s4Pg: createRef(),
		s4A1: createRef(),
	};
}
