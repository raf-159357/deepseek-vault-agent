import { chatCompletionDetailed } from "./deepseek";
import type { DeepSeekVoiceSettings } from "./settings";
import type { CustomSkill } from "./skills";
import { formatHits, webSearch } from "./web";

/**
 * 让 DeepSeek 联网调研用户的学习目标/学科方法，自动构建一张可复用的自定义学习技能卡。
 * 用户确认或微调后即可永久存入设置，成为专属技能模式。
 */
export async function generateCustomSkillWithDeepSeek(
	settings: DeepSeekVoiceSettings,
	goal: string,
	options: { useWebSearch?: boolean; onStatus?: (msg: string) => void } = {}
): Promise<{ skill: CustomSkill; searchUsed: boolean; sourcesNote: string }> {
	const cleanGoal = goal.trim();
	if (!cleanGoal) throw new Error("请先描述你想构建的学习场景或方法需求。");

	let webContext = "";
	let searchUsed = false;
	const canSearch = options.useWebSearch !== false && settings.webSearchEnabled;
	if (canSearch) {
		options.onStatus?.("正在让 DeepSeek 联网调研该领域高效学习法与笔记框架…");
		try {
			const hits = await webSearch(settings, `${cleanGoal} 高效学习方法 笔记结构 复习框架`, 5);
			if (hits.length) {
				searchUsed = true;
				webContext = formatHits(hits).slice(0, 4500);
			}
		} catch {
			/* 联网失败则自动回退到模型内建知识构建，不阻断用户 */
		}
	}

	options.onStatus?.("正在生成专属技能卡结构与写作规范…");
	const sys = [
		"你是 Obsidian 知识库与学习系统架构师。请根据用户描述的学习场景，结合参考调研材料，为其构建一个结构严谨、可直接投入日常使用的 Obsidian AI 技能模板。",
		"严格输出合法 JSON 对象，不要包含 Markdown 代码块之外的多余文字，字段必须如下：",
		"{",
		'  "name": "技能短名（2-6个字，如 执医备考 / 生信精读）",',
		'  "icon": "单个中文汉字徽章（如 医 / 研 / 码）",',
		'  "color": "莫兰迪十六进制主题色（如 #2c7a5b / #3d6cb0 / #8f563b / #5b5280）",',
		'  "desc": "一句话说明用途（16字以内）",',
		'  "folder": "推荐落盘相对目录（如 执医备考 或 生信文献，不含开头斜杠）",',
		'  "moc": "可选总索引笔记路径（如 执医备考/执医 MOC.md，不需要可留空）",',
		'  "outline": ["章节1", "章节2", "章节3", "章节4", "章节5"],',
		'  "fragment": "详细可执行写作规范（200-500字）：明确分段要求、如何做类比/辨析/自测题、优先调用 rag_search_vault 关联旧笔记与 [[双链]]、严禁编造数据",',
		'  "toggles": { "graph": true, "links": true, "questions": true, "cards": false, "newFile": false }',
		"}",
	].join("\n");

	const user = [
		`用户学习目标与定制需求：${cleanGoal}`,
		webContext ? `\n以下为 DeepSeek 联网调研摘要（提炼方法论，不要照抄无关广告）：\n${webContext}` : "",
	]
		.filter(Boolean)
		.join("\n");

	const reply = await chatCompletionDetailed(
		settings,
		[
			{ role: "system", content: sys },
			{ role: "user", content: user },
		],
		{ json: true }
	);

	let parsed: Record<string, unknown>;
	try {
		const raw = reply.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
		parsed = JSON.parse(raw) as Record<string, unknown>;
	} catch {
		throw new Error("DeepSeek 返回的技能结构不是有效 JSON，请稍后重试或简化描述。");
	}

	const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v.trim() ? v.trim() : fallback);
	const outline = Array.isArray(parsed.outline)
		? parsed.outline.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean).slice(0, 10)
		: [];
	const tObj = parsed.toggles && typeof parsed.toggles === "object" ? (parsed.toggles as Record<string, unknown>) : {};

	const id = `custom-${Date.now().toString(36)}`;
	const colorRaw = str(parsed.color, "#5b5280");
	const color = /^#[0-9a-fA-F]{6}$/.test(colorRaw) ? colorRaw : "#5b5280";

	const skill: CustomSkill = {
		id,
		name: str(parsed.name, cleanGoal.slice(0, 6)),
		icon: str(parsed.icon, "定").slice(0, 2),
		color,
		desc: str(parsed.desc, cleanGoal.slice(0, 18)),
		folder: str(parsed.folder, "").replace(/^\/+|\/+$/g, ""),
		moc: str(parsed.moc, "").replace(/^\/+/, "") || undefined,
		outline,
		fragment: str(
			parsed.fragment,
			`你在帮用户围绕「${cleanGoal}」构建高质量学习笔记。优先使用 rag_search_vault 关联库内已有旧笔记并建立 [[双链]]，拆解核心原理、易错点与自测题，不确定处明确标出待核对。`
		),
		toggles: {
			graph: tObj.graph === true,
			links: tObj.links !== false,
			questions: tObj.questions !== false,
			cards: tObj.cards === true,
			newFile: tObj.newFile === true,
		},
	};

	return {
		skill,
		searchUsed,
		sourcesNote: searchUsed ? "已结合 DeepSeek 联网调研生成" : "已由 DeepSeek 结合专业学习法生成",
	};
}
