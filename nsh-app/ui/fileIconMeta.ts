export type FileIconKind =
  | "js"
  | "ts"
  | "jsx"
  | "tsx"
  | "json"
  | "java"
  | "kotlin"
  | "python"
  | "rust"
  | "go"
  | "c"
  | "cpp"
  | "csharp"
  | "vue"
  | "svelte"
  | "html"
  | "css"
  | "scss"
  | "markdown"
  | "yaml"
  | "toml"
  | "xml"
  | "sql"
  | "shell"
  | "php"
  | "ruby"
  | "swift"
  | "dart"
  | "docker"
  | "git"
  | "env"
  | "lock"
  | "image"
  | "svg"
  | "pdf"
  | "table"
  | "archive"
  | "text"
  | "default";

const EXACT_NAME_MAP: Record<string, FileIconKind> = {
  dockerfile: "docker",
  ".dockerignore": "docker",
  "docker-compose.yml": "docker",
  "docker-compose.yaml": "docker",
  "compose.yml": "docker",
  "compose.yaml": "docker",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  ".gitconfig": "git",
  ".env": "env",
  ".npmrc": "env",
  ".nvmrc": "env",
  ".editorconfig": "env",
  "package-lock.json": "lock",
  "pnpm-lock.yaml": "lock",
  "yarn.lock": "lock",
  "cargo.lock": "lock",
  "poetry.lock": "lock",
  "composer.lock": "lock",
  "gemfile.lock": "lock",
  "bun.lock": "lock",
  "bun.lockb": "lock",
  "go.mod": "go",
  "go.sum": "go",
  "go.work": "go",
  makefile: "shell",
  justfile: "shell",
  gemfile: "ruby",
  rakefile: "ruby",
  license: "text",
  "license.txt": "text",
  readme: "markdown",
  changelog: "markdown",
  "cmakelists.txt": "cpp",
};

const EXT_MAP: Record<string, FileIconKind> = {
  js: "js",
  mjs: "js",
  cjs: "js",
  ts: "ts",
  mts: "ts",
  cts: "ts",
  jsx: "jsx",
  tsx: "tsx",
  json: "json",
  jsonl: "json",
  jsonc: "json",
  json5: "json",
  ndjson: "json",
  java: "java",
  jar: "java",
  class: "java",
  jsp: "java",
  gradle: "java",
  kt: "kotlin",
  kts: "kotlin",
  py: "python",
  pyw: "python",
  pyi: "python",
  ipynb: "python",
  rs: "rust",
  go: "go",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  cs: "csharp",
  csx: "csharp",
  csproj: "csharp",
  sln: "csharp",
  vue: "vue",
  svelte: "svelte",
  html: "html",
  htm: "html",
  ejs: "html",
  hbs: "html",
  css: "css",
  scss: "scss",
  sass: "scss",
  less: "scss",
  styl: "scss",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  ini: "toml",
  cfg: "toml",
  conf: "toml",
  properties: "toml",
  xml: "xml",
  xsl: "xml",
  xslt: "xml",
  plist: "xml",
  xhtml: "xml",
  pom: "xml",
  sql: "sql",
  sqlite: "sql",
  sqlite3: "sql",
  db: "sql",
  prisma: "sql",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ps1: "shell",
  psm1: "shell",
  bat: "shell",
  cmd: "shell",
  php: "php",
  phtml: "php",
  rb: "ruby",
  erb: "ruby",
  gemspec: "ruby",
  swift: "swift",
  dart: "dart",
  dockerfile: "docker",
  env: "env",
  lock: "lock",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  ico: "image",
  bmp: "image",
  avif: "image",
  heic: "image",
  svg: "svg",
  pdf: "pdf",
  csv: "table",
  tsv: "table",
  xls: "table",
  xlsx: "table",
  ods: "table",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  bz2: "archive",
  xz: "archive",
  "7z": "archive",
  rar: "archive",
  txt: "text",
  log: "text",
  rtf: "text",
};

function fileBasename(pathOrName: string): string {
  const cleaned = pathOrName.trim().replace(/[\\/]+$/, "");
  const slash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
}

/**
 * 按文件名与后缀解析统一文件图标类型。
 * 优先级：精确文件名 > 特殊前缀/复合后缀 > 常规后缀 > 兜底默认图标。
 */
export function resolveFileIconKind(pathOrName: string): FileIconKind {
  const base = fileBasename(pathOrName).toLowerCase();
  if (!base) return "default";

  const exact = EXACT_NAME_MAP[base];
  if (exact) return exact;

  if (base.startsWith("dockerfile.") || base.endsWith(".dockerfile")) return "docker";
  if (/^(docker-)?compose\..+\.ya?ml$/.test(base)) return "docker";
  if (base.startsWith(".env.")) return "env";
  if (base.endsWith(".d.ts") || base.endsWith(".d.mts") || base.endsWith(".d.cts")) return "ts";
  if (base.endsWith(".gradle.kts")) return "kotlin";

  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "default";
  const ext = base.slice(dot + 1);
  return EXT_MAP[ext] ?? "default";
}
