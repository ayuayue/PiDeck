/** Convert ACP primitive form schemas to existing batch questions and validate their answers. */
import { createRequire } from "node:module";
import type { ElicitationPropertySchema } from "@agentclientprotocol/sdk";
import { z } from "zod";
import type { AgentUiBatchQuestion, AgentUiResponse } from "../../shared/types/agent";
import type { AcpElicitationContentValue, AcpElicitationResult } from "./acpProtocol";
import { AcpRpcError } from "./AcpConnection";

type AcpSdk = typeof import("@agentclientprotocol/sdk");
let acpSdk: AcpSdk | undefined;

/**
 * ACP SDK 仅在实际收到 form elicitation 时才需要：入口顶层静态 import 会让所有用户
 * 冷启动都付一份 5.7MB 包的 require 成本（本机实测 ~76ms）。这里沿用原生模块的
 * createRequire 惰性加载，保持 request 同步语义不变。
 */
function loadAcpSdk(): AcpSdk {
	acpSdk ??= createRequire(__filename)("@agentclientprotocol/sdk") as AcpSdk;
	return acpSdk;
}

type FormField = { key: string; question: AgentUiBatchQuestion; parse(value: unknown): AcpElicitationContentValue | undefined };
export type AcpElicitationForm = { title: string; fields: FormField[]; required: Set<string> };

export function isElicitationRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function invalidForm(): AcpRpcError {
	return new AcpRpcError("Unsupported or invalid ACP elicitation form", -32602);
}

function compileField(key: string, property: ElicitationPropertySchema, index: number): FormField {
	const { ElicitationPropertySchema, MultiSelectItems } = loadAcpSdk();
	const question: AgentUiBatchQuestion = { id: `field-${index}`, type: "input", question: key };
	let schema: z.ZodType<AcpElicitationContentValue>;
	let numeric = false;
	if (ElicitationPropertySchema.isString(property)) {
		let string = z.string();
		if (property.pattern != null) string = string.regex(new RegExp(property.pattern));
		if (property.format === "email") string = string.email();
		if (property.format === "uri") string = string.url();
		if (property.format === "date") string = string.date();
		if (property.format === "date-time") string = string.datetime({ offset: true });
		const options = property.oneOf?.map((option) => ({ label: option.title, value: option.const, ...(option.description ? { description: option.description } : {}) })) ?? property.enum?.map((value) => ({ label: value, value }));
		if (options) {
			if (!options.length || new Set(options.map((option) => option.value)).size !== options.length) throw invalidForm();
			question.type = "select";
			question.options = options;
			question.allowOther = false;
		}
		schema = string.refine((value) => (property.minLength == null || [...value].length >= property.minLength) && (property.maxLength == null || [...value].length <= property.maxLength) && (!options || options.some((option) => option.value === value)) && (property.enum == null || property.enum.includes(value)));
		if (property.default != null) question.prefill = property.default;
	} else if (ElicitationPropertySchema.isNumber(property) || ElicitationPropertySchema.isInteger(property)) {
		let number = z.number().finite();
		if (property.type === "integer") number = number.int();
		if (property.minimum != null) number = number.min(property.minimum);
		if (property.maximum != null) number = number.max(property.maximum);
		schema = number;
		numeric = true;
		if (property.default != null) question.prefill = String(property.default);
	} else if (ElicitationPropertySchema.isBoolean(property)) {
		question.type = "confirm";
		schema = z.boolean();
	} else if (ElicitationPropertySchema.isArray(property)) {
		const items = property.items;
		const options = MultiSelectItems.isTitled(items) ? items.anyOf.map((option) => ({ label: option.title, value: option.const, ...(option.description ? { description: option.description } : {}) })) : MultiSelectItems.isString(items) ? items.enum.map((value) => ({ label: value, value })) : undefined;
		if (!options?.length || new Set(options.map((option) => option.value)).size !== options.length) throw invalidForm();
		question.type = "multi_select";
		question.options = options;
		question.allowOther = false;
		let array = z.array(z.string());
		if (property.minItems != null) array = array.min(property.minItems);
		if (property.maxItems != null) array = array.max(property.maxItems);
		schema = array.refine((value) => new Set(value).size === value.length && value.every((entry) => options.some((option) => option.value === entry)));
	} else throw invalidForm();
	if (typeof property.title === "string" && property.title) question.question = property.title;
	if (typeof property.description === "string" && property.description) question.question += `\n${property.description}`;
	return {
		key,
		question,
		parse(value) {
			// Text fields are the existing UI for numbers; only JSON decimal syntax may become a number.
			const input = numeric && typeof value === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value.trim()) ? Number(value) : value;
			const result = schema.safeParse(input);
			return result.success ? result.data : undefined;
		},
	};
}

export function compileAcpElicitationForm(params: Record<string, unknown>): AcpElicitationForm {
	if (typeof params.sessionId !== "string" || typeof params.mode !== "string" || typeof params.message !== "string") throw invalidForm();
	// SDK missing/unloadable must surface before the invalid-form try/catch so requiring failures stay internal errors.
	const sdk = loadAcpSdk();
	// The SDK guards validate known payloads, including custom-schema fallbacks, without casting raw wire data.
	const candidate = { ...params, sessionId: params.sessionId, mode: params.mode, message: params.message };
	if (!sdk.CreateElicitationRequest.isForm(candidate)) throw invalidForm();
	const properties = candidate.requestedSchema.properties ?? {};
	const required = new Set(candidate.requestedSchema.required ?? []);
	if ([...required].some((key) => !Object.hasOwn(properties, key))) throw invalidForm();
	try {
		return { title: candidate.message, fields: Object.entries(properties).map(([key, property], index) => compileField(key, property, index)), required };
	} catch {
		throw invalidForm();
	}
}

/** A card close cancels; skipping a required field declines. Never return unvalidated partial content. */
export function elicitationFormResponse(form: AcpElicitationForm, response: AgentUiResponse): AcpElicitationResult {
	if (response.cancelled) return { action: "cancel" };
	if (!form.fields.length) return response.confirmed === true ? { action: "accept", content: {} } : { action: "decline" };
	let parsed: unknown;
	try {
		parsed = JSON.parse(typeof response.value === "string" ? response.value : "");
	} catch {
		return { action: "cancel" };
	}
	if (!isElicitationRecord(parsed) || parsed.cancelled === true || !Array.isArray(parsed.answers)) return { action: "cancel" };
	const answers = new Map<string, Record<string, unknown>>();
	for (const answer of parsed.answers) {
		if (!isElicitationRecord(answer) || typeof answer.id !== "string" || answers.has(answer.id) || !form.fields.some((field) => field.question.id === answer.id)) return { action: "cancel" };
		answers.set(answer.id, answer);
	}
	const content: Array<[string, AcpElicitationContentValue]> = [];
	for (const field of form.fields) {
		const answer = answers.get(field.question.id);
		if (!answer || answer.skipped === true || answer.value == null) {
			if (form.required.has(field.key)) return { action: "decline" };
			continue;
		}
		const value = field.parse(answer.value);
		if (value === undefined) return { action: "cancel" };
		content.push([field.key, value]);
	}
	return { action: "accept", content: Object.fromEntries(content) };
}
