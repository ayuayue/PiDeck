import { tr } from './i18n';
import { ResourceMessageError } from './i18n/resources';

// 对齐 Electron src/renderer/src/config/mcpServiceCatalog.ts 的第三方服务；NSH 独立打包，不依赖 renderer。
export const categories = { dev: "开发", work: "协作", maps: "出行", search: "搜索", data: "商业数据", design: "设计" } as const;
export type Field = { label: string; kind: "header" | "bearer" | "args" | "env" | "url-query"; key: string; optional?: boolean };
type Server = { url?: string; command?: string; args?: string[]; env?: Record<string, string>; headers?: Record<string, string> };
export interface Preset {
  id: string;
  title: string;
  category: keyof typeof categories;
  description: string;
  docs: string;
  server: Server;
  oauth?: boolean;
  fields?: Field[];
}
export const presets: Preset[] = [
  {
    id: "context7", title: "Context7", category: "dev", description: "查询开发库的最新文档和示例代码",
    docs: "https://github.com/upstash/context7",
    server: { url: "https://mcp.context7.com/mcp" },
    fields: [
      { label: "Context7 API Key（可选，提高限额）", kind: "bearer", key: "Authorization", optional: true },
    ],
  },
  {
    id: "modelscope", title: "魔搭 ModelScope", category: "dev", description: "搜索模型、数据集和论文，生成图片",
    docs: "https://github.com/modelscope/modelscope-mcp-server",
    server: { command: "uvx", args: ["modelscope-mcp-server"] },
    fields: [
      { label: "魔搭访问令牌", kind: "env", key: "MODELSCOPE_API_TOKEN" },
    ],
  },
  {
    id: "playwright", title: "Playwright", category: "dev", description: "操作浏览器，测试网页交互和截图",
    docs: "https://github.com/microsoft/playwright-mcp",
    server: { command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  },
  {
    id: "chrome-devtools", title: "Chrome DevTools", category: "dev", description: "调试 Chrome 页面，分析网络请求和性能",
    docs: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
    server: { command: "npx", args: ["-y", "chrome-devtools-mcp@latest"] },
  },
  {
    id: "github", title: "GitHub", category: "dev", description: "查询仓库、Issue、PR 与 Actions",
    docs: "https://github.com/github/github-mcp-server",
    server: { url: "https://api.githubcopilot.com/mcp/" },
    fields: [
      { label: "GitHub Personal Access Token", kind: "bearer", key: "Authorization" },
    ],
  },
  {
    id: "sentry", title: "Sentry", category: "dev", description: "排查异常、追踪和性能问题",
    docs: "https://github.com/getsentry/sentry-mcp",
    server: { url: "https://mcp.sentry.dev/mcp" }, oauth: true,
  },
  {
    id: "supabase", title: "Supabase", category: "dev", description: "管理项目、表结构和数据",
    docs: "https://supabase.com/docs/guides/ai-tools/mcp",
    server: { url: "https://mcp.supabase.com/mcp" }, oauth: true,
  },
  {
    id: "linear", title: "Linear", category: "work", description: "管理项目、Issue 和评论",
    docs: "https://linear.app/docs/mcp",
    server: { url: "https://mcp.linear.app/mcp" }, oauth: true,
  },
  {
    id: "notion", title: "Notion", category: "work", description: "搜索工作区，读写页面",
    docs: "https://developers.notion.com/docs/mcp",
    server: { url: "https://mcp.notion.com/mcp" }, oauth: true,
  },
  {
    id: "lark-mcp", title: "飞书 (Lark)", category: "work", description: "读写云文档、日历、消息和多维表格",
    docs: "https://github.com/larksuite/lark-openapi-mcp",
    server: { command: "npx", args: ["-y", "@larksuiteoapi/lark-mcp", "mcp"] },
    fields: [
      { label: "飞书 App ID", kind: "args", key: "-a" },
      { label: "飞书 App Secret", kind: "args", key: "-s" },
    ],
  },
  {
    id: "dingtalk-mcp", title: "钉钉", category: "work", description: "管理通讯录、日程、待办和消息",
    docs: "https://open.dingtalk.com/document/ai-dev/second-level-node-1",
    server: { command: "npx", args: ["-y", "dingtalk-mcp@latest"] },
    fields: [
      { label: "钉钉 Client ID（AppKey）", kind: "env", key: "DINGTALK_Client_ID" },
      { label: "钉钉 Client Secret（AppSecret）", kind: "env", key: "DINGTALK_Client_Secret" },
    ],
  },
  {
    id: "alipay-mcp", title: "支付宝开放平台", category: "work", description: "接入支付、账单和退款，建议先使用沙箱",
    docs: "https://www.npmjs.com/package/@alipay/mcp-server-alipay",
    server: { command: "npx", args: ["-y", "@alipay/mcp-server-alipay"] },
    fields: [
      { label: "支付宝应用 ID（APP ID）", kind: "env", key: "AP_APP_ID" },
      { label: "应用私钥", kind: "env", key: "AP_APP_KEY" },
      { label: "支付宝公钥", kind: "env", key: "AP_PUB_KEY" },
    ],
  },
  {
    id: "tencent-docs", title: "腾讯文档", category: "work", description: "搜索、读取和创建文档与表格",
    docs: "https://docs.qq.com/open/document/mcp/get-token",
    server: { url: "https://docs.qq.com/openapi/mcp" },
    fields: [
      { label: "腾讯文档 MCP Token", kind: "header", key: "Authorization" },
    ],
  },
  {
    id: "baidu-netdisk", title: "百度网盘", category: "work", description: "通过本地桥接检索、管理和分享文件",
    docs: "https://github.com/baidu-netdisk/mcp",
    server: { command: "npx", args: ["-y", "mcp-remote@latest", "https://mcp-pan.baidu.com/sse", "--header", "Authorization: Bearer ${BAIDU_NETDISK_ACCESS_TOKEN}"] },
    fields: [
      { label: "百度网盘 Access Token", kind: "env", key: "BAIDU_NETDISK_ACCESS_TOKEN" },
    ],
  },
  {
    id: "amap-maps", title: "高德地图", category: "maps", description: "搜索地点、规划路线和查询天气",
    docs: "https://lbs.amap.com/api/mcp-server/gettingstarted",
    server: { url: "https://mcp.amap.com/mcp" },
    fields: [
      { label: "高德 Web 服务 Key", kind: "url-query", key: "key" },
    ],
  },
  {
    id: "tencent-map", title: "腾讯地图", category: "maps", description: "搜索地点、规划路线和地理编码",
    docs: "https://lbs.qq.com/service/MCPServer/MCPServerGuide/userGuide",
    server: { url: "https://mcp.map.qq.com/mcp" },
    fields: [
      { label: "腾讯位置服务 Key", kind: "url-query", key: "key" },
    ],
  },
  {
    id: "12306-mcp", title: "12306 购票查询", category: "maps", description: "查询列车时刻、票价和余票",
    docs: "https://github.com/Joooook/12306-mcp",
    server: { command: "npx", args: ["-y", "12306-mcp"] },
  },
  {
    id: "baizhi", title: "百智云 Agent 工具包", category: "search", description: "联网搜索、网页读取和提取，可能扣减积分",
    docs: "https://agent-toolkit.app.baizhi.cloud/access-guide",
    server: { url: "https://agent-toolkit.app.baizhi.cloud/mcp" },
    fields: [
      { label: "百智云 API Key（原值，不含 Bearer 前缀）", kind: "bearer", key: "Authorization" },
    ],
  },
  {
    id: "brave-search", title: "Brave Search", category: "search", description: "搜索网页、图片和新闻",
    docs: "https://github.com/brave/brave-search-mcp-server",
    server: { command: "npx", args: ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"] },
    fields: [
      { label: "Brave Search API Key", kind: "env", key: "BRAVE_API_KEY" },
    ],
  },
  {
    id: "firecrawl", title: "Firecrawl", category: "search", description: "搜索网页并提取 Markdown 或结构化内容",
    docs: "https://docs.firecrawl.dev/mcp-server",
    server: { url: "https://mcp.firecrawl.dev/mcp" },
    fields: [
      { label: "Firecrawl API Key（可选，提高限额）", kind: "bearer", key: "Authorization", optional: true },
    ],
  },
  {
    id: "exa", title: "Exa Search", category: "search", description: "搜索网页，查找技术资料和代码示例",
    docs: "https://docs.exa.ai/reference/exa-mcp",
    server: { url: "https://mcp.exa.ai/mcp" },
    fields: [
      { label: "Exa API Key（可选，提高额度）", kind: "header", key: "x-api-key", optional: true },
    ],
  },
  {
    id: "tavily-remote-mcp", title: "Tavily Search", category: "search", description: "检索网页、提取内容和深度研究",
    docs: "https://docs.tavily.com/documentation/mcp",
    server: { url: "https://mcp.tavily.com/mcp/" },
    fields: [
      { label: "Tavily API Key", kind: "url-query", key: "tavilyApiKey" },
    ],
  },
  {
    id: "healthvietnam", title: "HealthVietnam 临床健康", category: "search", description: "查询医学指南，仅供参考，请勿发送个人健康信息",
    docs: "https://github.com/healthvietnam/healthvietnam.com/tree/main/mcp",
    server: { url: "https://healthvietnam.com/mcp" },
  },
  {
    id: "figma", title: "Figma", category: "design", description: "读取设计稿和组件上下文",
    docs: "https://developers.figma.com/docs/figma-mcp-server/remote-server-installation",
    server: { url: "https://mcp.figma.com/mcp" }, oauth: true,
  },
  {
    id: "qcc-company", title: "企查查（工商信息）", category: "data", description: "查询工商登记、股东和主要人员",
    docs: "https://agent.qcc.com/guide",
    server: { url: "https://agent.qcc.com/mcp/company/stream" },
    fields: [
      { label: "企查查 API Key", kind: "bearer", key: "Authorization" },
    ],
  },
];

export function buildServer(preset: Preset, values: string[]) {
  const server: Server = { ...preset.server };
  preset.fields?.forEach(({ label, kind, key, optional }, i) => {
    const value = values[i]?.trim();
    if (!value) {
      if (!optional) throw new ResourceMessageError(() => tr("请填写 %{label}", { label: tr(label) }));
      return;
    }
    // Pi 会执行以 ! 开头的请求头或环境变量；凭证表单只接受值。
    if (value.startsWith("!") || /[\r\n\0]/.test(value)) throw new ResourceMessageError(() => tr("请填写单行凭证，不支持命令表达式"));
    switch (kind) {
      case "env": server.env = { ...server.env, [key]: value }; break;
      case "args": server.args = [...(server.args ?? []), key, value]; break;
      case "url-query": server.url += (server.url?.includes("?") ? "&" : "?") + key + "=" + encodeURIComponent(value); break;
      case "bearer":
      case "header": server.headers = { ...server.headers, [key]: kind === "bearer" ? "Bearer " + value : value }; break;
    }
  });
  return { ...server, description: preset.description };
}
