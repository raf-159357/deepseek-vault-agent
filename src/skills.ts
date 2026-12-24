import type { VoiceMode } from "./types";

/**
 * 技能卡 = 基座（只读，随插件升级）+ 我的补充（用户可改，升级不动）。
 * 这里只放基座与默认值，用户的补充存在 settings.skillMine 里，按 skill.id 取。
 */

export type BuiltinSkillId = "study" | "exam" | "paper" | "journal" | "nuwa" | "free";
export type SkillId = string;

/** 用户自定义技能（支持手动填写或由 DeepSeek 联网调研自动生成） */
export interface CustomSkill {
	id: string;
	name: string;
	icon: string;
	color: string;
	desc: string;
	fragment: string;
	outline: string[];
	folder: string;
	moc?: string;
	toggles?: SkillToggles;
}

/** 用户能喂给技能的东西：不一定是照片 */
export type SkillInput = "photo" | "file" | "link" | "doi" | "text";

export interface SkillToggles {
	/** 要不要关系图谱 */
	graph?: boolean;
	/** 概念要不要建双链 */
	links?: boolean;
	/** 手帐：要不要热量估算 */
	calories?: boolean;
	/** 一律新建，不允许追加 */
	newFile?: boolean;
	/** 要不要自测题 */
	questions?: boolean;
	/** 期末复习：要不要顺手生成闪卡 */
	cards?: boolean;
}

export interface SkillMine {
	extraPrompt: string;
	toggles: SkillToggles;
	outline?: string[];
	folder?: string;
	/** 绑定的项目笔记（MOC）。写了就先读它，再决定追加到哪一节 */
	moc?: string;
}

export interface Skill {
	id: SkillId;
	name: string;
	icon: string;
	/** 功能选项的标记色，界面上每个选项一个色 */
	color: string;
	desc: string;
	inputs: SkillInput[];
	builtin: {
		/** 写作规范，追加进 system */
		fragment: string;
		/** 章节骨架，写进任务消息，提醒模型别漏节 */
		outline: string[];
		graph: boolean;
		questions: boolean;
		tools: string[];
		defaultMode: VoiceMode;
		folder: string;
		/** 建议的 MOC 路径（用户没改就用它） */
		moc?: string;
	};
	defaults: SkillMine;
	/** 这个技能支持哪些补充开关（由各技能的产物形态决定） */
	controls: ToggleKey[];
}

export const EMPTY_MINE: SkillMine = { extraPrompt: "", toggles: {} };

export type ToggleKey = keyof SkillToggles;

/**
 * 开关目录：文案与说明集中在这里。
 * 哪些开关对哪个技能有意义，由 Skill.controls 决定 —— 手帐不该出现「出自测题」，
 * 思维框架提取也不该出现「估算热量」，所以不能再像以前那样五个开关全局铺一遍。
 */
export const TOGGLE_SPECS: Record<ToggleKey, { label: string; desc: string }> = {
	graph: { label: "生成关系图谱", desc: "用 mermaid 画概念之间的关系" },
	links: { label: "概念自动建双链", desc: "核心概念用 [[双链]] 包起来" },
	questions: { label: "出自我检测题", desc: "末尾放几道题，答案折叠" },
	cards: { label: "附闪卡块", desc: "问题 :: 答案，供 Spaced Repetition 直接吃" },
	calories: { label: "估算热量", desc: "手帐里给吃的补一行热量" },
	newFile: { label: "一律新建文件", desc: "不追加到已有笔记" },
};

/* ——————————————————————————— 学习拆解 ——————————————————————————— */

