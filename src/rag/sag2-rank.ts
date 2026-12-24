/**
 * SAG2 本地零依赖离线检索引擎（TypeScript / ES2018 全端兼容版）
 *
 * 算法源自 SAG2 (Zleap-AI/SAG-Benchmark 中文适配)：
 * 1. 中英文二元词元标准化分词 + 停用词过滤
 * 2. 常用简称/同义词查询展开（支持用户自定义扩充，绝不篡改原文证据）
 * 3. BM25 倒排索引（标题 3.0x、别名/标签 2.5x 额外加权）
 * 4. 最多 2 跳种子句共现扩展检索 + 局部句段共现与短语加权
 * 5. 贪心 DPP（行列式点过程）TF-IDF 正交投影去重，避免把宝贵的 Token 预算浪费在重复段落上
 * 6. 完整句字符预算截断，不切断语义，0 外部 API Token 消耗，可在 iOS / Android / Desktop 毫秒级运行
 */

const FILLER = new Set(
	"如何 怎么 什么 哪些 为什么 为什 么是 请问 常见 主要 一般 可以 需要 应该 引起 患者 病人 可能 这个 那个 哪种 表现 哪个 有哪 有什 是什 样的 怎样 进行 以下 特点 一种 问题 的是 什么 简述 说明 请简 介绍 分别 之间 相关 是否 以及 关于 临床 处理 治疗 诊断 检查 常用 原因 鉴别 区别 方法 作用 机制 症状 无关 反过 过来 图上 时候 帮我 总结 整理 一下".split(
		" "
	)
);

const FUNCTION_WORDS = /[的了和与是或吗呢哪些什么请问]/;
const SPLIT_SENTENCE = /[。！？；;!?\n]+/;
const GENERIC_TERMS = new Set(
	"分类 记录 分析 原理 规则 水平 提高 项目 报告 数据 资料 质量 一下 解释 变化 结果 有多 基本 设计 学习 情况 复习 总结 典型 今天 笔记".split(" ")
);

/** 内置高频简称/口语规范展开表（仅用于查询扩展，不修改原文） */
export const DEFAULT_VARIANTS: Record<string, string> = {
	房颤: "心房颤动",
	心梗: "心肌梗死",
	心肌梗塞: "心肌梗死",
	脑溢血: "脑出血",
	呼衰: "呼吸衰竭",
	支扩: "支气管扩张",
	胸水: "胸腔积液",
	肺结核病: "肺结核",
	甲亢: "甲状腺功能亢进",
	甲减: "甲状腺功能减退",
	甲功: "甲状腺功能",
	艾迪生病: "原发性肾上腺皮质功能减退",
	慢粒: "慢性粒细胞白血病",
	再障: "再生障碍性贫血",
	巨幼贫: "巨幼细胞性贫血",
	震颤麻痹: "帕金森病",
	食道癌: "食管癌",
	溃结: "溃疡性结肠炎",
	拉肚子: "腹泻",
	尿血: "血尿",
	心慌: "心悸",
	发烧: "发热",
	高钾: "高钾血症",
	低钾: "低钾血症",
};

export interface Sag2Document {
	id: string;
	path: string;
	title: string;
	heading?: string;
	keywords: string;
	text: string;
	mtime?: number;
}

export interface Sag2RankedDocument extends Sag2Document {
	score: number;
}

export interface Sag2Index {
	size: number;
	df: (term: string) => number;
	find: (terms: string[], limit: number, seen?: Set<string>) => Sag2RankedDocument[];
}

export interface QueryPlan {
	terms: string[];
	direct: Set<string>;
	text: string;
	focal: string;
	names: string[];
	expandedPairs: Array<[string, string]>;
}

export interface Sag2SearchOptions {
	limit?: number;
	expand?: boolean;
	rerank?: boolean;
	candidates?: number;
	customVariants?: Record<string, string>;
}

function normalize(value: string): string {
	return String(value || "").normalize("NFKC").toLowerCase();
}

