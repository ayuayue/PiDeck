/** 轮次分页的调用选项。放独立文件，避免继续往存量巨文件里加行。 */
export type SessionTurnPageOptions = {
	projectId?: string;
	includeBeforeEntry?: boolean;
	/** 分页时代的 entryId 游标（远端页仍用它） */
	afterEntryId?: string;
	/** 跳表名次游标：下一段的起点下标，跳转后不会解析错 */
	afterRank?: number;
	/** 按名次取「读到第 N 条为止」的一页（目录跳转），绕过运行时缓存 */
	beforeRank?: number;
	/** UI 目录的 0 起用户轮次 rank；转换为活动分支消息边界。 */
	beforeTurnRank?: number;
};
