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
