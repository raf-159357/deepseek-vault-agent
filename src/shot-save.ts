/**
 * 图片归档：两个阶段。
 *
 * 阶段一（选图/框选）只把图放进内存暂存池，给一个占位符 `shot-N`。
 * 这一步绝不碰磁盘，也绝不往当前打开的笔记里插图 —— 用户此刻可能只是想新建一篇，
 * 老笔记一个字节都不该动。
 *
 * 阶段二（真正写入时）才知道目标笔记是谁，于是按目标笔记的目录归档到
 * `{目标目录}/assets/{YYYY-MM}/{主题slug}-{序号}.jpg`，并把正文里的 `![[shot-N]]`
 * 换成真实路径。这样「图片散落根目录」「新建笔记污染老笔记」两个老毛病一起断掉。
 */
import { App, TFile, TFolder, normalizePath } from "obsidian";
import type { PickedImage } from "./types";

/** 归档策略：按笔记/技能 assets 分目录（推荐），或完全交给 Obsidian 的附件设置 */
export type AttachmentMode = "skill" | "obsidian";

/** 会话里的暂存池：token -> 图片。插件重载就没了，正好配合「没写盘就不该留痕」 */
const pool = new Map<string, PickedImage>();
let seq = 0;
/** 一个会话最多暂存多少张，防止长时间不写把内存撑爆 */
const MAX_STAGED = 32;

/** 占位符：正文里写 ![[shot-3]]，落盘时替换成真实路径 */
const TOKEN_RE = /!\[\[(shot-\d+)\]\]/g;

/** 检查写操作引用的图片，缺图时不能执行任何待写操作。 */
export function assertStagedAvailable(content: string, tokens: string[], reuse?: Map<string, string>): void {
	const found = Array.from(content.matchAll(TOKEN_RE), (match) => match[1]);
	const unavailable = Array.from(new Set([...found, ...tokens])).filter((token) => !reuse?.has(token) && !getStaged(token));
	if (unavailable.length) throw new Error(`暂存图片不可用（${unavailable.join(", ")}）。请丢弃旧写入操作，重新添加图片并生成。`);
}

export function stageShot(image: PickedImage): PickedImage {
	if (pool.size >= MAX_STAGED) throw new Error("暂存图片已达上限，请先保存或移除图片。");
	seq += 1;
	const token = `shot-${Date.now()}${String(seq).padStart(4, "0")}`;
	pool.set(token, image);
	return { ...image, token };
}

/** 重裁之后换掉池子里的同一张，占位符不变 */
export function updateStaged(image: PickedImage): PickedImage {
	if (image.token && pool.has(image.token)) pool.set(image.token, image);
	return image;
}

export function getStaged(token: string): PickedImage | null {
	return pool.get(token) ?? null;
}

/** 已经落盘（或用户丢掉）的图别再占着内存 */
export function releaseShots(tokens: string[]): void {
	for (const token of tokens) pool.delete(token);
}

export function clearStaged(): void {
	pool.clear();
}

export function stagedCount(): number {
	return pool.size;
}

