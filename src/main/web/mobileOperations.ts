import type { IncomingMessage, ServerResponse } from "node:http";
import { AGENT_PROFILE_THINKING_LEVELS, type CreateAgentProfileInput } from "../../shared/types/agentProfile";
import { toWebAgentProjection } from "./WebApiRouteContext";
import { readJson, sendError, sendJson } from "./WebHttpResponders";
import type { WebServiceDependencies } from "./webServiceContract";

export async function handleMobileOperation(deps: WebServiceDependencies, url: URL, request: IncomingMessage, response: ServerResponse, changed: () => void) {
	const archives = deps.mobileArchives;
	if (request.method === "GET" && url.pathname === "/api/sessions/archived" && archives) {
		sendJson(response, { sessions: await archives.list() });
		return true;
	}
	if (request.method !== "POST") return false;
	const session = url.pathname.match(/^\/api\/sessions\/([^/]+)\/(archive|restore)$/);
	const agent = url.pathname.match(/^\/api\/agents(?:\/([^/]+)\/(update|delete))?$/);
	if (!agent && !session) return false;
	const body = await readJson<CreateAgentProfileInput>(request, 256 * 1024);
	try {
		if ((request.destroyed && !request.complete) || response.destroyed) return true;
		if (session && archives) {
			const result = await archives.change(session[2] === "archive" ? "archive" : "restore", decodeURIComponent(session[1]));
			if (!result) throw new Error();
			sendJson(response, result);
		} else if (agent) {
			const store = deps.getAgentStore?.();
			if (!store || !body || typeof body !== "object" || Array.isArray(body) || (body.backend != null && body.backend !== "pi" && body.backend !== "dsh") || (body.thinkingLevel != null && !(AGENT_PROFILE_THINKING_LEVELS as readonly string[]).includes(body.thinkingLevel))) throw new Error();
			const id = agent[1] && decodeURIComponent(agent[1]);
			if (agent[2] === "delete") {
				if (!(await store.delete(id))) throw new Error();
				sendJson(response, { deleted: true });
			} else {
				const profile = id ? await store.update(id, body) : await store.create(body);
				sendJson(response, { agent: toWebAgentProjection(profile) });
			}
		} else return false;
		changed();
	} catch {
		sendError(response, 409, "webError.internal", "Mobile operation rejected");
	}
	return true;
}
