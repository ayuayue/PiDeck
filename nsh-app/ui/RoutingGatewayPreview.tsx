import { mount, signal, View } from "nsh";
import { createWorkbench } from "./workbench";
import { coreApi } from "./api";
import { RoutingGatewayPanel } from "./RoutingGatewayPanel";
import { paletteFor } from "./theme";
import type { RoutingGatewayApi, GatewayRoute } from "./routingGatewayApi";
import type { ModelConfigProvider } from "./api";

const providers: ModelConfigProvider[] = [
  { id: "fixture-root", source: "both", baseUrl: "https://fixture.invalid/v1", api: "openai-completions", apiKey: "fixture-key", apiKeySource: "models", apiKeyMode: "key", authType: "", headers: {}, models: [{ id: "fixture-model", name: "Fixture model", type: "chat", api: "openai-completions", input: ["text"] }], discoveredModels: [] },
  { id: "fixture-a", source: "both", baseUrl: "", api: "", apiKey: "fixture-a-key", apiKeySource: "models", apiKeyMode: "key", authType: "", group: { parentId: "fixture-root", name: "Fixture A", inheritBaseUrl: true, inheritApi: true }, headers: {}, models: [{ id: "fixture-model", name: "Fixture model", type: "chat", api: "", input: ["text"] }], discoveredModels: [] },
  { id: "fixture-b", source: "both", baseUrl: "", api: "", apiKey: "fixture-b-key", apiKeySource: "models", apiKeyMode: "key", authType: "", group: { parentId: "fixture-root", name: "Fixture B", inheritBaseUrl: true, inheritApi: true }, headers: {}, models: [{ id: "fixture-model", name: "Fixture model", type: "chat", api: "", input: ["text"] }], discoveredModels: [] },
];
const routes = signal<GatewayRoute[]>([{ id: "fixture-route", name: "示例路由", protocol: "openai-completions", modelId: "fixture-model", strategy: "priority", members: [{ providerId: "fixture-a", enabled: true }, { providerId: "fixture-b", enabled: false }] }]);
const keys = signal([{ id: "fixture-key-id", name: "预览密钥" }]);
const running = signal(true);
const api: RoutingGatewayApi = {
  status: async () => ({ enabled: true, running: running(), address: "127.0.0.1:43210", keys: keys() }),
  start: async () => { running.set(true); }, stop: async () => { running.set(false); },
  keyCreate: async ({ name }) => { const key = { id: `key-${keys().length}`, name, key: "fixture-one-time-key" }; keys.set([...keys(), { id: key.id, name }]); return key; },
  keyRevoke: async ({ id }) => keys.set(keys().filter(key => key.id !== id)),
  routeList: async () => ({ routes: routes() }),
  routeCreate: async route => { const created = { ...route, id: `route-${routes().length}` }; routes.set([...routes(), created]); return created; },
  routeUpdate: async route => { routes.set(routes().map(item => item.id === route.id ? route : item)); return route; },
  routeDelete: async ({ id }) => routes.set(routes().filter(route => route.id !== id)),
};
const wb = createWorkbench(coreApi);
export function RoutingGatewayPreview() {
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: paletteFor("light").canvas }}><RoutingGatewayPanel p={paletteFor("light")} wb={wb} providers={providers} api={api} onBack={() => {}} /></View>;
}

mount(RoutingGatewayPreview);