function toBuffer(dataUrl: string): ArrayBuffer {
	const comma = dataUrl.indexOf(",");
	const base64 = comma === -1 ? "" : dataUrl.slice(comma + 1);
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes.buffer;
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

/** 归档目录里的月份分层，跟着日历走，找图时不用在一堆文件里翻 */
function monthKey(now = new Date()): string {
	return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

/** 文件名用的主题 slug：保留中文（Obsidian 里中文文件名很正常），只清掉非法字符 */
export function slugOf(title: string): string {
	const cleaned = title
		.replace(/[\\/:*?"<>|#^[\]]/g, "-")
		.replace(/[\s·,，。.]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.trim();
	return cleaned.slice(0, 24) || "note";
}

function parentOf(path: string): string {
	const i = path.lastIndexOf("/");
	return i === -1 ? "" : path.slice(0, i);
}

function stemOf(path: string): string {
	const base = path.slice(path.lastIndexOf("/") + 1);
	return base.replace(/\.md$/i, "");
}

async function ensureFolder(app: App, folder: string): Promise<void> {
	if (!folder) return;
	const path = normalizePath(folder);
	const existing = app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFolder) return;
	if (existing) return;
	await app.vault.createFolder(path);
}

/** 同目录同名的图不覆盖，加 -2、-3 */
function uniquePath(app: App, basePath: string): string {
	if (!app.vault.getAbstractFileByPath(basePath)) return basePath;
	const dot = basePath.lastIndexOf(".");
	const stem = dot === -1 ? basePath : basePath.slice(0, dot);
	const ext = dot === -1 ? "" : basePath.slice(dot);
	for (let i = 2; i < 1000; i += 1) {
		const candidate = `${stem}-${i}${ext}`;
		if (!app.vault.getAbstractFileByPath(candidate)) return candidate;
	}
	return `${stem}-${Date.now()}${ext}`;
}

export interface ArchiveTarget {
	/** 目标笔记的库内路径（新建笔记就是它将要落到的路径） */
	notePath: string;
	mode: AttachmentMode;
	/** 文件名里的主题，默认取笔记名 */
	slug?: string;
	/** 同一篇笔记里第几张，从 1 开始 */
	index?: number;
}

/** 把一张暂存图写进库，返回真实路径 */
export async function archiveShot(app: App, image: PickedImage, target: ArchiveTarget): Promise<string> {
	const slug = slugOf(target.slug || stemOf(target.notePath));
	const index = target.index ?? 1;
	const fileName = `${slug}-${index}.jpg`;

	if (target.mode === "obsidian") {
		// 尊重用户自己的附件设置（可能跟笔记同目录，也可能统一收在 attachments）
		const path = await app.fileManager.getAvailablePathForAttachment(fileName, target.notePath);
		await app.vault.createBinary(path, toBuffer(image.dataUrl));
		return path;
	}

	const dir = parentOf(target.notePath);
	const folder = dir ? `${dir}/assets/${monthKey()}` : `assets/${monthKey()}`;
	await ensureFolder(app, folder);
	const path = uniquePath(app, normalizePath(`${folder}/${fileName}`));
	await app.vault.createBinary(path, toBuffer(image.dataUrl));
	return path;
}

export interface MaterializeResult {
	/** 占位符已经换成真实路径的正文 */
	content: string;
	/** 这次归档出来的路径，按出现顺序 */
	saved: string[];
	/** 未找到的占位符。缺图时写入会直接报错。 */
	missing: string[];
}

/**
 * 把正文里的 `![[shot-N]]` 换成真实路径，顺手把图归档到目标笔记的 assets。
 * 也兼容旧数据：正文里已经是真实路径（`attachments/shot-2026….jpg`）就原样留着。
 *
 * 传进来的 tokens 是「这一轮带的图」；其中没被正文引用的，追加到正文末尾 ——
 * 用户拍了照就是要它进笔记，模型漏写一句不该让图白拍。
 */
export async function materializeShots(
	app: App,
	content: string,
	notePath: string,
	tokens: string[],
	mode: AttachmentMode = "skill",
	/** 同一批写入里已经归档过的 token → 路径，第二篇笔记直接复用，不再存一份 */
	reuse?: Map<string, string>
): Promise<MaterializeResult> {
	let body = content;
	const saved: string[] = [];
	const missing: string[] = [];
	const used = new Set<string>();
	let index = 0;

	const found: string[] = [];
	for (const match of body.matchAll(TOKEN_RE)) {
		if (!found.includes(match[1])) found.push(match[1]);
	}
	assertStagedAvailable(body, tokens, reuse);

	for (const token of found) {
		const cached = reuse?.get(token);
		if (cached) {
			body = body.split(`![[${token}]]`).join(`![[${cached}]]`);
			used.add(token);
			continue;
		}
		const image = getStaged(token);
		if (!image) {
			missing.push(token);
			body = body.split(`![[${token}]]`).join("");
			continue;
		}
		index += 1;
		const path = await archiveShot(app, image, { notePath, mode, index });
		saved.push(path);
		used.add(token);
		reuse?.set(token, path);
		body = body.split(`![[${token}]]`).join(`![[${path}]]`);
	}

	for (const token of tokens) {
		if (used.has(token)) continue;
		const cached = reuse?.get(token);
		if (cached) {
			used.add(token);
			body = `${body.replace(/\s+$/, "")}\n\n![[${cached}]]`;
			continue;
		}
		const image = getStaged(token);
		if (!image) {
			if (!missing.includes(token)) missing.push(token);
			continue;
		}
		index += 1;
		const path = await archiveShot(app, image, { notePath, mode, index });
		saved.push(path);
		used.add(token);
		reuse?.set(token, path);
		body = `${body.replace(/\s+$/, "")}\n\n![[${path}]]`;
	}

	// 占位符被清掉后可能留下多余空行
	body = body.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");

	return { content: body, saved, missing };
}

/**
 * 写入成功之后才允许释放：中途失败还能重试，占位符仍能解析。
 * 失败时也别把图丢了 —— 用户重试的成本比多占一会儿内存高。
 */
export function releaseAfterCommit(tokens: string[]): void {
	releaseShots(tokens);
}

/** 已归档的图不重复处理：正文里出现的是真实路径而不是 token */
export function isStagedToken(ref: string): boolean {
	return /^shot-\d+$/.test(ref);
}

/** 旧版本留下的附件是否还在，用于清理提示（当前只在设置页展示统计） */
export function attachmentExists(app: App, path: string): boolean {
	return app.vault.getAbstractFileByPath(path) instanceof TFile;
}
