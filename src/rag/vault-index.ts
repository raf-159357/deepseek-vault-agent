import { App, TAbstractFile, TFile, normalizePath } from "obsidian";
import {
	excerptToBudget,
	indexDocuments,
	localSearch,
	parseCustomVariants,
	type Sag2Document,
	type Sag2Index,
} from "./sag2-rank";

const INDEX_VERSION = 1;
const MAX_CHUNK_CHARS = 750;
const MAX_CHUNKS_PER_NOTE = 18;
const MAX_TOTAL_NOTES = 2500;
const SAVE_DEBOUNCE_MS = 2500;

interface CachedNoteRecord {
	path: string;
	mtime: number;
	title: string;
	keywords: string;
	folder: string;
	charCount: number;
	chunks: Array<{ heading: string; text: string }>;
}

interface PersistedIndexPayload {
	version: number;
	updatedAt: number;
	notes: Record<string, CachedNoteRecord>;
}

export interface Sag2Hit {
	id: string;
	path: string;
	title: string;
	heading: string;
	excerpt: string;
	score: number;
	noteChars: number;
}

export interface Sag2QueryOutcome {
	hits: Sag2Hit[];
	expandedPairs: Array<[string, string]>;
	elapsedMs: number;
	/** 相比把命中笔记整篇读入，SAG2 精炼摘录省下的字符数 */
	savedChars: number;
	returnedChars: number;
}

export interface Sag2IndexStats {
	noteCount: number;
	chunkCount: number;
	totalChars: number;
	ready: boolean;
	indexing: boolean;
	queriesRun: number;
	totalSavedChars: number;
	lastUpdated: number;
}

