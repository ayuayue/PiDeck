export type Location = "sidebar" | "composer" | "message" | "messageMenu" | "palette";

export interface PluginSetting {
  id: string;
  label: string;
  type: "text" | "toggle" | "select";
  default: string | boolean;
  options?: string[];
}

export interface PluginFormField extends PluginSetting {
  required?: boolean;
  multiline?: boolean;
  maxLength?: number;
}

export type Action =
  | { type: "page.open" | "panel.open"; page: string }
  | { type: "composer.insert"; text: string; settings?: string[] }
  | { type: "drawer.open"; tab: "files" | "git" | "context" };

export interface PluginCommand {
  id: string;
  title: string;
  action: Action;
  locations: Location[];
  order: number;
  icon: "book" | "star" | "panel" | "puzzle";
  shortcut?: string;
}

export type ContextField = "project.name" | "session.title";

export interface PluginPage {
  id: string;
  title: string;
  content: (
    | { type: "heading" | "text"; text: string }
    | { type: "button"; command: string }
    | { type: "context"; fields: ContextField[] }
    | { type: "form"; command: string; title: string; fields: PluginFormField[] }
    | { type: "records"; collection: string }
  )[];
}

export interface Contributions {
  commands: PluginCommand[];
  pages: PluginPage[];
  settings?: PluginSetting[];
}

export const CONTRIBUTION_LIMITS = {
  commands: 32,
  pages: 16,
  pageContent: 32,
  commandTitle: 48,
  pageTitle: 48,
  text: 500,
  settings: 12,
  settingLabel: 32,
  settingText: 256,
  settingOption: 32,
  formText: 2000,
} as const;

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(value) && value !== "constructor" && value !== "prototype";
}
function text(value: unknown, max: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
}
function settingLine(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max
    && !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(value);
}

export function isPluginSettingValue(field: Pick<PluginSetting, "type" | "options">, value: unknown): value is string | boolean {
  if (field.type === "text") return settingLine(value, CONTRIBUTION_LIMITS.settingText);
  if (field.type === "toggle") return typeof value === "boolean";
  return typeof value === "string" && (field.options?.includes(value) ?? false);
}

function fail(message: string): never { throw Error(message); }

function readSettings(raw: unknown): PluginSetting[] {
  if (!Array.isArray(raw) || raw.length > CONTRIBUTION_LIMITS.settings) return fail("设置字段必须为数组（最多 12 项）");
  const settings = Array.from(raw, (entry): PluginSetting => {
    if (!object(entry) || !id(entry.id)) return fail("设置字段或标识无效");
    if (!settingLine(entry.label, CONTRIBUTION_LIMITS.settingLabel) || !entry.label.trim()) return fail("设置标签无效（最多 32 个字符）");
    if (entry.type !== "text" && entry.type !== "toggle" && entry.type !== "select") return fail("不支持的设置类型");
    const keys = ["id", "label", "type", "default"];
    const field: PluginSetting = { id: entry.id, label: entry.label, type: entry.type, default: entry.default as string | boolean };
    if (field.type === "select") {
      keys.push("options");
      const options = entry.options;
      if (!Array.isArray(options) || options.length < 2 || options.length > 8 || new Set(options).size !== options.length
          || Array.from(options).some(option => !settingLine(option, CONTRIBUTION_LIMITS.settingOption) || !option.trim())) {
        return fail("选择设置需要 2–8 个不同的单行选项（每项最多 32 个字符）");
      }
      field.options = [...options];
    }
    if (!exact(entry, keys)) return fail("设置字段或标识无效");
    if (!isPluginSettingValue(field, field.default)) return fail("设置默认值无效");
    return field;
  });
  if (new Set(settings.map((field) => field.id)).size !== settings.length) return fail("设置标识重复");
  return settings;
}

function readAction(raw: unknown): Action {
  if (!object(raw) || typeof raw.type !== "string") return fail("动作无效");
  if (raw.type === "page.open" || raw.type === "panel.open") {
    if (!exact(raw, ["type", "page"]) || !id(raw.page)) return fail("页面动作字段无效");
    return { type: raw.type, page: raw.page };
  }
  if (raw.type === "composer.insert") {
    if (!exact(raw, ["type", "text", "settings"]) || !text(raw.text, CONTRIBUTION_LIMITS.text)) return fail("输入动作文本无效");
    if (!("settings" in raw)) return { type: "composer.insert", text: raw.text };
    if (!Array.isArray(raw.settings) || raw.settings.length > CONTRIBUTION_LIMITS.settings) return fail("输入动作设置引用无效");
    const settings = Array.from(raw.settings);
    if (!settings.every(id) || new Set(settings).size !== settings.length) return fail("输入动作设置引用无效");
    return { type: "composer.insert", text: raw.text, settings };
  }
  if (raw.type === "drawer.open") {
    if (!exact(raw, ["type", "tab"]) || (raw.tab !== "files" && raw.tab !== "git" && raw.tab !== "context")) return fail("抽屉标签无效");
    return { type: "drawer.open", tab: raw.tab };
  }
  return fail("不支持的动作类型");
}

