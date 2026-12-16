import { atom } from "jotai";

/** 连接工作台弹框开关；全应用唯一挂载点在 WorkbenchAppOverlays。 */
export const connectedWorkbenchOpenAtom = atom(false);