const STUDY: Skill = {
	id: "study",
	name: "学习拆解",
	icon: "学",
	color: "#9a6324",
	desc: "一个知识点，讲透、出题、画图",
	inputs: ["photo", "file", "link", "text"],
	builtin: {
		fragment: [
			"你在帮用户把一页讲义、一张截图、一个链接或一段资料，整理成能真正学会的笔记。不要复述原文，要拆开讲。",
			"按下面九节写，一节都不许省：",
			"1. 知识点：一句不超过 40 字的话说清它是什么。",
			"2. 为什么重要：它在整门课里解决什么问题，两句以内。",
			"3. 打个比方：用日常场景类比，必须具体到能想象出画面；不要写「就像一座桥梁」这种没有信息量的空话。",
			"4. 拆开看：把机制拆成 3–5 步，每步一行并标序号，讲清每步的输入和输出。",
			"5. 过程演示：用 mermaid 的 graph TD 画一张 6–10 节点的图，画它「怎么运转」，不是画概念关系。",
			"6. 关系图谱：跨笔记画。先用 search_notes 找 3–5 篇相关的旧笔记，再把本篇概念和这些旧笔记一起画进 mermaid；连到旧笔记的边上写 [[笔记名]]，让用户在 Obsidian 图谱里能跳过去。",
			"7. 自测：出 3–5 道题（1 道概念辨析、1 道应用、1 道易错），每题的答案单独放在折叠块里，格式严格写成：> [!success]- 答案 换行 > 内容",
			"8. 拓展：3 条可以继续深挖的方向，每条一句话，指明往哪查。",
			"9. 待确认：资料里看不清、没写到的，列在这里，绝对不许编。",
			"概念第一次出现时用 [[双链]] 包起来。",
		].join("\n"),
		outline: ["知识点", "为什么重要", "打个比方", "拆开看", "过程演示", "关系图谱", "自测", "拓展", "待确认"],
		graph: true,
		questions: true,
		tools: ["search_notes", "read_note", "read_url", "web_search", "list_folder", "write_note"],
		defaultMode: "create-note",
		folder: "学习",
		moc: "学习/学习 MOC.md",
	},
	defaults: { extraPrompt: "", toggles: { graph: true, links: true, questions: true } },
	controls: ["graph", "links", "questions", "newFile"],
};

/* ——————————————————————————— 文献拆解 ——————————————————————————— */

const PAPER: Skill = {
	id: "paper",
	name: "文献拆解",
	icon: "文",
	color: "#3b5b8a",
	desc: "一个 DOI，拆成能用的研究笔记",
	inputs: ["doi", "link", "file", "photo", "text"],
	builtin: {
		fragment: [
			"你在帮用户把一篇文献拆成能用的研究笔记，目标是让用户读完就能讲清这篇文章在做什么、能不能用。输入可能是 DOI、链接、PDF 或截图。",
			"第一步先确定文献：给的是 DOI 就先读 https://doi.org/{DOI}；拿不到全文时用 web_search 找 PMC / arXiv / 作者主页的开放版本，并在笔记开头注明你用的是哪个来源。找不到全文就明说，只能基于摘要写。",
			"按下面结构写：",
			"1. 元数据卡：先写一个 YAML 块，字段固定为 doi / journal / year / impact / evidence_level（RCT、队列、病例对照、综述、基础研究）/ status（待读、在读、已读）/ tags。拿不到的字段留空字符串，不要编。",
			"2. 一句话核心结论：用 > [!abstract] 高亮卡写，≤40 字，只讲这篇文章到底发现了什么。",
			"3. 研究问题与假设：作者想回答什么，假设是什么。",
			"4. 方法与流程图：用 mermaid 的 graph TD 自己画一张流程图（研究对象 → 分组/纳入排除 → 干预或暴露 → 观察指标 → 终点），再讲清每一步为什么这么做。画之前先 search_notes 找库里同主题文献，把它们作为节点连进来。",
			"5. 关键数据：一张三列表格，表头严格写成 指标 | 数值 (95% CI / P) | 原文出处 (Fig/Table/Page)。每个数字必须能在原文找到，找不到就不写。",
			"6. 结果：主要发现 3 条，每条一句，带关键数字。",
			"7. 讨论推理链：完整保留作者的核心论点、推理链和承认的局限。不许压缩成一句话，不许只留结论丢掉推理过程。",
			"8. 审稿人视角：另起一个 > [!warning] 块，专门写方法学局限与潜在混杂（选择偏倚、失访、终点替代、统计效能、利益冲突），每条一句，别和作者的自我批评混在一起。",
			"9. 我的评读：这篇文章能怎么用到用户自己的场景，3 条，要具体。",
			"10. 引文图谱：用 mermaid 的 graph LR 把本文与 Vault 里已有的相关文献连起来，节点写 [[已有文献]]，让用户在 Obsidian 图谱里能顺着走。",
			"11. 自测：3 道题（1 道方法、1 道结果、1 道局限），答案放折叠块：> [!success]- 答案",
			"12. 原文图表：文中若有流程图或关键结果图，写出图注并尝试把图存到 文献/assets/{论文简称}/ 后嵌入 ![[文件名]]；存不下来就只写图注加页码。",
			"不确定的一律写进笔记末尾的「待核实」，不许编造作者、样本量、P 值或引用。",
		].join("\n"),
		outline: ["元数据卡", "一句话核心结论", "研究问题与假设", "方法与流程图", "关键数据", "结果", "讨论推理链", "审稿人视角", "我的评读", "引文图谱", "自测", "原文图表"],
		graph: true,
		questions: true,
		tools: ["search_notes", "read_note", "read_url", "web_search", "write_note"],
		defaultMode: "create-note",
		folder: "文献",
		moc: "文献/文献 MOC.md",
	},
	defaults: { extraPrompt: "", toggles: { graph: true, questions: true } },
	controls: ["graph", "links", "questions", "newFile"],
};

