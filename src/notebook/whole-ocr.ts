import { requestUrl } from "obsidian";
import type { DeepSeekVoiceSettings } from "../settings";
import { asRecord, asString, get, text } from "../json";

const ORIGIN = "https://api.deepseek.com";
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_PAGES = 1000;
const DEFAULT_TIMEOUT_MS = 240_000;

export class WholeOcrError extends Error {
	constructor(message: string, public readonly phase: "validation" | "ocr", public readonly outcomeUnknown = false, public readonly ocrId?: string) {
		super(message);
		this.name = "WholeOcrError";
	}
}

export interface WholeOcrPage {
	/** The provider's zero-based index and the corresponding human page number. */
	index: number;
	page: number;
	/** Raw output; layout markers and coordinates are intentionally preserved. */
	text: string;
	finishReason: "stop" | "length";
	truncated: boolean;
}

export interface WholeOcrResult {
	id: string;
	pageCount: number;
	pages: WholeOcrPage[];
	truncatedPages: number[];
	/** Reported OCR tokens are informational; the service bills by pages. */
	usage: { inputTokens: number; outputTokens: number; totalTokens: number };
}

export interface WholeOcrOptions { timeoutMs?: number; }

function multipart(name: string, bytes: Uint8Array): { body: ArrayBuffer; contentType: string } {
	const boundary = `----dsv-ocr-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
	const safeName = Array.from(name, (char) => {
		const code = char.charCodeAt(0);
		return code < 32 || code === 127 || '"\\/'.includes(char) ? "_" : char;
	}).join("");
	const encode = new TextEncoder();
	const head = encode.encode(
		`--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nrich_layout_recognition\r\n` +
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: application/octet-stream\r\n\r\n`
	);
	const tail = encode.encode(`\r\n--${boundary}--\r\n`);
	const body = new Uint8Array(head.length + bytes.length + tail.length);
	body.set(head);
	body.set(bytes, head.length);
	body.set(tail, head.length + bytes.length);
	return { body: body.buffer, contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * Call only after explicit user approval: this sends the complete PPT/PPTX in
 * one separate page-billed OCR request. It is never retried automatically.
 * DeepSeek documents that OCR does not store the file in Files API; this is
 * not a guarantee about other provider retention or data handling.
 */
export async function runWholeOcr(settings: DeepSeekVoiceSettings, file: File, options: WholeOcrOptions = {}): Promise<WholeOcrResult> {
	const baseUrl = settings.baseUrl.trim();
	const apiKey = settings.apiKey.trim();
	const filename = file.name;
	const fileSize = file.size;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	let url: URL;
	try { url = new URL(baseUrl); } catch { throw new WholeOcrError("请将 API 地址设置为 DeepSeek 官方地址。", "validation"); }
	if (url.origin !== ORIGIN || !["/", "/v1", "/v1/"].includes(url.pathname) || url.search || url.hash || url.username || url.password) {
		throw new WholeOcrError("逐页 OCR 仅支持 DeepSeek 官方地址，其他网关未验证。", "validation");
	}
	if (!apiKey) throw new WholeOcrError("请先设置 DeepSeek API Key。", "validation");
	if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw new WholeOcrError("等待时间设置无效。", "validation");
	if (!/\.pptx?$/i.test(filename)) throw new WholeOcrError("请选择 PPT 或 PPTX 文件。", "validation");
	if (!Number.isInteger(fileSize) || fileSize < 1 || fileSize > MAX_BYTES) throw new WholeOcrError("PPT 文件为空或超过 100 MiB。", "validation");
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (bytes.byteLength !== fileSize) throw new WholeOcrError("读取的文件大小与所选文件不一致。", "validation");
	const form = multipart(filename, bytes);
	let timer: number | undefined;
	let response: Awaited<ReturnType<typeof requestUrl>>;
	try {
		response = await new Promise((resolve, reject) => {
			timer = window.setTimeout(() => reject(new WholeOcrError("等待逐页 OCR 超时；服务端可能仍在识别并计费，请勿自动重试。", "ocr", true)), timeoutMs);
			try {
				requestUrl({ url: `${ORIGIN}/v1/tools/ocr`, method: "POST", headers: { Authorization: `Bearer ${apiKey}` },
					contentType: form.contentType, body: form.body, throw: false })
					.then(resolve, (error: unknown) => reject(new WholeOcrError(`OCR 连接失败，服务端可能仍在识别并计费，请勿自动重试：${error instanceof Error ? error.message : String(error)}`, "ocr", true)));
			} catch (error) { reject(new WholeOcrError(`OCR 请求失败，状态可能不明：${error instanceof Error ? error.message : String(error)}`, "ocr", true)); }
		});
	} finally { if (timer !== undefined) window.clearTimeout(timer); }
	let raw: unknown;
	try { raw = response.json; }
	catch { throw new WholeOcrError(`OCR 响应无法解析（HTTP ${response.status}），可能已计费；请勿自动重试。`, "ocr", true); }
	const record = asRecord(raw);
	const apiError = get(raw, "error");
	if (response.status < 200 || response.status >= 300 || (apiError !== undefined && apiError !== null)) {
		const description = text(get(raw, "error", "message")) || text(get(raw, "message")) || "OCR 未成功完成";
		throw new WholeOcrError(`OCR 失败（HTTP ${response.status}）：${description.slice(0, 300)}`, "ocr", response.status === 408 || response.status >= 500);
	}
	const id = asString(record?.id);
	const count = record?.page_count;
	const pages = record?.pages;
	const usage = asRecord(record?.usage);
	const invalid = (detail: string): never => { throw new WholeOcrError(`OCR 返回结构无效：${detail}。可能已计费，请勿自动重试。`, "ocr", true, id); };
	if (!id || !/^ocr-[A-Za-z0-9_-]+$/.test(id) || record?.object !== "ocr.result" || record?.purpose !== "rich_layout_recognition") invalid("识别 ID 或类型");
	if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_PAGES || !Array.isArray(pages) || pages.length !== count) invalid("页数");
	const byIndex = new Map<number, WholeOcrPage>();
	for (const item of pages as unknown[]) {
		const page = asRecord(item);
		const index = page?.index;
		const pageText = page?.text;
		const finish = page?.finish_reason;
		if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= (count as number) || byIndex.has(index)) invalid("页码重复、缺失或越界");
		if (typeof pageText !== "string" || (finish !== "stop" && finish !== "length")) invalid("页面文本或结束状态");
		byIndex.set(index as number, { index: index as number, page: (index as number) + 1, text: pageText as string,
			finishReason: finish as "stop" | "length", truncated: finish === "length" });
	}
	const ordered: WholeOcrPage[] = [];
	for (let index = 0; index < (count as number); index++) {
		const page = byIndex.get(index);
		if (!page) invalid("页码缺失");
		ordered.push(page as WholeOcrPage);
	}
	const inputTokens = usage?.input_tokens;
	const outputTokens = usage?.output_tokens;
	const totalTokens = usage?.total_tokens;
	if (typeof inputTokens !== "number" || typeof outputTokens !== "number" || typeof totalTokens !== "number" ||
		![inputTokens, outputTokens, totalTokens].every((n) => Number.isInteger(n) && n >= 0) || inputTokens + outputTokens !== totalTokens) invalid("用量");
	return { id: id as string, pageCount: count as number, pages: ordered, truncatedPages: ordered.filter((page) => page.truncated).map((page) => page.page),
		usage: { inputTokens: inputTokens as number, outputTokens: outputTokens as number, totalTokens: totalTokens as number } };
}
