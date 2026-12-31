import { Image, View, type ImageAsset } from "nsh";
import { BookOpen, Flame, HeartPulse, MapPin, Navigation, TrainFront } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { BRIGHT_WHITE, CONTROL, RADIUS, SPACE, type Palette } from "./theme";
import alipay from "../assets/mcp/alipay.svg";
import baiduNetdisk from "../assets/mcp/baidu-netdisk.png";
import baizhi from "../assets/mcp/baizhi.png";
import braveSearch from "../assets/mcp/brave-search.svg";
import chromeDevtools from "../assets/mcp/chrome-devtools.svg";
import dingtalk from "../assets/mcp/dingtalk.svg";
import exa from "../assets/mcp/exa.svg";
import figma from "../assets/mcp/figma.svg";
import github from "../assets/mcp/github.svg";
import lark from "../assets/mcp/lark.svg";
import linear from "../assets/mcp/linear.svg";
import modelscope from "../assets/mcp/modelscope.svg";
import notion from "../assets/mcp/notion.svg";
import playwright from "../assets/mcp/playwright.svg";
import qcc from "../assets/mcp/qcc.png";
import sentry from "../assets/mcp/sentry.svg";
import supabase from "../assets/mcp/supabase.svg";
import tavily from "../assets/mcp/tavily.svg";
import tencentDocs from "../assets/mcp/tencent-docs.png";

// 复用 Electron mcpServiceBrandIcons 中的官方图形与 Simple Icons（CC0），不向服务站点请求图标。
const logos: Record<string, ImageAsset> = {
  "alipay-mcp": alipay,
  "baidu-netdisk": baiduNetdisk,
  baizhi,
  "brave-search": braveSearch,
  "chrome-devtools": chromeDevtools,
  "dingtalk-mcp": dingtalk,
  exa,
  figma,
  github,
  "lark-mcp": lark,
  linear,
  modelscope,
  notion,
  playwright,
  "qcc-company": qcc,
  sentry,
  supabase,
  "tavily-remote-mcp": tavily,
  "tencent-docs": tencentDocs,
};
const symbols: Record<string, typeof BookOpen> = {
  context7: BookOpen,
  "amap-maps": Navigation,
  "tencent-map": MapPin,
  "12306-mcp": TrainFront,
  firecrawl: Flame,
  healthvietnam: HeartPulse,
};

export function McpLogo(props: { id: string; p: Palette }) {
  const src = logos[props.id];
  return (
    <View style={{ width: CONTROL.md, height: CONTROL.md, flexShrink: 0, alignItems: "center", justifyContent: "center",
      backgroundColor: src ? BRIGHT_WHITE.paper : props.p.ash, borderWidth: 1, borderColor: props.p.hairline, borderRadius: RADIUS.control }}>
      {src ? <Image src={src} style={{ width: SPACE.panel, height: SPACE.panel, objectFit: "contain" }} />
        : <Icon icon={symbols[props.id] ?? BookOpen} size={SPACE.panel} style={{ color: props.p.charcoal }} />}
    </View>
  );
}
