import { DEFAULT_WHISPER_MODEL_ID, getWhisperModelDef, type WhisperModelId } from "./types/whisperRuntime";

export type VoiceTranscriptionEngine = "cloud" | "local";

/**
 * 云端转写的两家协议：
 * - openai：OpenAI 兼容 `/audio/transcriptions`（multipart + Bearer），也覆盖一切兼容实现；
 * - volcengine：火山引擎「豆包语音 · 大模型录音文件识别极速版」单次 HTTP 请求（JSON +
 *   base64 音频 + X-Api-* 鉴权头），无需自己搭音频托管。凭据按控制台版本分两种形态：
 *   旧版是 App ID + Access Token 成对，新版只有一个 API Key（详见 VolcengineSpeechClient）。
 */
export type VoiceTranscriptionCloudProvider = "openai" | "volcengine";

/**
 * 火山豆包语音在桌面端有三条已实现的协议，靠**资源 ID** 选择（资源 ID 同时决定服务端按哪套报文解析，
 * 流式两条还各自绑定一个不能混用的 WebSocket 端点）：
 * - `volc.seedasr.sauc.duration`：「豆包流式语音识别模型 2.0 · 小时版」当前开通资源，端点 `/sauc/bigmodel_async`；
 * - `volc.bigasr.sauc.duration`：同一模型的旧资源 ID，端点 `/sauc/bigmodel`。2026-12 之后新开通的应用
 *   不再授予它；已开通的不能改走新端点（新 ID 配旧端点回 400，旧 ID 配新端点回 403）；
 * - `volc.bigasr.auc_turbo`：「大模型录音文件识别极速版」，一次 HTTP 请求带整段 base64 音频。
 *   新开通应用通常不再授予，已开通的仍可继续用，因此不从清单里删。
 *
 * 三者是**各自独立计费、各自单独开通**的资源：同一对 App ID / Access Token，
 * 一边开通另一边没开通是常态（实测未开通方回 45000030 `requested resource not granted`）。
 * 标准版 `auc/bigmodel/submit` 只接受公网音频 URL，本地录音不适用，故不开放。
 */
export const VOLC_STREAM_RESOURCE_ID = "volc.seedasr.sauc.duration";
export const VOLC_STREAM_RESOURCE_ID_LEGACY = "volc.bigasr.sauc.duration";
export const VOLC_FLASH_RESOURCE_ID = "volc.bigasr.auc_turbo";

/**
 * 客户端已实现的资源清单，顺序即设置页下拉顺序：**当前流式 2.0 排在首位作为首选默认**。
 * 已保存的旧流式 ID 仍在清单内，读盘时保持不变——把它洗成新 ID 会让已开通旧资源的用户连不上。
 * 清单外的值（手改文件、更旧的残留）才回落到首位。
 */
export const VOLC_SUPPORTED_RESOURCE_IDS = [VOLC_STREAM_RESOURCE_ID, VOLC_STREAM_RESOURCE_ID_LEGACY, VOLC_FLASH_RESOURCE_ID] as const;

/** 资源 ID → 该走哪条通路。只认清单内的两个流式 ID，其余按极速版（与历史行为一致）。 */
export function resolveVolcProtocol(resourceId: string): "stream" | "flash" {
	return resourceId === VOLC_STREAM_RESOURCE_ID || resourceId === VOLC_STREAM_RESOURCE_ID_LEGACY ? "stream" : "flash";
}

/**
 * 流式端点由资源 ID 决定，不开放自定义，也不能交叉：
 * 新资源走 `bigmodel_async`，旧资源走 `bigmodel`。
 */
export const VOLC_STREAM_ENDPOINT = "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async";
export const VOLC_STREAM_ENDPOINT_LEGACY = "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel";

export function resolveVolcStreamEndpoint(resourceId: string): typeof VOLC_STREAM_ENDPOINT | typeof VOLC_STREAM_ENDPOINT_LEGACY {
	return resourceId === VOLC_STREAM_RESOURCE_ID_LEGACY ? VOLC_STREAM_ENDPOINT_LEGACY : VOLC_STREAM_ENDPOINT;
}
/** 流式上行音频规格：官方只吃 16bit 小端 PCM，采样率与本地引擎、极速版转码保持一致口径。 */
export const VOICE_STREAM_SAMPLE_RATE = 16000;
/** 单个 WS 音频帧时长：200ms = 3200 样本 = 6400 字节，兼顾请求数与首字延迟。 */
export const VOICE_STREAM_FRAME_MS = 200;
export const VOICE_STREAM_FRAME_BYTES = ((VOICE_STREAM_SAMPLE_RATE * VOICE_STREAM_FRAME_MS) / 1000) * 2;
/**
 * 一次流式会话的帧数上限（约 30 分钟）：麦克风忘关时的止损上界，
 * 超限即收尾并把「会话过长」作为结果返回，而不是无限占用一条 WS。
 */
