/** NSH 布局用逻辑点；控件尺寸、描边和图形对齐不属于间距。 */
export const SPACE = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  panel: 20,
  xl: 24,
  gutter: 28,
  xxl: 32,
  empty: 40,
} as const;

/** 父容器按关系定间距：从内向外逐级增大，列表行还要计入相邻行的内边距。 */
export const GAP = {
  tight: SPACE.xs, // 图标与标签、标题与说明
  related: SPACE.sm, // 同一项里的控件或图文
  group: SPACE.md, // 并列卡片、表单字段
  block: SPACE.lg, // 内容块、树的一级缩进
  section: SPACE.xl, // 分区、对话轮次
  region: SPACE.xxl, // 独立区域
} as const;

export const LAYOUT = {
  titleBarHeight: 42,
  workspaceTabsHeight: 48,
  drawerToolbarHeight: 40,
  contentMax: 720,
  contentWide: 960,
  sessionTabWidths: {
    standard: { regular: 196, pinned: 140 },
    compact: { regular: 140, pinned: 104 },
    wide: { regular: 280, pinned: 196 },
  },
  gutter: SPACE.gutter,
  actionMin: 288,
} as const;