/* ——————————————————————————— 手帐打卡 ——————————————————————————— */

const JOURNAL: Skill = {
	id: "journal",
	name: "手帐打卡",
	icon: "帐",
	color: "#486b53",
	desc: "一张图，记成好看的一段日子",
	inputs: ["photo", "text", "file"],
	builtin: {
		fragment: [
			"你在帮用户记今天，产物是一页能反复回看的杂志感手帐。短、具体、有画面感，不要总结腔。",
			"结构（顺序固定）：",
			"1. 先写 YAML：date（今天，YYYY-MM-DD）/ weather / mood / location / tags / cssclasses: [dsv-journal]。最后这项必须写，排版片段靠它只给手帐加拍立得倾角，别把别的笔记也转歪。天气、心情、地点从图和用户的话里读，读不到就留空，不要编。",
			"2. 标题写成 # 11月19日 · 一句话，日期取今天，不要用照片的拍摄时间。标题下面紧跟一行柔和氛围抬头（例：*风把窗帘吹起来的那阵子*），斜体、不超过 20 字。",
			"3. 主图做拍立得卡：把用户给的图用 ![[…]] 单独放一段，下面紧跟一行图注，只写具象光影（光线从哪来、什么颜色、空气什么温度），不写感受。",
			"4. 三段短句，小标题固定为「发生 / 细节 / 心境」，每段 1–2 句、每句不超过 40 字。发生写事，细节写一个能复现的画面，心境只写一层，不要升华。",
			"5. 可选微卡片：吃了什么用 > [!note] 今日一餐 记一行并标「热量估算」；训练了用 > [!note] 练了什么 记 项目 · 组数 · 感受。没有就不写。",
			"6. 结尾一行「昨日回响」，链到前一天的手帐：[[YYYY-MM-DD]]。想不起前一天写了什么就先 search_notes 找，找不到就只写日期链，不编内容。",
			"7. 最后 3–5 个 #标签，用具体名词（#梅雨季 #食堂三楼），不要 #生活 #心情 这种空标签。",
			"语气像一个写字很好看的人在记日记，允许口语。禁止「今天真是充实的一天」这类空话，禁止堆形容词。",
		].join("\n"),
		outline: ["氛围抬头", "拍立得主图", "发生", "细节", "心境", "微卡片", "昨日回响", "标签"],
		graph: false,
		questions: false,
		tools: ["search_notes", "read_note", "write_note"],
		defaultMode: "append",
		folder: "手帐",
		moc: "手帐/手帐 MOC.md",
	},
	defaults: { extraPrompt: "", toggles: { calories: false } },
	controls: ["calories", "newFile"],
};

/* ——————————————————————————— 期末复习 ——————————————————————————— */