export const VOICE_STREAM_MAX_FRAMES = 9000;

export const DEFAULT_VOICE_TRANSCRIPTION_CONFIG = {
	enabled: false,
	engine: "cloud",
	cloudProvider: "openai",
	baseUrl: "https://api.openai.com/v1",
	model: "whisper-1",
	language: "",
	inputDeviceId: "",
	localModelId: DEFAULT_WHISPER_MODEL_ID,
	cliPath: "",
	cloudResourceId: VOLC_STREAM_RESOURCE_ID,
} as const;

export const VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const VOICE_TRANSCRIPTION_TIMEOUT_MS = 60_000;
/** 本地 CPU 转写长录音（10 分钟 WAV）远慢于网络请求，给独立超时。 */
export const VOICE_TRANSCRIPTION_LOCAL_TIMEOUT_MS = 300_000;

const MAX_BASE_URL_LENGTH = 2048;
const MAX_MODEL_LENGTH = 200;
const MAX_LANGUAGE_LENGTH = 35;
const MAX_API_KEY_LENGTH = 4096;
const MAX_DEVICE_ID_LENGTH = 512;
const MAX_CLI_PATH_LENGTH = 1024;
const MAX_RESOURCE_ID_LENGTH = 100;

export type SanitizedVoiceTranscriptionConfig = {
	enabled: boolean;
	engine: VoiceTranscriptionEngine;
	cloudProvider: VoiceTranscriptionCloudProvider;
	baseUrl: string;
	model: string;
	language: string;
	inputDeviceId: string;
	localModelId: WhisperModelId;
	cliPath: string;
	/** 火山豆包语音的资源 ID（仅 cloudProvider=volcengine 时使用）。 */
	cloudResourceId: string;
};

/**
 * Validate the renderer-owned, non-secret part of the transcription config.
 * 按引擎分支校验：cloud 保持旧契约（baseUrl+model 必须有效）；local 只要求
 * 目录内的模型 id 与合法的自定义路径，不强制 baseUrl/model。
 *
 * cloud=volcengine 是例外：它没有 baseUrl/model 概念（端点与模型名由官方固定），
 * 资源 ID 只接受客户端已实现的清单（当前流式 / 旧流式 / 极速版），其余（手改配置文件、更旧的残留）
 * 一律回落清单首位即当前流式——让它归零到可用默认，比整次保存被判 invalidConfig 更好排查。
 * 已保存的旧流式 ID 在清单内，不会被这条回落洗掉。
 * 凭据是否齐全在运行时按 notConfigured 处理。
 */
export function sanitizeVoiceTranscriptionConfig(input: unknown): SanitizedVoiceTranscriptionConfig | null {
	if (!isRecord(input)) return null;
	const engine = normalizeEngine(Reflect.get(input, "engine"));
	const cloudProvider = normalizeCloudProvider(Reflect.get(input, "cloudProvider"));
	const enabled = Reflect.get(input, "enabled") === true;
	const baseUrl = readBoundedString(Reflect.get(input, "baseUrl"), MAX_BASE_URL_LENGTH);
	const model = readBoundedString(Reflect.get(input, "model"), MAX_MODEL_LENGTH);
	const language = readBoundedString(Reflect.get(input, "language"), MAX_LANGUAGE_LENGTH);
	const inputDeviceId = readBoundedString(Reflect.get(input, "inputDeviceId"), MAX_DEVICE_ID_LENGTH);
	const cliPath = readBoundedString(Reflect.get(input, "cliPath"), MAX_CLI_PATH_LENGTH);
	const rawResourceId = readBoundedString(Reflect.get(input, "cloudResourceId"), MAX_RESOURCE_ID_LENGTH);
	const cloudResourceId = (VOLC_SUPPORTED_RESOURCE_IDS as readonly string[]).includes(rawResourceId) ? rawResourceId : VOLC_SUPPORTED_RESOURCE_IDS[0];
	const localModel = getWhisperModelDef(Reflect.get(input, "localModelId"));
	const localModelId = localModel ? localModel.id : DEFAULT_WHISPER_MODEL_ID;
	if (engine === "cloud" && cloudProvider === "openai") {
		if (!baseUrl || !model || !normalizeVoiceTranscriptionUrl(baseUrl)) return null;
	}
	if (cliPath && (!isAbsoluteLikePath(cliPath) || containsControlChars(cliPath))) return null;
	return { enabled, engine, cloudProvider, baseUrl, model, language, inputDeviceId, localModelId, cliPath, cloudResourceId };
}