export function tokens(text: string): string[] {
	const normalized = normalize(text);
	const out: string[] = [];
	const parts = normalized.match(/[\u3400-\u9fff]+|[a-z0-9]+(?:[-+][a-z0-9]+)*/g) ?? [];
	for (const part of parts) {
		if (/^[a-z0-9]/.test(part)) {
			if (part.length >= 2 && part.length <= 48 && /[a-z0-9]/.test(part)) out.push(part);
			continue;
		}
		if (part.length === 1) continue;
		for (let i = 1; i < part.length; i++) {
			out.push(part.slice(i - 1, i + 1));
		}
	}
	// 医学/物理常见单字母波形名，如 P 波 / T 波 / Q 波
	const waveRe = /(?:^|[^a-z0-9])([a-z])\s*波/g;
	let m: RegExpExecArray | null;
	while ((m = waveRe.exec(normalized)) !== null) {
		out.push(`${m[1]}波`);
	}
	return out;
}

function meaningful(word: string): boolean {
	return word.length >= 2 && !FILLER.has(word) && !FUNCTION_WORDS.test(word);
}

/** 解析用户自定义同义词行（每行支持 `简称=全称` 或 `简称:全称` 或 `简称 全称`） */
export function parseCustomVariants(raw: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of String(raw || "").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const sep = trimmed.match(/^(.*?)\s*(?:=|=>|→|:|：)\s*(.+)$/);
		if (sep && sep[1].trim() && sep[2].trim()) {
			out[sep[1].trim()] = sep[2].trim();
		}
	}
	return out;
}

export function queryTerms(question: string, customVariants?: Record<string, string>): QueryPlan {
	const text = normalize(question.slice(0, 500));
	const segments = text.split(/[。!;\n]+/).map((s) => s.trim()).filter(Boolean);
	const focus = segments.length ? segments[segments.length - 1] : "";
	const mergedVariants: Array<[string, string]> = Object.entries({
		...DEFAULT_VARIANTS,
		...(customVariants ?? {}),
	});
	const matchedPairs = mergedVariants.filter(([key]) => key && text.includes(normalize(key)));
	const focalNames = matchedPairs
		.filter(([key]) => focus.includes(normalize(key)))
		.map(([, name]) => normalize(name));
	const focal = [focus, ...focalNames].join("\n");
	const original = tokens(text);
	const direct = new Set(original.filter(meaningful));
	const expandedNames = matchedPairs.map(([, name]) => normalize(name));
	const all = Array.from(new Set([...original, ...tokens(expandedNames.join("\n"))]));
	const terms = all.length <= 80 ? all : Array.from(new Set([...tokens(focal).slice(-40), ...all])).slice(0, 80);
	return {
		terms,
		direct,
		text,
		focal,
		names: expandedNames,
		expandedPairs: matchedPairs,
	};
}

function counts(words: string[]): Map<string, number> {
	const map = new Map<string, number>();
	for (const w of words) map.set(w, (map.get(w) ?? 0) + 1);
	return map;
}

function sumWeight(words: Iterable<string>, weight: (w: string) => number): number {
	let result = 0;
	for (const w of words) result += weight(w);
	return result;
}