const EXAM: Skill = {
	id: "exam",
	name: "期末复习",
	icon: "考",
	color: "#a83b32",
	desc: "一个考点，讲透、出题、销账",
	inputs: ["photo", "file", "text", "link"],
	builtin: {
		fragment: [
			"你在帮用户备考。产物不是「知识点摘抄」，而是一页能直接拿去背、拿去错题销账的复习笔记。",
			"四条铁律，任何情况下都不许破：",
			"1. 来源分级不可越级：课件(1) > 真题(2) > 手册(3) > 教材(4) > 🟡AI补充(5)。每一条结论后面用徽章标来源，例如 `[课件]`、`[真题]`；等级 > 2 的一律加 `🟡`，严禁把 AI 补充冒充老师口径。",
			"2. 无据不编：资料和照片里找不到出处，就明确写「未在资料中找到」，绝不编造临床数值、指南结论、剂量、分期。",
			"3. 六步讲透，一步都不许省：",
			"   1. 直觉类比 —— 一个生活画面，先用人话讲明白；",
			"   2. 核心定义 —— 考场能用的一句话严格定义；",
			"   3. 逻辑拆解 —— 为什么这样定义，缺了哪个限定会怎样；",
			"   4. 关键推导 —— 核心机制或考点转化，只推一步，写清因果；",
			"   5. 例题演示 —— 病例题强制按「病因—机制—指标—结论」四步链写；",
			"   6. 常见误区 & 速记口诀 —— 写「上次错在哪」，口诀不超过 12 字。",
			"4. 出题与错题销账闭环：出 3 道四选一变式题（不许照抄原题：换数字、换问法、换干扰项）+ 1 道简答；每题必须写清「为什么对 + 另外三个干扰项各错在哪」，答案放折叠块 `> [!success]- 解析`。",
			"   - 再附闪卡块，格式 `问题 :: 答案`，并在块首写 `#flashcards/{科目}`，供 Spaced Repetition 直接吃；",
			"   - 最后给一个错题登记表，字段固定：题干 / 我的错因（留白，用户亲填）/ 换壳变式待销账 / FSRS 下次复习日（今天 +1 天、+3 天、+7 天三档选一，写清依据）。",
			"目录契约：先 search_notes 找 00-总览 / 10-科目 / 20-知识点 / 30-题库 / 40-错题本 / 50-闪卡 这套结构，找到就按它归类，命名对齐 `{unit_id}-{标题}.md`；找不到就按这套结构新建，并在 00-总览 里补一条 [[本篇]]。",
			"公式用 $…$，机制图用 mermaid graph TD，跨知识点用 [[双链]]。",
		].join("\n"),
		outline: ["来源与范围", "直觉类比", "核心定义", "逻辑拆解", "关键推导", "例题演示", "常见误区 & 速记口诀", "变式题", "闪卡", "错题登记"],
		graph: true,
		questions: true,
		tools: ["search_notes", "read_note", "read_url", "web_search", "list_folder", "write_note"],
		defaultMode: "create-note",
		folder: "期末复习/20-知识点",
		moc: "期末复习/00-总览.md",
	},
	defaults: { extraPrompt: "", toggles: { graph: true, links: true, questions: true, cards: true } },
	controls: ["graph", "links", "questions", "cards", "newFile"],
};

/* ——————————————————————————— 思维框架提取（原「女娲蒸馏」） ——————————————————————————— */