function normalizeEngine(raw: unknown): VoiceTranscriptionEngine {
	return raw === "local" ? "local" : "cloud";
}

function normalizeCloudProvider(raw: unknown): VoiceTranscriptionCloudProvider {
	return raw === "volcengine" ? "volcengine" : "openai";
}

/** 超长或非字符串一律视为未填：宁可回落到默认值，也不让脏字段进请求。 */
function readBoundedString(raw: unknown, max: number): string {
	const value = typeof raw === "string" ? raw.trim() : "";
	return value.length <= max ? value : "";
}

function containsControlChars(value: string): boolean {
	// eslint-disable-next-line no-control-regex
	return /[\u0000-\u001f]/.test(value);
}

/** 路径合法性只挡住明显的垃圾输入（控制字符/空）；文件存在性与可执行性由主进程边界校验。 */
function isAbsoluteLikePath(value: string): boolean {
	if (value.startsWith("\\\\")) return true;
	if (/^[a-zA-Z]:[\\/]/.test(value)) return true;
	return value.startsWith("/");
}

function isRecord(input: unknown): input is Record<string, unknown> {
	return Boolean(input) && typeof input === "object";
}

export function sanitizeVoiceTranscriptionApiKey(input: unknown): string | null {
	if (typeof input !== "string") return null;
	const apiKey = input.trim();
	return apiKey && apiKey.length <= MAX_API_KEY_LENGTH ? apiKey : null;
}

/** Accept either an API base URL or the complete OpenAI-compatible endpoint. */
export function normalizeVoiceTranscriptionUrl(input: string): string | null {
	if (!input || input.length > MAX_BASE_URL_LENGTH) return null;
	try {
		const url = new URL(input.trim());
		if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
			return null;
		}
		if (url.search || url.hash) return null;
		const path = url.pathname.replace(/\/+$/, "");
		if (path.endsWith("/audio/transcriptions")) {
			url.pathname = path;
		} else if (!path) {
			url.pathname = "/v1/audio/transcriptions";
		} else {
			url.pathname = `${path}/audio/transcriptions`;
		}
		return url.toString();
	} catch {
		return null;
	}
}

/**
 * 语音设置里的「语言」是 whisper 习惯的 ISO-639-1（`zh` / `en`），而豆包语音的
 * `audio.language` 只认 BCP-47（`zh-CN` / `en-US`）。同一份配置要在两个引擎里都能用，
 * 所以转换放在共享层做纯函数映射：已经是区域格式的原样透传，未知代码也透传（让服务端报错，
 * 比在客户端静默改成别的语言更可诊断）。留空 = 不传该字段，交给模型自己判语种。
 */
const VOLC_LANGUAGE_TAGS: Record<string, string> = {
	zh: "zh-CN",
	cy: "zh-CN",
	cmn: "zh-CN",
	mandarin: "zh-CN",
	yue: "yue-CN",
	"zh-tw": "zh-TW",
	en: "en-US",
	ja: "ja-JP",
	ko: "ko-KR",
	fr: "fr-FR",
	de: "de-DE",
	es: "es-MX",
	pt: "pt-BR",
	it: "it-IT",
	nl: "nl-NL",
	ru: "ru-RU",
	tr: "tr-TR",
	th: "th-TH",
	vi: "vi-VN",
	id: "id-ID",
	ms: "ms-MY",
	fil: "fil-PH",
	ar: "ar-SA",
	bn: "bn-BD",
	ne: "ne-NP",
	uk: "uk-UA",
	pl: "pl-PL",
	ro: "ro-RO",
	el: "el-GR",
};

export function normalizeVolcLanguageTag(language: string): string {
	const value = language.trim().toLowerCase();
	if (!value) return "";
	return VOLC_LANGUAGE_TAGS[value] ?? (value.includes("-") ? language.trim() : value);
}
