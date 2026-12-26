import { createContext } from "react";
import type { TimelineNodeDemand } from "./timelineNodeDemand";

/** Legacy rows outside the flat viewport have no owning queue. */
export const TimelineDemandContext = createContext<TimelineNodeDemand | null>(null);