export type PluginForm = Extract<PluginPage["content"][number], { type: "form" }>;

export function validFormValue(field: PluginFormField, value: unknown): boolean {
  if (field.type !== "text") return isPluginSettingValue(field, value);
  const max = field.maxLength ?? CONTRIBUTION_LIMITS.settingText;
  return typeof value === "string" && value.length <= max &&
    settingLine(field.multiline ? value.replace(/\n/g, "") : value, max);
}

function readForm(raw: Record<string, unknown>): PluginForm {
  if (!exact(raw, ["type", "command", "title", "fields"]) || !id(raw.command) || !text(raw.title, CONTRIBUTION_LIMITS.pageTitle) ||
      !Array.isArray(raw.fields) || raw.fields.length < 1 || raw.fields.length > CONTRIBUTION_LIMITS.settings) return fail("表单字段无效");
  const fields = Array.from(raw.fields, (entry): PluginFormField => {
    if (!object(entry) || entry.type !== "text") return readSettings([entry])[0];
    const { required = false, multiline = false, maxLength = multiline ? CONTRIBUTION_LIMITS.formText : CONTRIBUTION_LIMITS.settingText, ...base } = entry;
    if (typeof required !== "boolean" || typeof multiline !== "boolean" || typeof maxLength !== "number" ||
        !Number.isInteger(maxLength) || maxLength < 1 || maxLength > CONTRIBUTION_LIMITS.formText) return fail("表单文本属性无效");
    const [field] = readSettings([{ ...base, default: "" }]);
    if (typeof entry.default !== "string") return fail("表单默认文本无效");
    const result = { ...field, required, multiline, maxLength, default: entry.default };
    if (!validFormValue(result, result.default)) return fail("表单默认文本无效");
    return result;
  });
  if (new Set(fields.map(field => field.id)).size !== fields.length) return fail("表单字段标识重复");
  return { type: "form", command: raw.command, title: raw.title, fields };
}