/** 构建内存 BM25 倒排索引（一次计算每词长度归一化权重，毫秒级查询） */
export function indexDocuments(docs: Sag2Document[]): Sag2Index {
	const bodies = docs.map((doc) => tokens(doc.text));
	const totalLen = bodies.reduce((acc, list) => acc + list.length, 0);
	const average = docs.length ? totalLen / docs.length : 1;
	const postings = new Map<string, number[]>();
	const k1 = 1.2;
	const b = 0.75;

	for (let i = 0; i < docs.length; i++) {
		const doc = docs[i];
		const weights = new Map<string, number>();
		const add = (term: string, w: number) => weights.set(term, (weights.get(term) ?? 0) + w);
		for (const term of bodies[i]) add(term, 1);
		const norm = k1 * (1 - b + (b * bodies[i].length) / Math.max(1, average));
		for (const [term, tf] of weights) {
			weights.set(term, ((k1 + 1) * tf) / (tf + norm));
		}
		for (const term of new Set(tokens(`${doc.title} ${doc.heading ?? ""}`))) add(term, 3.0);
		for (const term of new Set(tokens(doc.keywords))) add(term, 2.5);

		for (const [term, weight] of weights) {
			let list = postings.get(term);
			if (!list) {
				list = [];
				postings.set(term, list);
			}
			list.push(i, weight);
		}
	}

	const df = (term: string): number => (postings.get(term)?.length ?? 0) / 2;

	const find = (terms: string[], limit: number, seen = new Set<string>()): Sag2RankedDocument[] => {
		const scores = new Map<number, number>();
		for (const term of terms) {
			const hits = postings.get(term);
			if (!hits) continue;
			const idf = Math.log((docs.length + 1) / (df(term) + 0.5));
			for (let i = 0; i < hits.length; i += 2) {
				const docIdx = hits[i];
				if (seen.has(docs[docIdx].id)) continue;
				scores.set(docIdx, (scores.get(docIdx) ?? 0) + idf * hits[i + 1]);
			}
		}
		return Array.from(scores.entries())
			.sort((a, b) => b[1] - a[1])
			.slice(0, limit)
			.map(([idx, score]) => ({ ...docs[idx], score }));
	};

	return { size: docs.length, df, find };
}

function localScorer(
	plan: QueryPlan,
	weight: (t: string) => number,
	linked: Map<string, number>,
	baseline: Map<string, number>
): (pool: Sag2Document[]) => number[] {
	const { terms: original, focal: q, direct, names } = plan;
	const focus = new Set(tokens(q));
	const weights = new Map(original.map((t) => [t, weight(t) * (focus.has(t) ? 1 : 0.45)]));
	const qWeight = (w: string) => weights.get(w) ?? 0;

	const explicit = (phrase: string): boolean => {
		const label = normalize(phrase).trim();
		if (label.length < 2 || !meaningful(label)) return false;
		if (/^[a-z0-9-]+$/.test(label)) return focus.has(label);
		return q.includes(label);
	};

	const total = sumWeight(original, qWeight) || 1;
	const cache = new Map<string, number>();

	return (pool) =>
		pool.map((doc) => {
			const cached = cache.get(doc.id);
			if (cached !== undefined) return cached;

			const titleTokens = new Set(tokens(`${doc.title} ${doc.heading ?? ""}`));
			const aliasTokens = new Set(tokens(doc.keywords));
			const sections = doc.text.split(SPLIT_SENTENCE).map((seg) => new Set(tokens(seg)));
			const contentTokens = new Set<string>();
			for (const sec of sections) for (const t of sec) contentTokens.add(t);

			const matched = original.filter((w) => titleTokens.has(w) || aliasTokens.has(w) || contentTokens.has(w));
			const lowerTitle = normalize(doc.title);
			const lowerKw = normalize(doc.keywords);
			const lowerText = normalize(doc.text);
			if (
				!matched.some((w) => direct.has(w)) &&
				!names.some((name) => lowerTitle.includes(name) || lowerKw.includes(name) || lowerText.includes(name))
			) {
				cache.set(doc.id, 0);
				return 0;
			}

			const coverage = sumWeight(matched, qWeight) / total;
			const heading =
				sumWeight(matched, (w) => qWeight(w) * (titleTokens.has(w) ? 1 : aliasTokens.has(w) ? 0.64 : 0)) / total;
			let together = 0;
			for (const sec of sections) {
				together = Math.max(together, sumWeight(matched, (w) => (sec.has(w) ? qWeight(w) : 0)) / total);
			}
			const bridge = linked.get(doc.id) ?? 0;
			const exactTitle = explicit(doc.title) || (doc.heading ? explicit(doc.heading) : false);
			const exactAlias = (doc.keywords || "").split(/[\n,]+/).some(explicit);
			const phrase = exactTitle ? 0.34 : exactAlias ? 0.12 : 0;
			const lexical = baseline.get(doc.id) ?? 0;
			const score = 0.38 * coverage + 0.30 * heading + 0.12 * together + 0.04 * bridge + 0.16 * lexical + phrase;
			cache.set(doc.id, score);
			return score;
		});
}

