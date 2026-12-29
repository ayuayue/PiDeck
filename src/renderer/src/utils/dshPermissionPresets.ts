/** DSH 权限预设（与 host 预设表一致；顺序即展示顺序）。 */
export const DSH_PERMISSION_PRESETS = [
	{ id: "read-only", labelKey: "dshPermission.readOnly", descriptionKey: "dshPermission.readOnlyDesc", strength: "strict" },
	{ id: "workspace-write", labelKey: "dshPermission.workspaceWrite", descriptionKey: "dshPermission.workspaceWriteDesc", strength: "standard" },
	{ id: "danger-full-access", labelKey: "dshPermission.fullAccess", descriptionKey: "dshPermission.fullAccessDesc", strength: "relaxed" },
] as const;
