import { tr } from "./i18n";

// A manual route includes a user-defined profile name. Only localize known automatic sources.
export function networkRoute(route: string): string {
  const source = /^(环境变量 [A-Za-z_]+|Windows 手动代理)( · \S+)$/.exec(route);
  if (source) return networkDiagnostic(source[1]) + source[2];
  return route.includes("://") ? route : tr(route);
}

/** Translate the native diagnostic formats, not arbitrary URLs or provider responses. */
export function networkDiagnostic(text: string): string {
  const env = /^环境变量 ([A-Za-z_]+)$/.exec(text);
  if (env) return tr("环境变量 %{name}", { name: env[1] });
  if (text.startsWith("请求路径：")) return tr("请求路径：%{route}", { route: networkRoute(text.slice(5)) });
  const status = /^服务可达（HTTP (\d+)）(，未跟随重定向)?$/.exec(text);
  if (status) return status[2]
    ? tr("服务可达（HTTP %{code}），未跟随重定向", { code: status[1] })
    : tr("服务可达（HTTP %{code}）", { code: status[1] });
  const total = /^HTTP (\d+)，总耗时 ([\d.]+) ms$/.exec(text);
  if (total) return tr("HTTP %{code}，总耗时 %{time} ms", { code: total[1], time: total[2] });
  const step = /^([^：]+)：([\d.]+ ms|HTTP \d+)$/.exec(text);
  if (step) return tr("%{step}：%{value}", { step: tr(step[1]), value: step[2] });
  return tr(text);
}

export interface NetworkProfile {
  id: string;
  name: string;
  url: string;
  usernameEnv: string;
  passwordEnv: string;
  wslHost: string;
}

export interface NetworkConfig {
  mode: "auto" | "direct" | "manual";
  active: string;
  profiles: NetworkProfile[];
  bypass: string;
  local: boolean;
  rules: Record<string, string>;
}

export interface NetworkState { config: NetworkConfig; source: string; stale: number }
export interface NetworkReport { ok: boolean; route: string; message: string; ms: number; steps: string[] }
export interface NetworkReply { status: number; text: string }
export interface NetworkApi {
  get(): Promise<NetworkState>;
  save(config: NetworkConfig): Promise<NetworkState>;
  test(config: NetworkConfig, url: string, scope: string, direct: boolean): Promise<NetworkReport>;
  models(url: string, headers: Record<string, string>, provider?: string): Promise<NetworkReply>;
}
