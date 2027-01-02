import { Core } from "pideck-core";
import type { ModelConfigProvider } from "./api";

export type RoutingProtocol = "openai-completions" | "openai-responses" | "anthropic-messages";
export type RoutingStrategy = "priority" | "roundRobin";
export interface GatewayKey { id: string; name: string; key?: string }
export interface GatewayMember { providerId: string; enabled: boolean }
export interface GatewayRoute { id?: string; name: string; protocol: RoutingProtocol; modelId: string; strategy: RoutingStrategy; members: GatewayMember[] }
export interface GatewayStatus { enabled: boolean; running: boolean; address: string | null; keys: GatewayKey[] }
export interface GatewaySnapshot extends GatewayStatus { routes: GatewayRoute[] }
export interface RoutingGatewayApi {
  status(): Promise<GatewayStatus>;
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  keyCreate(input: { name: string }): Promise<GatewayKey>;
  keyRevoke(input: { id: string }): Promise<void>;
  routeList(): Promise<{ routes: GatewayRoute[] }>;
  routeCreate(route: Omit<GatewayRoute, "id">): Promise<GatewayRoute>;
  routeUpdate(route: GatewayRoute): Promise<GatewayRoute>;
  routeDelete(input: { id: string }): Promise<void>;
}

export const routingGatewayApi: RoutingGatewayApi = {
  status: () => request("routingGateway.status"),
  start: () => request("routingGateway.start"),
  stop: () => request("routingGateway.stop"),
  keyCreate: input => request("routingGateway.keyCreate", input),
  keyRevoke: input => request("routingGateway.keyRevoke", input),
  routeList: () => request("routingGateway.routeList"),
  routeCreate: route => request("routingGateway.routeCreate", route),
  routeUpdate: route => request("routingGateway.routeUpdate", route),
  routeDelete: input => request("routingGateway.routeDelete", input),
};

async function request<T>(route: string, body: object = {}): Promise<T> {
  const raw = await Core.request(route, JSON.stringify(body));
  return JSON.parse(raw) as T;
}

export function eligibleRoutingModels(providers: ModelConfigProvider[]) {
  const byId = new Map(providers.map(provider => [provider.id, provider]));
  const effective = (provider: ModelConfigProvider, field: "api" | "baseUrl") => {
    const inherited = field === "api" ? provider.group?.inheritApi : provider.group?.inheritBaseUrl;
    return inherited && provider.group?.parentId ? byId.get(provider.group.parentId)?.[field] ?? "" : provider[field];
  };
  const result: { providerId: string; providerName: string; modelId: string; modelName: string; protocol: RoutingProtocol }[] = [];
  const families = new Set(providers.map(p => p.group?.parentId).filter(Boolean));
  for (const provider of providers) {
    const groupMember = !!provider.group || families.has(provider.id);
    if (!effective(provider, "baseUrl")?.trim() || !provider.apiKey?.trim() || provider.apiKeySource === "oauth" || /oauth|tokendance/i.test(provider.authType) || provider.group?.disabled) continue;
    if (provider.apiKeyMode === "env" || !groupMember || provider.id.toLowerCase() === "tokendance" || provider.apiKey.startsWith("!")) continue;
    for (const model of provider.models ?? []) {
      const protocol = model.api || effective(provider, "api");
      if (!["openai-completions", "openai-responses", "anthropic-messages"].includes(protocol)) continue;
      result.push({ providerId: provider.id, providerName: provider.group?.name || provider.id, modelId: model.id, modelName: model.name || model.id, protocol: protocol as RoutingProtocol });
    }
  }
  return result;
}

export function routeBaseUrl(address: string, routeId: string, protocol: RoutingProtocol) {
  return `http://${address}/${routeId}${protocol === "anthropic-messages" ? "" : "/v1"}`;
}