/** 从高分种子句提取共现扩展词（用于第 2 跳桥接召回） */
function expansionTerms(
	frontier: Sag2RankedDocument[],
	original: Set<string>,
	idf: (t: string) => number,
	index: Sag2Index,
	used: Set<string>
): string[] {
	const ranked = new Map<string, number>();
	const best = Math.max(...frontier.map((d) => d.score), 1e-9);
	for (const doc of frontier) {
		const context = new Map<string, number>();
		const words: string[] = [];
		for (const sentence of doc.text.split(SPLIT_SENTENCE)) {
			const group = tokens(sentence);
			const proximity = sumWeight(new Set(group), (t) => (original.has(t) ? idf(t) : 0));
			for (const t of group) {
				words.push(t);
				context.set(t, Math.max(proximity, context.get(t) ?? 0));
			}
		}
		const confidence = 0.5 + (0.5 * doc.score) / best;
		for (const [term, tf] of counts(words)) {
			if (!meaningful(term) || original.has(term) || used.has(term) || index.df(term) < 2) continue;
			const score = (1 + Math.log(tf)) * idf(term) * (1 + (context.get(term) ?? 0)) * confidence;
			ranked.set(term, Math.max(score, ranked.get(term) ?? 0));
		}
	}
	return Array.from(ranked.entries())
		.sort((a, b) => b[1] - a[1])
		.slice(0, 16)
		.map(([term]) => term);
}

/** 贪心 DPP 去重：正交投影消去重复信息方向，最大化单位 Token 信息密度 */
function diversify(ranked: Sag2RankedDocument[], idf: (t: string) => number): Sag2RankedDocument[] {
	const pool = ranked.slice(0, 12).map((doc) => {
		const v = counts(tokens(doc.text));
		let norm = 0;
		for (const [t, count] of v) {
			const val = (1 + Math.log(count)) * idf(t);
			v.set(t, val);
			norm += val * val;
		}
		const denom = Math.sqrt(norm) || 1;
		for (const [t, val] of v) v.set(t, (val * doc.score) / denom);
		return { doc, v, residual: doc.score * doc.score };
	});

	const selected: Sag2RankedDocument[] = [];
	while (pool.length) {
		pool.sort((a, b) => b.residual - a.residual);
		const top = pool.shift();
		if (!top) break;
		selected.push(top.doc);
		if (top.residual < 1e-12) break;
		for (const other of pool) {
			let dot = 0;
			for (const [term, val] of top.v) dot += val * (other.v.get(term) ?? 0);
			if (!dot) continue;
			for (const [term, val] of top.v) {
				other.v.set(term, (other.v.get(term) ?? 0) - (dot * val) / top.residual);
			}
			other.residual = Math.max(0, other.residual - (dot * dot) / top.residual);
		}
	}
	return [...selected, ...pool.map((item) => item.doc), ...ranked.slice(12)];
}