export function readContributions(raw: unknown, permissions: readonly string[]): Contributions {
  if (!object(raw) || !exact(raw, ["commands", "pages", "settings"])) return fail("贡献字段无效");
  if (!Array.isArray(raw.commands) || raw.commands.length < 1 || raw.commands.length > CONTRIBUTION_LIMITS.commands) return fail("需要 1–32 个命令");
  const pageRaw = raw.pages === undefined ? [] : raw.pages;
  if (!Array.isArray(pageRaw) || pageRaw.length > CONTRIBUTION_LIMITS.pages) return fail("页面最多 16 个");
  const commands = raw.commands.map((entry): PluginCommand => {
    if (!object(entry) || !exact(entry, ["id", "title", "action", "locations", "order", "icon", "shortcut"]) || !id(entry.id)) return fail("命令字段或标识无效");
    if (!text(entry.title, CONTRIBUTION_LIMITS.commandTitle)) return fail("命令标题无效（最多 48 个字符）");
    const action = readAction(entry.action);
    const locationsRaw = entry.locations === undefined ? ["palette"] : entry.locations;
    if (!Array.isArray(locationsRaw) || locationsRaw.length > 5 || locationsRaw.some((loc) => typeof loc !== "string" || !["sidebar", "composer", "message", "messageMenu", "palette"].includes(loc)) || new Set(locationsRaw).size !== locationsRaw.length) return fail("命令入口无效");
    const order = entry.order === undefined ? 0 : entry.order;
    if (typeof order !== "number" || !Number.isInteger(order) || order < -1000 || order > 1000) return fail("命令顺序必须为 -1000 到 1000 的整数");
    const icon = entry.icon === undefined ? "puzzle" : entry.icon;
    if (typeof icon !== "string" || !["book", "star", "panel", "puzzle"].includes(icon)) return fail("命令图标无效");
    // A dedicated chord family, disjoint from the shell's mod / mod+shift bindings.
    const shortcut = entry.shortcut;
    if (shortcut !== undefined && (typeof shortcut !== "string" || !/^mod\+alt\+[a-z]$/.test(shortcut))) {
      return fail("快捷键仅支持 mod+alt+小写英文字母");
    }
    if (shortcut && !locationsRaw.includes("palette") && !locationsRaw.includes("sidebar")) return fail("快捷键命令必须有侧栏或命令面板入口");
    if (action.type === "composer.insert" && !permissions.includes("composer.insert")) return fail("composer.insert 动作需要声明权限");
    return { id: entry.id, title: entry.title, action, locations: locationsRaw as Location[], order, icon: icon as PluginCommand["icon"], ...(shortcut ? { shortcut } : {}) };
  });
  if (new Set(commands.map((item) => item.id)).size !== commands.length) return fail("命令标识重复");
  const shortcuts = commands.flatMap(command => command.shortcut ? [command.shortcut] : []);
  if (new Set(shortcuts).size !== shortcuts.length) return fail("插件内快捷键重复");
  const settings = "settings" in raw ? readSettings(raw.settings) : undefined;
  const settingIds = new Set(settings?.map(({ id }) => id));
  for (const command of commands) if (command.action.type === "composer.insert" && command.action.settings?.some((setting) => !settingIds.has(setting))) return fail("输入动作引用了不存在的设置");
  const pages = pageRaw.map((entry): PluginPage => {
    if (!object(entry) || !exact(entry, ["id", "title", "content"]) || !id(entry.id)) return fail("页面字段或标识无效");
    if (!text(entry.title, CONTRIBUTION_LIMITS.pageTitle)) return fail("页面标题无效（最多 48 个字符）");
    if (!Array.isArray(entry.content) || entry.content.length > CONTRIBUTION_LIMITS.pageContent) return fail("页面内容最多 32 项");
    const last = entry.content.length - 1;
    const content = entry.content.map((item, index) => {
      if (!object(item) || typeof item.type !== "string") return fail("页面内容项无效");
      if (item.type === "heading" || item.type === "text") {
        if (!exact(item, ["type", "text"]) || !text(item.text, CONTRIBUTION_LIMITS.text)) return fail("页面文本无效（最多 500 个字符）");
        return { type: item.type, text: item.text } as const;
      }
      if (item.type === "button") {
        if (!exact(item, ["type", "command"]) || !id(item.command)) return fail("页面按钮命令无效");
        return { type: "button", command: item.command } as const;
      }
      if (item.type === "context") {
        if (index !== 0) return fail("上下文只能放在页面首项");
        if (!exact(item, ["type", "fields"]) || !Array.isArray(item.fields) || !item.fields.length || item.fields.length > 2 ||
            new Set(item.fields).size !== item.fields.length) return fail("上下文字段无效或重复");
        const fields = item.fields.map((field): ContextField => {
          if (field !== "project.name" && field !== "session.title") return fail("不支持的上下文字段");
          if (field === "project.name" && !permissions.includes("context.project")) return fail("项目名称需要 context.project 权限");
          if (field === "session.title" && !permissions.includes("context.session")) return fail("会话标题需要 context.session 权限");
          return field;
        });
        return { type: "context", fields } as const;
      }
      if (item.type === "form") {
        if (index !== last) return fail("表单只能放在页面末尾");
        return readForm(item);
      }
      if (item.type === "records") {
        if (!permissions.includes("storage.project")) return fail("记录列表需要 storage.project 权限");
        if (!exact(item, ["type", "collection"]) || !id(item.collection)) return fail("记录集合标识无效");
        if (index !== last) return fail("记录列表只能放在页面末尾");
        return { type: "records", collection: item.collection } as const;
      }
      return fail("不支持的页面内容类型");
    });
    return { id: entry.id, title: entry.title, content };
  });
  if (new Set(pages.map((item) => item.id)).size !== pages.length) return fail("页面标识重复");
  if (pages.some((page) => commands.some((command) => command.id === page.id))) return fail("命令与页面标识不能重复");
  const commandIds = new Set(commands.map((item) => item.id));
  for (const { action } of commands) if ((action.type === "page.open" || action.type === "panel.open") && !pages.some(page => page.id === action.page)) return fail("命令引用了不存在的页面");
  const pageButtons = pages.flatMap((page) => page.content.filter((item) => item.type === "button").map((item) => item.command));
  if (pageButtons.some((command) => !commandIds.has(command))) return fail("页面按钮引用了不存在的命令");
  const forms = pages.flatMap(page => page.content.filter(item => item.type === "form"));
  const formCommands = new Set(forms.map(form => form.command));
  for (const commandId of formCommands) {
    const command = commands.find(item => item.id === commandId);
    if (command?.action.type !== "composer.insert" || command.action.settings || command.locations.length ||
        pageButtons.includes(commandId)) return fail("表单需要独立的无入口草稿插入命令");
  }
  if (!commands.some((item) => item.locations.length > 0)) return fail("至少需要一个工作台入口");
  if (commands.some((item) => item.locations.length === 0 && !pageButtons.includes(item.id) && !formCommands.has(item.id))) return fail("无入口命令必须由页面按钮引用");
  if (pages.some((page) => !commands.some((item) => item.locations.length > 0 && (item.action.type === "page.open" || item.action.type === "panel.open") && item.action.page === page.id))) return fail("每个页面都必须由工作台入口打开");
  return { commands, pages, ...(settings ? { settings } : {}) };
}
