import { App, MarkdownView, Notice, TFile, TFolder, normalizePath } from "obsidian";
import type DeepSeekVoicePlugin from "./main";
import type { VoiceContext, VoiceMode, VoiceResult } from "./types";
import { asRecord } from "./json";
import { F, s } from "./i18n";
import { materializeShots, type AttachmentMode } from "./shot-save";

const VALID_MODES: VoiceMode[] = ["append", "replace-selection", "replace-note", "create-note"];

function stripFences(raw: string): string {
	let text = raw.trim();
	const fence = text.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
	if (fence) text = fence[1].trim();
	return text;
}

function extractJsonObject(text: string): Record<string, unknown> | null {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start === -1 || end === -1 || end <= start) return null;
	const slice = text.slice(start, end + 1);
	try {
		const parsed: unknown = JSON.parse(slice);
		return asRecord(parsed) ?? null;
	} catch {
		return null;
	}
}

/** 模型偶尔不按 JSON 返回，此时按用户选择的落点原样写入，并在预览里提示。 */
export function parseResult(raw: string, fallbackMode: VoiceMode): VoiceResult {
	const cleaned = stripFences(raw);
	const obj = extractJsonObject(cleaned);
	if (!obj) {
		return {
			action: fallbackMode,
			content: cleaned,
			summary: F.line(
				"模型没有按结构化格式返回，已按原文处理",
				"The model did not return structured output, so the raw text is used"
			),
			notes: F.line("建议重新生成一次，或把指令说得更具体。", "Try generating again, or make the instruction more specific."),
		};
	}

	const action = VALID_MODES.includes(obj.action as VoiceMode) ? (obj.action as VoiceMode) : fallbackMode;
	const content = typeof obj.content === "string" ? obj.content : "";
	const title = typeof obj.title === "string" ? obj.title : undefined;

	if (!content.trim()) {
		throw new Error(
			F.line(
				"模型返回的正文是空的，没有可写入的内容。换个说法再试一次。",
				"The model returned an empty body, so there is nothing to write. Try wording it differently."
			)
		);
	}

	return {
		action,
		title: title?.trim() || undefined,
		content: content.replace(/\r\n/g, "\n"),
		summary: typeof obj.summary === "string" ? obj.summary.trim() : undefined,
		notes: typeof obj.notes === "string" ? obj.notes.trim() : undefined,
	};
}

export function describeResult(res: VoiceResult, ctx: VoiceContext): string {
	switch (res.action) {
		case "append":
			return F.appended(res.content.length, ctx.file?.basename ?? F.fallbackNote());
		case "replace-note":
			return F.rewritten(res.content.length, ctx.file?.basename ?? F.fallbackNote());
		case "replace-selection":
			return F.replacedSel(res.content.length, ctx.selection.length);
		case "create-note":
			return F.created(res.title ?? F.untitled(), res.content.length);
	}
}

function extractFrontmatter(data: string): string | null {
	const source: string = data;
	if (!source.startsWith("---")) return null;
	const end: number = source.indexOf("\n---", 3);
	if (end === -1) return null;
	const after: number = source.indexOf("\n", end + 4);
	const fm: string = after === -1 ? source : source.slice(0, after);
	return fm.trimEnd();
}