/** 从 Markdown 笔记提取 YAML aliases/tags、正文 #标签、[[双链]] 和按标题分块 */
export function parseMarkdownForSag2(path: string, raw: string): Omit<CachedNoteRecord, "path" | "mtime"> {
	const basename = path.split("/").pop()?.replace(/\.md$/i, "") ?? path;
	const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
	let body = raw.replace(/\r\n/g, "\n");
	const keywords: string[] = [];

	// 1. 解析 YAML frontmatter 中的 aliases / tags / title
	const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
	if (fm) {
		const block = fm[1];
		body = body.slice(fm[0].length);
		for (const line of block.split("\n")) {
			const kv = line.match(/^(aliases|alias|tags|tag|keywords|title)\s*:\s*(.*)$/i);
			if (kv && kv[2].trim()) {
				keywords.push(kv[2].replace(/[[\]"'#]/g, " ").trim());
			} else if (/^\s*-\s+/.test(line)) {
				keywords.push(line.replace(/^\s*-\s+/, "").replace(/["'#]/g, "").trim());
			}
		}
	}

	// 2. 提取正文 [[双链]] 与 #标签
	const linkRe = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
	let lm: RegExpExecArray | null;
	const linkSet = new Set<string>();
	while ((lm = linkRe.exec(body)) !== null && linkSet.size < 24) {
		linkSet.add(lm[1].trim());
	}
	for (const l of linkSet) keywords.push(l);

	const tagRe = /(?:^|\s)#([\u3400-\u9fffa-zA-Z0-9_/-]{2,32})/g;
	let tm: RegExpExecArray | null;
	const tagSet = new Set<string>();
	while ((tm = tagRe.exec(body)) !== null && tagSet.size < 16) {
		tagSet.add(tm[1]);
	}
	for (const t of tagSet) keywords.push(t);

	// 3. 按 Markdown 标题层级分块，每块控制长度在 MAX_CHUNK_CHARS 左右
	const chunks: Array<{ heading: string; text: string }> = [];
	const lines = body.split("\n");
	let curHeading = basename;
	let buf: string[] = [];
	let bufLen = 0;

	const flush = (): void => {
		const text = buf.join("\n").trim();
		buf = [];
		bufLen = 0;
		if (!text || chunks.length >= MAX_CHUNKS_PER_NOTE) return;
		chunks.push({ heading: curHeading, text: text.slice(0, MAX_CHUNK_CHARS + 120) });
	};

	for (const line of lines) {
		const h = line.match(/^#{1,4}\s+(.+)$/);
		if (h) {
			flush();
			curHeading = h[1].trim().slice(0, 80);
			continue;
		}
		if (bufLen + line.length > MAX_CHUNK_CHARS && buf.length > 0) {
			flush();
		}
		buf.push(line);
		bufLen += line.length + 1;
	}
	flush();

	if (!chunks.length && body.trim()) {
		chunks.push({ heading: basename, text: body.trim().slice(0, MAX_CHUNK_CHARS) });
	}

	return {
		title: basename,
		keywords: Array.from(new Set(keywords.filter(Boolean))).join("\n").slice(0, 600),
		folder,
		charCount: raw.length,
		chunks,
	};
}

/**
 * Obsidian 仓库 SAG2 自动预处理 & 增量索引管理器。
 * - 安装后自动扫描全库并持久化到插件目录 `sag2-index.json`
 * - 实时监听笔记增删改，毫秒级增量刷新
 * - 为 DeepSeek 提供：1) 0 Token 本地高精度召回；2) 稳定字典序仓库地图前缀（提升 Prompt Cache 命中率）
 */
export class VaultSag2Index {
	private records = new Map<string, CachedNoteRecord>();
	private compiled: Sag2Index | null = null;
	private dirty = true;
	private ready = false;
	private indexing = false;
	private queriesRun = 0;
	private totalSavedChars = 0;
	private lastUpdated = 0;
	private saveTimer: number | null = null;
	private listeners = new Set<() => void>();
	private stablePrefixCache = "";
	private stablePrefixDirty = true;

	constructor(private readonly app: App, private readonly pluginId: string) {}

	private indexPath(): string {
		const cfgDir = this.app.vault.configDir;
		return normalizePath(`${cfgDir}/plugins/${this.pluginId}/sag2-index.json`);
	}

	subscribe(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	private notify(): void {
		for (const fn of this.listeners) {
			try {
				fn();
			} catch {
				/* 单个订阅方异常不影响其他 */
			}
		}
	}

	stats(): Sag2IndexStats {
		let chunkCount = 0;
		let totalChars = 0;
		for (const rec of this.records.values()) {
			chunkCount += rec.chunks.length;
			totalChars += rec.charCount;
		}
		return {
			noteCount: this.records.size,
			chunkCount,
			totalChars,
			ready: this.ready,
			indexing: this.indexing,
			queriesRun: this.queriesRun,
			totalSavedChars: this.totalSavedChars,
			lastUpdated: this.lastUpdated,
		};
	}

	/** 冷启动：先读持久化缓存，再增量补齐新增/改动笔记 */
	async init(): Promise<void> {
		if (this.indexing) return;
		this.indexing = true;
		this.notify();
		try {
			await this.loadCache();
			await this.syncAllFiles(false);
			this.ready = true;
		} finally {
			this.indexing = false;
			this.notify();
		}
	}

	/** 手动强制全库重建索引 */
	async rebuild(): Promise<Sag2IndexStats> {
		this.records.clear();
		this.dirty = true;
		this.stablePrefixDirty = true;
		this.indexing = true;
		this.notify();
		try {
			await this.syncAllFiles(true);
			this.ready = true;
			await this.persistNow();
		} finally {
			this.indexing = false;
			this.notify();
		}
		return this.stats();
	}

	private async loadCache(): Promise<void> {
		try {
			const adapter = this.app.vault.adapter;
			if (!adapter || typeof adapter.exists !== "function") return;
			const p = this.indexPath();
			if (!(await adapter.exists(p))) return;
			const raw = await adapter.read(p);
			const parsed = JSON.parse(raw) as Partial<PersistedIndexPayload>;
			if (parsed?.version !== INDEX_VERSION || !parsed.notes || typeof parsed.notes !== "object") return;
			this.records.clear();
			for (const [key, rec] of Object.entries(parsed.notes)) {
				if (rec && typeof rec.path === "string" && Array.isArray(rec.chunks)) {
					this.records.set(key, rec);
				}
			}
			this.lastUpdated = typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now();
			this.dirty = true;
			this.stablePrefixDirty = true;
		} catch {
			/* 缓存损坏则静默重建 */
		}
	}

	private scheduleSave(): void {
		if (typeof window === "undefined") return;
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.persistNow();
		}, SAVE_DEBOUNCE_MS);
	}

	private async persistNow(): Promise<void> {
		try {
			const adapter = this.app.vault.adapter;
			if (!adapter || typeof adapter.write !== "function") return;
			const p = this.indexPath();
			const dir = p.slice(0, p.lastIndexOf("/"));
			if (dir && typeof adapter.mkdir === "function") {
				try {
					await adapter.mkdir(dir);
				} catch {
					/* 目录已存在 */
				}
			}
			const notesObj: Record<string, CachedNoteRecord> = {};
			for (const [k, v] of this.records) notesObj[k] = v;
			const payload: PersistedIndexPayload = {
				version: INDEX_VERSION,
				updatedAt: Date.now(),
				notes: notesObj,
			};
			await adapter.write(p, JSON.stringify(payload));
		} catch {
			/* 写入失败不影响内存检索 */
		}
	}

	private async syncAllFiles(force: boolean): Promise<void> {
		if (typeof this.app.vault.getMarkdownFiles !== "function") return;
		const files = this.app.vault.getMarkdownFiles().slice(0, MAX_TOTAL_NOTES);
		const livePaths = new Set<string>();
		let changed = false;

		for (let i = 0; i < files.length; i++) {
			const file = files[i];
			livePaths.add(file.path);
			const existing = this.records.get(file.path);
			const mtime = file.stat?.mtime ?? 0;
			if (!force && existing && existing.mtime === mtime) continue;
			try {
				const raw = await this.app.vault.cachedRead(file);
				const parsed = parseMarkdownForSag2(file.path, raw);
				this.records.set(file.path, { path: file.path, mtime, ...parsed });
				changed = true;
			} catch {
				/* 跳过不可读文件 */
			}
			// 每处理 35 篇让出一帧，保持手机端丝滑不卡顿
			if (i % 35 === 34) {
				await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
			}
		}

		for (const key of Array.from(this.records.keys())) {
			if (!livePaths.has(key)) {
				this.records.delete(key);
				changed = true;
			}
		}

		if (changed) {
			this.dirty = true;
			this.stablePrefixDirty = true;
			this.lastUpdated = Date.now();
			this.scheduleSave();
		}
	}

	/** 供 Vault 事件监听调用：增量更新单篇笔记 */
	async upsertFile(file: TAbstractFile): Promise<void> {
		if (!(file instanceof TFile) || file.extension !== "md") return;
		if (this.records.size >= MAX_TOTAL_NOTES && !this.records.has(file.path)) return;
		try {
			const raw = await this.app.vault.cachedRead(file);
			const parsed = parseMarkdownForSag2(file.path, raw);
			this.records.set(file.path, { path: file.path, mtime: file.stat?.mtime ?? Date.now(), ...parsed });
			this.dirty = true;
			this.stablePrefixDirty = true;
			this.lastUpdated = Date.now();
			this.scheduleSave();
			this.notify();
		} catch {
			/* 忽略瞬时读取失败 */
		}
	}

	removePath(path: string): void {
		if (!this.records.delete(path)) return;
		this.dirty = true;
		this.stablePrefixDirty = true;
		this.lastUpdated = Date.now();
		this.scheduleSave();
		this.notify();
	}

	async renameFile(file: TAbstractFile, oldPath: string): Promise<void> {
		this.records.delete(oldPath);
		await this.upsertFile(file);
	}

	private ensureCompiled(): Sag2Index {
		if (!this.dirty && this.compiled) return this.compiled;
		const docs: Sag2Document[] = [];
		// 稳定字典序构建，保证检索与前缀完全确定性
		const sorted = Array.from(this.records.values()).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		for (const rec of sorted) {
			rec.chunks.forEach((chunk, idx) => {
				docs.push({
					id: `${rec.path}#${idx}`,
					path: rec.path,
					title: rec.title,
					heading: chunk.heading,
					keywords: rec.keywords,
					text: chunk.text,
					mtime: rec.mtime,
				});
			});
		}
		this.compiled = indexDocuments(docs);
		this.dirty = false;
		return this.compiled;
	}

	/**
	 * 执行本地 SAG2 离线检索（0 外部 API 消耗）。
	 * 返回经过多跳扩展、DPP 去重与严格字符预算压缩后的高信息密度片段。
	 */
	async search(
		query: string,
		options: {
			limit?: number;
			maxChars?: number;
			perHitChars?: number;
			customVariantsRaw?: string;
		} = {}
	): Promise<Sag2QueryOutcome> {
		const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
		if (!this.ready && !this.records.size) {
			await this.init();
		}
		const index = this.ensureCompiled();
		const limit = Math.max(1, Math.min(12, options.limit ?? 5));
		const maxChars = Math.max(400, Math.min(8000, options.maxChars ?? 2400));
		const perHitChars = Math.max(200, Math.min(1200, options.perHitChars ?? 550));
		const customVariants = options.customVariantsRaw ? parseCustomVariants(options.customVariantsRaw) : undefined;

		const { hits: rawHits, plan } = localSearch(index, query, {
			limit: limit * 2,
			candidates: 60,
			customVariants,
		});

		const hits: Sag2Hit[] = [];
		const perNoteCount = new Map<string, number>();
		const touchedNoteChars = new Map<string, number>();
		let remaining = maxChars;
		let returnedChars = 0;

		for (const doc of rawHits) {
			// 同一篇笔记最多取 2 个互补章节，避免单一长文霸占预算
			const noteUsed = perNoteCount.get(doc.path) ?? 0;
			if (noteUsed >= 2) continue;
			const budget = Math.min(perHitChars, remaining);
			if (budget < 120) break;
			const excerpt = excerptToBudget(doc, plan, budget);
			if (!excerpt) continue;

			const rec = this.records.get(doc.path);
			const noteChars = rec?.charCount ?? doc.text.length;
			touchedNoteChars.set(doc.path, noteChars);
			perNoteCount.set(doc.path, noteUsed + 1);

			hits.push({
				id: doc.id,
				path: doc.path,
				title: doc.title,
				heading: doc.heading || doc.title,
				excerpt,
				score: doc.score,
				noteChars,
			});
			remaining -= excerpt.length;
			returnedChars += excerpt.length;
			if (hits.length >= limit) break;
		}

		let rawNoteTotal = 0;
		for (const chars of touchedNoteChars.values()) rawNoteTotal += chars;
		const savedChars = Math.max(0, rawNoteTotal - returnedChars);
		this.queriesRun += 1;
		this.totalSavedChars += savedChars;

		const elapsedMs = Math.max(0.2, (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0);
		return {
			hits,
			expandedPairs: plan.expandedPairs,
			elapsedMs: Number(elapsedMs.toFixed(1)),
			savedChars,
			returnedChars,
		};
	}

	/**
	 * 生成稳定、按字典序固定的「仓库知识地图前缀」。
	 * 刻意不放时间戳和易变数字，只在目录结构/MOC/笔记集合变动时更新，
	 * 让 DeepSeek 官方 Prefix Cache 在多轮会话与多次任务中持续命中低价缓存。
	 */
	buildStableVaultMapPrefix(maxFolders = 16, maxMocs = 10): string {
		if (!this.stablePrefixDirty && this.stablePrefixCache) return this.stablePrefixCache;
		if (!this.records.size) {
			this.stablePrefixCache = "";
			this.stablePrefixDirty = false;
			return "";
		}
		const folderCounts = new Map<string, number>();
		const mocs: string[] = [];
		const sorted = Array.from(this.records.values()).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		for (const rec of sorted) {
			const topFolder = rec.folder ? rec.folder.split("/")[0] : "(根目录)";
			folderCounts.set(topFolder, (folderCounts.get(topFolder) ?? 0) + 1);
			if (mocs.length < maxMocs && /(?:^|\/|\s)moc(?:\.md|\s|$)/i.test(rec.path)) {
				mocs.push(rec.path);
			}
		}
		const folders = Array.from(folderCounts.entries())
			.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
			.slice(0, maxFolders)
			.map(([name, cnt]) => `${name}(${cnt})`);

		const lines = [
			"【SAG2 仓库稳定地图（用于提高缓存命中与精准调度，优先调用 rag_search_vault 获取高密度片段）】",
			`目录分布：${folders.join("、")}`,
		];
		if (mocs.length) lines.push(`核心索引(MOC)：${mocs.join("、")}`);
		this.stablePrefixCache = lines.join("\n");
		this.stablePrefixDirty = false;
		return this.stablePrefixCache;
	}

	dispose(): void {
		if (this.saveTimer !== null && typeof window !== "undefined") {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		void this.persistNow();
		this.listeners.clear();
	}
}

/** 将 SAG2 检索结果格式化为高密度、省 Token 的工具回灌文本 */
export function formatSag2Hits(outcome: Sag2QueryOutcome): string {
	if (!outcome.hits.length) return "（SAG2 本地索引未找到匹配片段，可换关键词或用 list_folder 浏览）";
	const head: string[] = [];
	if (outcome.expandedPairs.length) {
		head.push(`简称展开：${outcome.expandedPairs.map(([k, v]) => `${k}→${v}`).join("、")}`);
	}
	head.push(`本地 SAG2 命中 ${outcome.hits.length} 段（已用 DPP 去重，约省 ${outcome.savedChars} 字整篇读取）：`);
	const body = outcome.hits.map(
		(h, i) => `[${i + 1}] ${h.path}｜章节：${h.heading}（相关度 ${h.score.toFixed(2)}）\n${h.excerpt}`
	);
	return `${head.join("\n")}\n\n${body.join("\n\n")}`;
}

/** 供 agent.ts 无依赖获取挂在 App 弱引用表上的 SAG2 索引 */
const vaultIndexMap = new WeakMap<App, VaultSag2Index>();

export function registerVaultSag2Index(app: App, index: VaultSag2Index): void {
	vaultIndexMap.set(app, index);
}

export function getVaultSag2Index(app: App): VaultSag2Index | undefined {
	return vaultIndexMap.get(app);
}
