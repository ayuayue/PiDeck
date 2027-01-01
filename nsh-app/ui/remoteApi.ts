import { Core } from "pideck-core";
import type { PublicReleaseSource, UpdateSourcePrefs } from "./updateSources";

export type RemoteMode = "tailscale" | "lan";

export const REMOTE_GRANTS = ["upload", "edit", "gitWrite", "gitSync", "terminal"] as const;
export type RemoteGrants = Record<typeof REMOTE_GRANTS[number], boolean>;

/** 旧设备可能缺少部分授权，保存时必须明确提交每一项。 */
export interface RemoteDevice extends Partial<RemoteGrants> {
  id: string;
  name: string;
  mode: RemoteMode;
  online: boolean;
  lastSeen: number;
  readOnly: boolean;
  note?: string;
  expiresAt?: number;
}

export interface RemoteStatus {
  running: boolean;
  mode: RemoteMode;
  addresses: string[];
  url?: string;
  issue?: string;
  diagnostic?: string;
  code?: string;
  expiresAt?: number;
  qr?: string;
  pending?: { id: string; name: string; number: string; expiresAt: number };
  devices: RemoteDevice[];
}

export type RemoteAction =
  | { op: "status" | "stop" | "refresh" }
  | { op: "diagnose"; mode: RemoteMode; address?: string }
  | ({ op: "update"; id: string; note: string; readOnly: boolean } & RemoteGrants)
  | { op: "start"; mode: "tailscale" }
  | { op: "start"; mode: "lan"; address: string }
  | { op: "decide"; id: string; allow: boolean; readOnly: boolean }
  | { op: "revoke"; id: string };

export interface AndroidReleaseLink { url: string; qr: string }

/** 独立使用 Core 的请求协议；预览只替换传输层，不访问本机服务。 */
export function createRemoteApi(request: typeof Core.request) {
  const parse = async <T>(route: string, body: Record<string, unknown> = {}): Promise<T> =>
    JSON.parse(await request(route, JSON.stringify(body)));
  return Object.assign(
    ({ op, ...body }: RemoteAction) => parse<RemoteStatus>(`remote.${op}`, body),
    {
      updaterStatus: () => parse<UpdateSourcePrefs>("updater.status"),
      androidDownload: (source: PublicReleaseSource) => parse<AndroidReleaseLink>("network.androidDownload", { source }),
    },
  );
}

export const remoteApi = createRemoteApi((route, body) => Core.request(route, body));

/** 地址栏和剪贴板均不携带二维码中的配对参数。 */
export function remoteAddress(url?: string): string {
  return url?.split(/[?#]/, 1)[0] ?? "";
}

export function privateIPv4(ip: string): boolean {
  const octets = ip.split(".");
  if (octets.length !== 4 || !octets.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return false;
  const [a, b] = octets.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