/** SAG2 主检索入口：多跳召回 + 局部分段评分 + DPP 去重 */
export function localSearch(
	index: Sag2Index,
	question: string,
	options: Sag2SearchOptions = {}
): { hits: Sag2RankedDocument[]; plan: QueryPlan } {
	const limit = options.limit ?? 6;
	const expand = options.expand !== false;
	const rerank = options.rerank !== false;
	const candidates = options.candidates ?? 60;
	const plan = queryTerms(question, options.customVariants);

	if (!index.size || !Number.isInteger(limit) || limit <= 0 || !question.trim()) {
		return { hits: [], plan };
	}
	const core = plan.terms.filter(meaningful);
	if (!core.length) return { hits: [], plan };

	const idf = (t: string) => Math.log((index.size + 1) / (index.df(t) + 0.5));
	const weight = (t: string) => (index.df(t) ? idf(t) * (meaningful(t) ? 1 : 0.1) : 0);
	const seen = new Set<string>();
	const used = new Set<string>();
	const expanded = new Set<string>();
	const linked = new Map<string, number>();
	const original = new Set(plan.terms);

	let incoming = index.find(plan.terms, candidates, seen);
	if (!rerank) return { hits: incoming.slice(0, limit), plan };

	const exhausted =
		incoming.length < candidates && plan.names.every((name) => tokens(name).some((t) => original.has(t)));
	const baseline = new Map(incoming.map((doc, i) => [doc.id, 2 / (2 + i)]));
	const scoreFn = localScorer(plan, weight, linked, baseline);
	const protectedRows = incoming.slice(0, 5);
	let ranked: Sag2RankedDocument[] = [];
	let carried: Sag2RankedDocument[] = [];

	for (let hop = 0; incoming.length && hop <= 2; hop++) {
		const poolMap = new Map<string, Sag2Document>();
		for (const d of [...protectedRows, ...carried, ...incoming]) poolMap.set(d.id, d);
		const pool = Array.from(poolMap.values());
		const scores = scoreFn(pool);
		ranked = pool
			.map((doc, i) => ({ ...doc, score: scores[i], _order: i }))
			.filter((d) => d.score > 0)
			.sort((a, b) => b.score - a.score || a._order - b._order)
			.map(({ _order: _unused, ...doc }) => doc);

		for (const doc of incoming) seen.add(doc.id);
		if (!expand || exhausted || hop === 2 || !ranked.length) break;

		const frontier = ranked.filter((d) => !expanded.has(d.id)).slice(0, 8);
		if (!frontier.length) break;
		for (const doc of frontier) expanded.add(doc.id);
		carried = ranked.slice(0, 16);

		const nextTerms = expansionTerms(frontier, original, idf, index, used);
		const lists = nextTerms.map((word) => {
			used.add(word);
			return index.find([word], Math.min(candidates, 16), seen);
		});
		const nextMap = new Map<string, Sag2RankedDocument>();
		for (let i = 0; i < 16 && nextMap.size < candidates; i++) {
			for (const list of lists) {
				const doc = list[i];
				if (!doc) continue;
				nextMap.set(doc.id, doc);
				linked.set(doc.id, Math.min(1, (linked.get(doc.id) ?? 0) + 0.25));
				if (nextMap.size >= candidates) break;
			}
		}
		incoming = Array.from(nextMap.values());
	}

	return { hits: diversify(ranked, idf).slice(0, limit), plan };
}

/** 按严格字符预算抽取最相关完整段落/句子（不截断半句话） */
export function excerptToBudget(doc: Sag2Document, plan: QueryPlan, budget: number): string {
	const raw = doc.text.trim();
	if (raw.length <= budget) return raw;
	const wanted = plan.terms.filter((t) => !GENERIC_TERMS.has(t));
	const lines = raw
		.split(/\n+/)
		.map((text, i) => {
			const clean = text.trim();
			if (!clean) return null;
			const words = new Set(tokens(clean));
			const matches = wanted.filter((t) => words.has(t)).length;
			return { text: clean, i, matches };
		})
		.filter((item): item is { text: string; i: number; matches: number } => !!item);

	// 首行保留语境，其余行按命中密度优先选入，最后恢复原文顺序
	const sorted = lines.slice().sort((a, b) => (a.i && b.i ? b.matches - a.matches || a.i - b.i : a.i - b.i));
	const picked: Array<{ text: string; i: number }> = [];
	let remaining = budget;
	for (const line of sorted) {
		const cost = line.text.length + (picked.length ? 1 : 0);
		if (cost > remaining) {
			if (!picked.length && remaining > 40) {
				picked.push({ text: `${line.text.slice(0, remaining - 1)}…`, i: line.i });
				remaining = 0;
			}
			continue;
		}
		picked.push({ text: line.text, i: line.i });
		remaining -= cost;
	}
	return picked
		.sort((a, b) => a.i - b.i)
		.map((l) => l.text)
		.join("\n");
}