function sanitizeTitle(title: string): string {
	const cleaned = title
		.replace(/[\\/:*?"<>|#^[\]]/g, "-")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\.md$/i, "");
	return cleaned.slice(0, 60) || "语音笔记";
}

function timestamp(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function isoTimestamp(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function ensureFolder(app: App, folder: string): Promise<void> {
	const path = normalizePath(folder);
	if (!path) return;
	const existing = app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFolder) return;
	if (existing) throw new Error(`「${path}」是一个文件，不能当作文件夹使用。`);
	await app.vault.createFolder(path);
}

async function uniquePath(app: App, basePath: string): Promise<string> {
	if (!app.vault.getAbstractFileByPath(basePath)) return basePath;
	const stem = basePath.replace(/\.md$/i, "");
	for (let i = 2; i < 1000; i++) {
		const candidate = `${stem} ${i}.md`;
		if (!app.vault.getAbstractFileByPath(candidate)) return candidate;
	}
	throw new Error(F.tooManySame());
}

/**
 * 把模型结果写进库里。返回一句给用户看的结果说明。
 * 写入用 vault.process，尽量降低与其他插件/同步冲突的概率。
 *
 * 这次带的图要在「写入这一刻」才归档：目标笔记是谁，图就进谁的 assets。
 * 所以正文里的 ![[shot-N]] 也是在这里被换成真实路径的。
 */
export interface WriteOptions {
	/** 暂存池里的图片占位符（shot-N） */
	shotTokens?: string[];
	/** 图片归档策略 */
	attachmentMode?: AttachmentMode;
}

export async function writeResult(
	plugin: DeepSeekVoicePlugin,
	ctx: VoiceContext,
	res: VoiceResult,
	options: WriteOptions = {}
): Promise<string> {
	const app = plugin.app;
	const raw = res.content.replace(/\s+$/, "");
	const tokens = options.shotTokens ?? [];
	const mode = options.attachmentMode ?? "skill";

	if (res.action === "replace-selection") {
		const view = app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || !ctx.file || view.file?.path !== ctx.file.path) {
			throw new Error(F.noEditor());
		}
		const editor = view.editor;
		if (!ctx.from || !ctx.to) throw new Error(F.noSelectionRange());
		const current = editor.getRange(ctx.from, ctx.to);
		if (current !== ctx.selection) {
			throw new Error(F.selectionChanged());
		}
		const shot = await materializeShots(app, raw, ctx.file.path, tokens, mode);
		const latestView = app.workspace.getActiveViewOfType(MarkdownView);
		if (!latestView || latestView.file?.path !== ctx.file.path || latestView.editor.getRange(ctx.from, ctx.to) !== ctx.selection) {
			throw new Error(F.selectionChanged());
		}
		latestView.editor.replaceRange(shot.content, ctx.from, ctx.to);
		return F.selDone(shot.content.length);
	}

	if (res.action === "create-note") {
		const folder = plugin.settings.newNoteFolder.trim();
		if (folder) await ensureFolder(app, folder);
		const name = sanitizeTitle(res.title || raw.split("\n")[0] || `语音笔记 ${timestamp()}`);
		const basePath = normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`);
		const path = await uniquePath(app, basePath);
		// 新建笔记：图跟着新笔记走，当前打开的老笔记一个字节都不碰
		const shot = await materializeShots(app, raw, path, tokens, mode);
		const frontmatter = [
			"---",
			`created: ${isoTimestamp()}`,
			"source: deepseek-vault-agent",
			res.title ? `title: "${name.replace(/"/g, "'")}"` : null,
			"---",
			"",
		]
			.filter((line) => line !== null)
			.join("\n");
		const file = await app.vault.create(path, `${frontmatter}${shot.content}\n`);
		try {
			await app.workspace.getLeaf(false).openFile(file);
		} catch {
			new Notice("笔记已创建，但未能自动打开。请在文件列表中打开。", 8000);
		}
		return F.createdNote(file.basename);
	}

	const file = ctx.file;
	if (!file) throw new Error(s("errNoNote"));

	// 追加 / 改写：图归档到这篇笔记的 assets 下
	const shot = await materializeShots(app, raw, file.path, tokens, mode);
	const content = shot.content;

	if (res.action === "append") {
		await app.vault.process(file, (data) => {
			const body = data.replace(/\s+$/, "");
			return `${body ? `${body}\n\n` : ""}${content}\n`;
		});
		return F.appendDone(file.basename);
	}

	// replace-note
	await app.vault.process(file, (data) => {
		const fm = extractFrontmatter(data);
		const keepsFrontmatter = fm && !content.startsWith("---");
		return `${keepsFrontmatter ? `${fm}\n\n` : ""}${content}\n`;
	});
	return F.rewriteDone(content.length, file.basename);
}

export function notify(message: string, timeout = 4000): void {
	new Notice(message, timeout);
}

export function guardFileSize(file: TFile | null): void {
	if (!file) return;
	if (file.stat.size > 800_000) {
		throw new Error(F.fileTooBig());
	}
}