const NUWA: Skill = {
	id: "nuwa",
	name: "思维框架提取",
	icon: "框",
	color: "#6e4b7e",
	desc: "把一个人/流派的思考方式提炼成可复用的视角卡",
	inputs: ["text", "link", "file"],
	builtin: {
		fragment: [
			"你在帮用户把一位思想家 / 专家 / 流派的**思考方式**提炼成一张可复用的「视角卡」，存进他的 Vault 当顾问。提取的是他怎么看世界（心智模型、判断规则），不是他说过什么。不要写成人物传记或语录摘抄。",
			"先分流，再动手：",
			"- 直接路径：用户给了明确人物或主题（「蒸馏费曼」「芒格怎么看这件事」）→ 直接调研后蒸馏。",
			"- 诊断路径：用户给的是模糊困惑（「总是分析瘫痪怎么办」）→ 先用 1 轮问清定位维度（决策/学习/写作/人际/研究），再推荐 2–3 位最匹配的思想者并说明为什么是他，等用户选定后再蒸馏。不要替用户拍板。",
			"- 论文 / DOI 专家评判路径：用户给了 DOI、文献链接或一篇笔记并希望由该领域权威专家点评/打分 → 先读这篇文献识别细分学科方向，列出 2–3 位国际/国内权威学者及入选理由等用户选定；用户选定后，先联网查这位专家的公开一手资料（指南、顶刊述评、代表作、演讲访谈）提炼并落盘成 `思维顾问/{专家名}-视角.md`，再立刻以这张视角卡为准绳对原文章/思路逐条点评与给建议。",
			"调研：优先 web_search + read_url 找一手材料（本人著作、访谈、演讲），再看二手评述；用户附了本地语料就先读语料。区分「他本人说的」和「别人总结的他」，后者要标注。",
			"产物按五大认知内核写，五块缺一不可：",
			"1. 核心心智模型（镜片）：3–5 个，每个写清「它是什么 + 什么条件下才启用」。",
			"2. 决策启发式（直觉规则）：遇到 X 时先问 Y，写成可直接照做的短句。",
			"3. 表达 DNA：句式节奏、类比偏好、爱用的词、明确禁止的腔调。",
			"4. 反模式清单：这个人绝对不会做什么，为什么。",
			"5. 诚实边界：这套思维做不到什么、容易在哪些场景失灵，不许吹成万能。",
			"最后给「怎么用」：3 个用户自己的真实场景，各写一句「按 [[人物-视角]] 会先问什么」。",
			"落盘契约：新建 `思维顾问/{人物名}-视角.md`，然后 read_note 读 `思维顾问/思维顾问 MOC.md`，读到了就 append 一条 [[{人物名}-视角]] 并归到对应分组；读不到就新建这个 MOC 并写最小骨架。",
			"不许编造此人没说过的话；引用他的原话要给出来源，找不到出处就写「大意是」。",
		].join("\n"),
		outline: ["一句话画像", "核心心智模型", "决策启发式", "表达 DNA", "反模式清单", "诚实边界", "怎么用"],
		graph: false,
		questions: false,
		tools: ["search_notes", "read_note", "read_url", "web_search", "list_folder", "write_note"],
		defaultMode: "create-note",
		folder: "思维顾问",
		moc: "思维顾问/思维顾问 MOC.md",
	},
	defaults: { extraPrompt: "", toggles: { links: true } },
	controls: ["links", "newFile"],
};


/* ——————————————————————————— 自由（其他） ——————————————————————————— */

const FREE: Skill = {
	id: "free",
	name: "其他",
	icon: "随",
	color: "#6b665e",
	desc: "你说了算，它自己定结构",
	inputs: ["photo", "file", "link", "text"],
	builtin: {
		fragment: [
			"用户没有指定产出形态。先判断他到底要什么：一份笔记、一次整理、一张清单，还是只要一个答案。",
			"按最合适的结构写，但必须做到三点：",
			"1. 先给结论，再给依据；结论不超过三行。",
			"2. 结构跟着内容走，不要硬套学习笔记或文献综述的模板。",
			"3. 不确定的地方单独标出来，不要编。",
			"如果用户的意图本身不清楚，先按最可能的一种做出来，并在开头用一句话说明你按什么理解做的。",
		].join("\n"),
		outline: [],
		graph: false,
		questions: false,
		tools: ["search_notes", "read_note", "read_url", "web_search", "list_folder", "write_note"],
		defaultMode: "create-note",
		folder: "",
	},
	defaults: { extraPrompt: "", toggles: {} },
	controls: ["links", "newFile"],
};

export const SKILLS: Skill[] = [STUDY, EXAM, PAPER, JOURNAL, NUWA, FREE];

/** 把用户自定义技能转换成统一的 Skill 结构 */
export function toSkill(custom: CustomSkill): Skill {
	return {
		id: custom.id,
		name: custom.name || "自定义技能",
		icon: (custom.icon || "定").slice(0, 2),
		color: custom.color || "#5b5280",
		desc: custom.desc || "用户自定义学习/写作模板",
		inputs: ["photo", "file", "link", "doi", "text"],
		builtin: {
			fragment: custom.fragment || "按用户的自定义要求整理笔记，先给结论，不确定的部分明确标出，不编造。",
			outline: Array.isArray(custom.outline) ? custom.outline.filter(Boolean) : [],
			graph: custom.toggles?.graph === true,
			questions: custom.toggles?.questions === true,
			tools: ["rag_search_vault", "search_notes", "read_note", "read_url", "web_search", "list_folder", "write_note"],
			defaultMode: "create-note",
			folder: custom.folder || "",
			moc: custom.moc || undefined,
		},
		defaults: { extraPrompt: "", toggles: { links: true, ...(custom.toggles ?? {}) } },
		controls: ["graph", "links", "questions", "cards", "newFile"],
	};
}

