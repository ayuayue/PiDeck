import type { Project } from "../../shared/types";
import type { ProjectInsertPosition } from "../../shared/types/settings";
import { getAppLogger } from "../logging/sharedLogger";

/** 落位只需要这两个方法（ProjectStore 的结构子集，单测可直接构造）。 */
export type NewProjectPlacementStore = {
	list(): Project[];
	reorder(projectIds: string[]): Promise<Project[]>;
};

/** 设置里「新项目位置」：只认 top，缺字段/脏值一律底部（= 历史行为）。 */
export function readNewProjectPosition(settings: { newProjectPosition?: ProjectInsertPosition } | undefined): ProjectInsertPosition {
	return settings?.newProjectPosition === "top" ? "top" : "bottom";
}

/**
 * 用户主动添加/新建的项目按设置落位（settings.newProjectPosition）。
 *
 * 为什么不改 `ProjectStore.add`：那里只按 sortOrder = max+1 追加到末尾，而「新项目放顶部」
 * 是展示层偏好；入库后用既有的 `reorder()` 把新项目排到最前，其余项目相对顺序不变。
 * 只用于用户主动入口（选择框 / 右键打开 / WSL 选择 / 远端登记 / Web 新建）：
 * 按会话 cwd 自动建项目的链路保持末尾，否则列表会自己乱动。
 *
 * 先入库再排序，是刻意的：
 * `add()` 成功后再 `reorder()` 是第二次持久化，两者之间不是一个事务。若此时另一个实例正持有
 * `projects.json.lock`，`reorder()` 会抛 PROJECT_STORE_BUSY——但项目**已经落盘**。把这种部分
 * 成功当作添加失败上报，会让用户以为没加上而重复添加（库里实际已有一条），所以这里吞掉落位
 * 失败、降级成「排在末尾」，错误仍进日志保留可观测性；调用方永远拿到已提交的项目。
 */
export async function placeNewProject<T extends Project | null>(store: NewProjectPlacementStore, project: T, settings: { newProjectPosition?: ProjectInsertPosition } | undefined): Promise<T> {
	if (!project || readNewProjectPosition(settings) !== "top") return project;
	// 内置聊天恒在最前且 sortOrder 固定 -1，不参与重排（reorder 内部也会跳过它）。
	const others = store
		.list()
		.filter((entry) => entry.id !== project.id && entry.kind !== "chat")
		.map((entry) => entry.id);
	if (others.length === 0) return project;
	try {
		await store.reorder([project.id, ...others]);
	} catch (error) {
		// 已提交的新增不能被落位失败抹掉：只降级排序，并把原因记进日志（锁竞争通常可自愈）。
		void getAppLogger()?.error("project-placement", "New project placement failed; keeping default order", {
			projectId: project.id,
			cause: error instanceof Error ? error.message : String(error),
		});
	}
	return project;
}
