import { computed, Image, View, type ImageAsset } from "nsh";
import { File, FileText } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { resolveFileIconKind, type FileIconKind } from "./fileIconMeta";
import type { Palette } from "./theme";

import archiveIcon from "../assets/file-icons/archive.svg";
import cIcon from "../assets/file-icons/c.svg";
import cppIcon from "../assets/file-icons/cpp.svg";
import csharpIcon from "../assets/file-icons/csharp.svg";
import cssIcon from "../assets/file-icons/css.svg";
import dartIcon from "../assets/file-icons/dart.svg";
import dockerIcon from "../assets/file-icons/docker.svg";
import envIcon from "../assets/file-icons/env.svg";
import gitIcon from "../assets/file-icons/git.svg";
import goIcon from "../assets/file-icons/go.svg";
import htmlIcon from "../assets/file-icons/html.svg";
import imageIcon from "../assets/file-icons/image.svg";
import javaIcon from "../assets/file-icons/java.svg";
import jsIcon from "../assets/file-icons/js.svg";
import jsonIcon from "../assets/file-icons/json.svg";
import jsxIcon from "../assets/file-icons/jsx.svg";
import kotlinIcon from "../assets/file-icons/kotlin.svg";
import lockIcon from "../assets/file-icons/lock.svg";
import markdownIcon from "../assets/file-icons/markdown.svg";
import pdfIcon from "../assets/file-icons/pdf.svg";
import phpIcon from "../assets/file-icons/php.svg";
import pythonIcon from "../assets/file-icons/python.svg";
import rubyIcon from "../assets/file-icons/ruby.svg";
import rustIcon from "../assets/file-icons/rust.svg";
import scssIcon from "../assets/file-icons/scss.svg";
import shellIcon from "../assets/file-icons/shell.svg";
import sqlIcon from "../assets/file-icons/sql.svg";
import svelteIcon from "../assets/file-icons/svelte.svg";
import svgIcon from "../assets/file-icons/svg.svg";
import swiftIcon from "../assets/file-icons/swift.svg";
import tableIcon from "../assets/file-icons/table.svg";
import tomlIcon from "../assets/file-icons/toml.svg";
import tsIcon from "../assets/file-icons/ts.svg";
import tsxIcon from "../assets/file-icons/tsx.svg";
import vueIcon from "../assets/file-icons/vue.svg";
import xmlIcon from "../assets/file-icons/xml.svg";
import yamlIcon from "../assets/file-icons/yaml.svg";

export { resolveFileIconKind, type FileIconKind } from "./fileIconMeta";

const FILE_ICON_ASSETS: Partial<Record<FileIconKind, ImageAsset>> = {
  js: jsIcon,
  ts: tsIcon,
  jsx: jsxIcon,
  tsx: tsxIcon,
  json: jsonIcon,
  java: javaIcon,
  kotlin: kotlinIcon,
  python: pythonIcon,
  rust: rustIcon,
  go: goIcon,
  c: cIcon,
  cpp: cppIcon,
  csharp: csharpIcon,
  vue: vueIcon,
  svelte: svelteIcon,
  html: htmlIcon,
  css: cssIcon,
  scss: scssIcon,
  markdown: markdownIcon,
  yaml: yamlIcon,
  toml: tomlIcon,
  xml: xmlIcon,
  sql: sqlIcon,
  shell: shellIcon,
  php: phpIcon,
  ruby: rubyIcon,
  swift: swiftIcon,
  dart: dartIcon,
  docker: dockerIcon,
  git: gitIcon,
  env: envIcon,
  lock: lockIcon,
  image: imageIcon,
  svg: svgIcon,
  pdf: pdfIcon,
  table: tableIcon,
  archive: archiveIcon,
};

/** 统一文件格式图标：常见编程语言/配置/资源渲染专属 SVG logo，其余回退主题单色文件图标。 */
export function FileIcon(props: {
  path: string;
  p: Palette;
  size?: number;
  fallbackColor?: string;
  testID?: string;
  style?: Record<string, unknown>;
}) {
  const size = props.size ?? 14;
  const kind = computed(() => resolveFileIconKind(props.path));
  const asset = computed(() => FILE_ICON_ASSETS[kind()]);
  const fallbackSize = Math.max(11, Math.round(size * 0.92));

  return (
    <View
      testID={props.testID}
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        ...(props.style ?? {}),
      }}
    >
      <If
        when={!!asset()}
        else={
          <Icon
            icon={kind() === "text" ? FileText : File}
            size={fallbackSize}
            style={{ color: props.fallbackColor ?? props.p.graphite, flexShrink: 0 }}
          />
        }
      >
        {() => <Image src={asset()!} style={{ width: size, height: size, objectFit: "contain" }} />}
      </If>
    </View>
  );
}

/** 带中性边框底板的头部文件图标（用于文件预览与 Diff 顶栏，避免彩色 logo 与强调色底冲突）。 */
export function FileIconTile(props: {
  path: string;
  p: Palette;
  size?: number;
  iconSize?: number;
  radius?: number;
  style?: Record<string, unknown>;
}) {
  const p = props.p;
  const size = props.size ?? 27;
  const iconSize = props.iconSize ?? Math.round(size * 0.58);

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: props.radius ?? 8,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: p.paper,
        borderWidth: 1,
        borderColor: p.hairline,
        flexShrink: 0,
        ...(props.style ?? {}),
      }}
    >
      <FileIcon path={props.path} p={p} size={iconSize} fallbackColor={p.graphite} />
    </View>
  );
}
