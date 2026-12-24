import { atom } from "jotai";
import { COMPUTER_SCOPE_LOCAL, type ComputerScope } from "../components/sidebar/computerScope";

/**
 * 侧栏当前电脑。只过滤已经登记的项目和会话，不打开第二套浏览器，也不写入 settings.json。
 */
export const computerScopeAtom = atom<ComputerScope>(COMPUTER_SCOPE_LOCAL);
