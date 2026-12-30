import { createContext, useContext } from "react";

/** 过程行展开到共享时间线，组内工具卡不再创建自己的限高滚动区。 */
export const ProcessGroupBodyScrollContext = createContext(false);

export function useInsideProcessGroupBody(): boolean {
	return useContext(ProcessGroupBodyScrollContext);
}