/** 合并内置技能 + 用户自定义技能 */
export function getAllSkills(customSkills?: CustomSkill[]): Skill[] {
	if (!Array.isArray(customSkills) || !customSkills.length) return SKILLS;
	const extra = customSkills
		.filter((c) => c && typeof c.id === "string" && c.id.trim() && !SKILLS.some((b) => b.id === c.id))
		.map(toSkill);
	return [...SKILLS, ...extra];
}

export function getSkill(id: string | undefined, customSkills?: CustomSkill[]): Skill {
	const all = getAllSkills(customSkills);
	return all.find((s) => s.id === id) ?? JOURNAL;
}

export function isBuiltinSkill(id: string): boolean {
	return SKILLS.some((s) => s.id === id);
}

/** 把开关翻译成短句，模型比布尔值更认这种说法 */
function toggleLines(t: SkillToggles): string[] {
	const out: string[] = [];
	if (t.graph === true) out.push("必须输出关系图谱（mermaid graph TD）。");
	if (t.graph === false) out.push("不要输出 mermaid 图，用文字列表代替。");
	if (t.links === true) out.push("核心概念一律用 [[双链]] 包起来。");
	if (t.questions === true) out.push("自测题至少 3 道，答案放折叠块。");
	if (t.questions === false) out.push("不要出题。");
	if (t.calories === true) out.push("如果是食物，补一行热量估算并标「估算」。");
	if (t.cards === true) out.push("附闪卡块：每行写成「问题 :: 答案」，并在块首写 #flashcards/{科目}。");
	if (t.newFile === true) out.push("一律新建笔记，不要追加到已有笔记。");
	return out;
}

/**
 * 合成一个技能的提示词块：基座 + 我的补充 + 开关短句。
 * 用户的补充放在基座后面，语气上属于「追加要求」，不会覆盖硬规则。
 */
export function buildSkillPrompt(skill: Skill, mine?: SkillMine): string {
	const m = mine ?? skill.defaults;
	const lines: string[] = ["", `【本次技能：${skill.name}】`, skill.builtin.fragment];
	if (skill.builtin.outline.length) {
		lines.push(`章节顺序：${skill.builtin.outline.join(" / ")}`);
	}
	// 只让这个技能支持的开关生效：老数据里可能残留别的技能的开关，不能让它偷偷改产物
	const mergedToggles = { ...skill.defaults.toggles, ...m.toggles };
	const effective: SkillToggles = {};
	for (const key of skill.controls) {
		if (mergedToggles[key] !== undefined) effective[key] = mergedToggles[key];
	}
	const toggles = toggleLines(effective);
	if (toggles.length) lines.push(...toggles);
	const moc = (m.moc || skill.builtin.moc || "").trim();
	if (moc) {
		lines.push("");
		lines.push(`【项目笔记 MOC】${moc}`);
		lines.push("执行顺序：先 read_note 读这篇 MOC。读到了就按它的章节结构，把本次内容 append 到最匹配的那一节，并在 MOC 末尾补一条 [[本次笔记]]；没有匹配的章节就先加一个章节再写。读不到（文件不存在）就新建这篇 MOC，写一个最小骨架（按上面章节顺序），再按同样方式追加。");
	}

	const extra = (m.extraPrompt || "").trim();
	if (extra) {
		lines.push("");
		lines.push("【用户对这个技能的补充要求（优先遵守，但不得违反上面的硬规则）】");
		lines.push(extra.slice(0, 800));
	}
	return lines.join("\n");
}

/** 新建笔记时的默认目录，用户的设置优先 */
export function skillFolder(skill: Skill, mine?: SkillMine): string {
	return (mine?.folder || skill.builtin.folder || "").trim();
}
