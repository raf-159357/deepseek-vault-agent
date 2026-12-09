import { App, Component, MarkdownRenderer, Modal, Notice, TFile } from "obsidian";
import type DeepSeekVoicePlugin from "../main";
import { runNotebook, NOTEBOOK_LARGE_TEXT_THRESHOLD, type NotebookSource, type StudioAction } from "../notebook/engine";
import { runNotebookRetrieval } from "../notebook/tool-retrieval";
import { chunkPptxSlides, parsePptx, type PptxSlide } from "../parsers/pptx-parser";
import { parsePdf } from "../parsers/pdf-parser";
import { renderPdfPageImage } from "../parsers/pdf-page-image";
import { runVisionOcr } from "../parsers/vision-ocr";
import { supportsVision, VISION_MODEL } from "../deepseek";
import { applyOps } from "../vault-tools";
import { readUrl } from "../web";
import type { BackgroundJob } from "../jobs/job-manager";
import { WholePptModal } from "./whole-ppt-modal";

type NotebookResult = Awaited<ReturnType<typeof runNotebook>> | Awaited<ReturnType<typeof runNotebookRetrieval>>;
type StudioTab = "deck" | "qa" | "studio";
type IconKey = "study-guide" | "briefing" | "faq" | "timeline" | "mind-map" | "quiz-cards" | "ppt" | "note" | "doi";

interface PptEntry {
	id: string;
	name: string;
	slides: PptxSlide[];
}

interface PdfEntry {
	id: string;
	name: string;
	bytes: Uint8Array;
	pages: number;
	emptyPages: number[];
	lowTextPages: number[];
}

interface StudioState {
	sources: NotebookSource[];
	files: PptEntry[];
	pdfs: PdfEntry[];
	result: NotebookResult | null;
	activeTab: StudioTab;
	activeAction: StudioAction;
	question: string;
	studioHint: string;
	busy: boolean;
	ocrProgress: string;
	ocrCancel: boolean;
	error: string;
	info: string;
	counter: number;
	listeners: Set<() => void>;
}

const sessions = new WeakMap<DeepSeekVoicePlugin, StudioState>();
const MAX_SESSION_MEDIA = 48 * 1024 * 1024;
const SUPPORTED_VAULT_EXTS = new Set(["md", "pptx", "pdf", "txt", "csv"]);
const EXAM_SOLVE_PROMPT = "请完整读取资料中的所有试题，逐题准确还原题干并标明来源编号，然后结合专业知识给出明确答案与详细逐项解析，整理成结构清晰、可直接用于复习的 Markdown 笔记。";

function session(plugin: DeepSeekVoicePlugin): StudioState {
	let state = sessions.get(plugin);
	if (!state) {
		state = {
			sources: [],
			files: [],
			pdfs: [],
			result: null,
			activeTab: "deck",
			activeAction: "study-guide",
			question: "",
			studioHint: "",
			busy: false,
			ocrProgress: "",
			ocrCancel: false,
			error: "",
			info: "",
			counter: 0,
			listeners: new Set(),
		};
		sessions.set(plugin, state);
	}
	return state;
}

function notify(state: StudioState): void {
	for (const listener of state.listeners) listener();
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function todayStamp(): string {
	const d = new Date();
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return `${d.getFullYear()}-${mm}-${dd}`;
}

function safeBaseName(name: string): string {
	return name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "-").trim() || "资料笔记";
}

function detectFileKind(name: string, mime: string, bytes: Uint8Array): "pptx" | "pdf" | "text" | null {
	const ext = name.includes(".") ? name.split(".").pop()?.toLowerCase() ?? "" : "";
	if (ext === "pptx") return "pptx";
	if (ext === "pdf") return "pdf";
	if (ext === "md" || ext === "txt" || ext === "csv") return "text";
	const lowerMime = mime.toLowerCase();
	if (lowerMime.includes("presentationml") || lowerMime.includes("powerpoint")) return "pptx";
	if (lowerMime === "application/pdf") return "pdf";
	if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "pptx";
	if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) return "pdf";
	if (lowerMime.startsWith("text/") || lowerMime === "application/csv") return "text";
	return null;
}

/** 定制单色线稿 SVG 图标（纯 DOM 构建，无 innerHTML，在节点单测桩环境下自动安全降级） */
function appendCraftIcon(parent: HTMLElement, key: IconKey, cls = "dsv-st-svg"): void {
	if (typeof (parent as unknown as { createSvg?: unknown }).createSvg !== "function") return;
	const svg = parent.createSvg("svg", {
		cls,
		attr: {
			width: "24",
			height: "24",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.6",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
		},
	});
	const path = (d: string) => svg.createSvg("path", { attr: { d } });
	const circle = (cx: string, cy: string, r: string, fill = false) =>
		svg.createSvg("circle", { attr: fill ? { cx, cy, r, fill: "currentColor", stroke: "none" } : { cx, cy, r } });
	const rect = (x: string, y: string, width: string, height: string, rx: string) =>
		svg.createSvg("rect", { attr: { x, y, width, height, rx } });

	if (key === "study-guide") {
		path("M12 6.5C10.1 5.1 7.3 4.6 4.1 5.1A1.4 1.4 0 0 0 3 6.5v11.6a1.2 1.2 0 0 0 1.4 1.2c2.9-.4 5.5.1 7.6 1.4");
		path("M12 6.5c1.9-1.4 4.7-1.9 7.9-1.4A1.4 1.4 0 0 1 21 6.5v11.6a1.2 1.2 0 0 1-1.4 1.2c-2.9-.4-5.5.1-7.6 1.4");
		path("M12 6.5v14.2");
		path("M6.1 10.3h3.2");
		path("M6.1 13.7h2.7");
		path("M15.1 5.6v6.8l1.6-1.3 1.6 1.3V5.2");
	} else if (key === "briefing") {
		path("M6.8 3h7.4L19 7.8v11.4a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 19.2V4.8A1.8 1.8 0 0 1 6.8 3Z");
		path("M14.2 3v4.8H19");
		rect("8", "9.8", "8", "3.2", "1");
		path("M8 15.8h8");
		path("M8 18.4h4.8");
	} else if (key === "faq") {
		path("M5.4 4h11.2A2.4 2.4 0 0 1 19 6.4v6.4a2.4 2.4 0 0 1-2.4 2.4H9.4L5.6 18.4v-3.2h-.2A2.4 2.4 0 0 1 3 12.8V6.4A2.4 2.4 0 0 1 5.4 4Z");
		path("M19 10.2h.4a1.8 1.8 0 0 1 1.8 1.8v4.6a1.8 1.8 0 0 1-1.8 1.8h-.6v2.3l-2.6-2.3H12");
		path("M9.4 8.3a1.75 1.75 0 1 1 2.75 1.45c-.62.42-1.15.8-1.15 1.55");
		circle("11", "13.2", "0.65", true);
	} else if (key === "timeline") {
		circle("12", "5.2", "2.1");
		circle("12", "12", "2.1");
		circle("12", "12", "0.65", true);
		circle("12", "18.8", "2.1");
		path("M12 7.3v2.6");
		path("M12 14.1v2.6");
		path("M14.1 5.2h6.4");
		path("M16.2 7.8h3.4");
		path("M9.9 12H3.5");
		path("M4.4 14.6h3.4");
		path("M14.1 18.8h6.4");
	} else if (key === "mind-map") {
		circle("12", "12", "2.6");
		circle("5.2", "5.6", "1.9");
		circle("18.8", "5.6", "1.9");
		circle("5.2", "18.4", "1.9");
		circle("18.8", "18.4", "1.9");
		path("M9.9 10.3C8.5 9.2 7.6 8.3 6.6 7.1");
		path("M14.1 10.3c1.4-1.1 2.3-2 3.3-3.2");
		path("M9.9 13.7c-1.4 1.1-2.3 2-3.3 3.2");
		path("M14.1 13.7c1.4 1.1 2.3 2 3.3 3.2");
	} else if (key === "quiz-cards") {
		path("M16.6 8.6V4.8A1.8 1.8 0 0 0 14.8 3H5.8A1.8 1.8 0 0 0 4 4.8v14.4A1.8 1.8 0 0 0 5.8 21h9a1.8 1.8 0 0 0 1.8-1.4");
		path("M6.9 8.2l1.2 1.2 2.3-2.4");
		path("M12.1 8.4h2.1");
		circle("8.1", "13.2", "1");
		path("M11 13.2h2.2");
		path("M7.1 17.2h3.6");
		path("M18.6 10.6a1.45 1.45 0 0 1 2.05 2.05l-5.6 5.6-2.65.6.6-2.65 5.6-5.6Z");
	} else if (key === "ppt") {
		path("M3 4.5h18");
		path("M4.6 4.5h14.8v10.7a1.8 1.8 0 0 1-1.8 1.8H6.4a1.8 1.8 0 0 1-1.8-1.8V4.5Z");
		path("M12 17v3.6");
		path("M8.8 20.6h6.4");
		path("M8.2 13.8v-2.2");
		path("M12 13.8v-3.8");
		path("M15.8 13.8V8.4");
	} else if (key === "doi") {
		path("M10.7 13.3a3.5 3.5 0 0 0 4.95 0l2.6-2.6a3.5 3.5 0 0 0-4.95-4.95l-1.45 1.45");
		path("M13.3 10.7a3.5 3.5 0 0 0-4.95 0l-2.6 2.6a3.5 3.5 0 0 0 4.95 4.95l1.45-1.45");
		path("M6.2 3.4v4.4");
		path("M4 5.6h4.4");
	} else {
		path("M6.8 3h7.4L19 7.8v11.4a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 19.2V4.8A1.8 1.8 0 0 1 6.8 3Z");
		path("M14.2 3v4.8H19");
		path("M8.2 7.8h3.4");
		path("M8.2 11.4h7.6");
		path("M8.2 14.6h6.4");
		path("M8.2 17.8h3.8");
	}
}

const STUDIO_CARDS: { action: Exclude<StudioAction, "chat">; label: string; icon: IconKey }[] = [
	{ action: "study-guide", label: "学习指南", icon: "study-guide" },
	{ action: "briefing", label: "简报文档", icon: "briefing" },
	{ action: "faq", label: "常见问题", icon: "faq" },
	{ action: "timeline", label: "时间线", icon: "timeline" },
	{ action: "mind-map", label: "思维导图", icon: "mind-map" },
	{ action: "quiz-cards", label: "资料出题", icon: "quiz-cards" },
];

const QA_CHIPS: { label: string; prompt: string }[] = [
	{ label: "逐题解答试题", prompt: EXAM_SOLVE_PROMPT },
	{ label: "提炼高频考点", prompt: "请梳理这批资料中最核心的高频考点、易混概念对比与记忆口诀，并标明来源编号。" },
	{ label: "整理复习笔记", prompt: "请把这些资料整合成一篇结构清晰、带层级标题和重点加粗的 Obsidian 复习笔记，并标明出处。" },
	{ label: "跨来源对比", prompt: "请对比多份资料的核心观点、数据差异与互补结论，并用表格汇总。" },
];

/** Source and answer state stays in memory while the plugin remains loaded. */
export class NotebookModal extends Modal {
	private readonly state: StudioState;
	private subtitleEl!: HTMLElement;
	private tabBtns = new Map<StudioTab, HTMLButtonElement>();
	private deckPaneEl!: HTMLElement;
	private qaPaneEl!: HTMLElement;
	private studioPaneEl!: HTMLElement;
	private webBarEl!: HTMLElement;
	private webOpen = false;
	private sourceEl!: HTMLElement;
	private jobEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private resultHostEl!: HTMLElement;
	private questionEl!: HTMLTextAreaElement;
	private studioHintEl!: HTMLInputElement;
	private modelSelect!: HTMLSelectElement;
	private gatewayModel!: HTMLInputElement;
	private vaultSelect!: HTMLSelectElement;
	private studioCardEls = new Map<StudioAction, HTMLButtonElement>();
	private jobUnsubscribe: (() => void) | null = null;
	private renderComponent: Component | null = null;
	private latestJobs: ReadonlyArray<Readonly<BackgroundJob>> = [];
	private readonly update = (): void => {
		this.renderMeta();
		this.renderTabs();
		this.renderSources();
		this.renderStatusAndResult();
		this.renderJobs(this.latestJobs);
	};

	constructor(app: App, private readonly plugin: DeepSeekVoicePlugin, private readonly initialFile: TFile | null = null) {
		super(app);
		this.state = session(plugin);
	}

	onOpen(): void {
		this.modalEl.addClass("dsv-studio-modal");
		const root = this.contentEl;
		root.empty();
		root.addClass("dsv-st-root");

		// 1. Editorial Header
		const head = root.createDiv({ cls: "dsv-st-head" });
		const titleWrap = head.createDiv({ cls: "dsv-st-title-wrap" });
		titleWrap.createEl("h2", { text: "资料工作台" });
		this.subtitleEl = titleWrap.createDiv({ cls: "dsv-st-sub", text: "拖入 PDF / PPTX / 笔记开始" });
		const wholePpt = head.createEl("button", { cls: "dsv-st-whole-btn", text: "整套 PPT 一键交给 DeepSeek" });
		wholePpt.addEventListener("click", () => {
			const whole = new WholePptModal(this.app, this.plugin);
			whole.open();
			this.plugin.revealModal?.(whole);
		});

		// 2. Segmented Tabs (Matches video: 资料袋 | 溯源问答 | Studio)
		const tabs = root.createDiv({ cls: "dsv-st-tabs" });
		this.tabBtns.clear();
		const tabDefs: [StudioTab, string][] = [
			["deck", "资料袋"],
			["qa", "溯源问答"],
			["studio", "Studio"],
		];
		for (const [id, label] of tabDefs) {
			const btn = tabs.createEl("button", { cls: "dsv-st-tab", text: label });
			btn.addEventListener("click", () => {
				this.state.activeTab = id;
				this.renderTabs();
			});
			this.tabBtns.set(id, btn);
		}

		// 3. Shared live status bar (progress / info / error + quick recovery actions)
		this.statusEl = root.createDiv({ cls: "dsv-st-status" });

		// 4. Tab 1: 资料袋 (Deck + Drag-and-Drop + Vault Picker + Grouped Cards + Background Jobs)
		this.deckPaneEl = root.createDiv({ cls: "dsv-st-pane" });
		this.buildDeckPane(this.deckPaneEl);

		// 5. Tab 2: 溯源问答 (Grounded Q&A + Exam Solver)
		this.qaPaneEl = root.createDiv({ cls: "dsv-st-pane" });
		this.buildQaPane(this.qaPaneEl);

		// 6. Tab 3: Studio (Exact 2×3 Editorial Craft Grid from Video)
		this.studioPaneEl = root.createDiv({ cls: "dsv-st-pane" });
		this.buildStudioPane(this.studioPaneEl);

		// 7. Shared Rendered Output + Sticky Bottom Save Bar (shown on QA / Studio tabs)
		this.resultHostEl = root.createDiv({ cls: "dsv-st-result-host" });

		// 8. Full-modal Drag-and-Drop support for PDF / PPTX / MD / TXT / CSV
		this.bindDragDrop(root);

		this.state.listeners.add(this.update);
		this.jobUnsubscribe = this.plugin.jobs.subscribe((jobs) => {
			this.latestJobs = jobs;
			this.renderJobs(jobs);
		});
		this.update();
	}

	onClose(): void {
		this.state.listeners.delete(this.update);
		this.jobUnsubscribe?.();
		this.jobUnsubscribe = null;
		this.renderComponent?.unload();
		this.renderComponent = null;
		this.contentEl.empty();
	}

	private buildDeckPane(parent: HTMLElement): void {
		// Drag-and-drop & quick import card
		const drop = parent.createDiv({ cls: "dsv-st-drop" });
		drop.createDiv({ cls: "dsv-st-drop-hint", text: "拖拽 PDF / PPTX / 笔记到这里，或点下方导入" });
		const btnRow = drop.createDiv({ cls: "dsv-st-drop-actions" });
		const currentBtn = btnRow.createEl("button", { cls: "dsv-st-pill-btn", text: "添加当前笔记" });
		currentBtn.addEventListener("click", () => void this.addCurrent());
		const localBtn = btnRow.createEl("button", { cls: "dsv-st-pill-btn is-accent", text: "选择本地文件" });
		localBtn.addEventListener("click", () => this.pickLocalFile());
		const webToggle = btnRow.createEl("button", { cls: "dsv-st-pill-btn", text: "网页 / DOI" });
		webToggle.addEventListener("click", () => {
			this.webOpen = !this.webOpen;
			this.webBarEl.toggleClass("is-open", this.webOpen);
		});

		// Inline collapsible Web / DOI row
		this.webBarEl = drop.createDiv({ cls: "dsv-st-web-row" });
		const webInput = this.webBarEl.createEl("input", { type: "text", placeholder: "输入网页 URL 或 DOI（如 10.1000/example）" });
		const webBtn = this.webBarEl.createEl("button", { cls: "dsv-st-pill-btn is-accent", text: "抓取" });
		webBtn.addEventListener("click", () => void this.addWeb(webInput.value, webBtn));

		// Compact Vault search & picker (supports md / pptx / pdf / txt / csv directly from vault)
		const vaultRow = parent.createDiv({ cls: "dsv-st-vault-row" });
		const search = vaultRow.createEl("input", { type: "search", placeholder: "搜索库内笔记 / PPTX / PDF…" });
		this.vaultSelect = vaultRow.createEl("select");
		search.addEventListener("input", () => this.populateNotes(search.value));
		const addBtn = vaultRow.createEl("button", { cls: "dsv-st-pill-btn", text: "添加" });
		addBtn.addEventListener("click", () => void this.addPath(this.vaultSelect.value));
		this.populateNotes("");

		// Grouped Source Deck list
		this.sourceEl = parent.createDiv({ cls: "dsv-st-deck" });

		// Background Jobs section
		this.jobEl = parent.createDiv({ cls: "dsv-st-jobs" });
	}

	private buildQaPane(parent: HTMLElement): void {
		const chips = parent.createDiv({ cls: "dsv-st-chips" });
		for (const item of QA_CHIPS) {
			const chip = chips.createEl("button", { cls: "dsv-st-chip", text: item.label });
			chip.addEventListener("click", () => {
				this.state.question = item.prompt;
				this.questionEl.value = item.prompt;
				this.questionEl.focus();
			});
		}

		const card = parent.createDiv({ cls: "dsv-st-composer" });
		this.questionEl = card.createEl("textarea", { cls: "dsv-studio-question" });
		this.questionEl.placeholder = "向资料袋提问，或输入「把这套试题逐题解答并附解析整理成笔记」…";
		this.questionEl.rows = 3;
		this.questionEl.value = this.state.question;
		this.questionEl.addEventListener("input", () => {
			this.state.question = this.questionEl.value;
		});

		const bar = card.createDiv({ cls: "dsv-st-composer-bar" });
		this.buildModelSelector(bar);
		const askBtn = bar.createEl("button", { cls: "dsv-st-primary-btn", text: "发送提问" });
		askBtn.addEventListener("click", () => void this.generate("chat"));
	}

	private buildStudioPane(parent: HTMLElement): void {
		const grid = parent.createDiv({ cls: "dsv-st-grid" });
		this.studioCardEls.clear();
		for (const item of STUDIO_CARDS) {
			const card = grid.createEl("button", { cls: "dsv-st-card" });
			if (this.state.activeAction === item.action) card.addClass("is-active");
			const iconBox = card.createDiv({ cls: "dsv-st-card-icon" });
			appendCraftIcon(iconBox, item.icon);
			card.createDiv({ cls: "dsv-st-card-label", text: item.label });
			card.addEventListener("click", () => {
				this.state.activeAction = item.action;
				for (const [act, el] of this.studioCardEls) el.toggleClass("is-active", act === item.action);
				void this.generate(item.action);
			});
			this.studioCardEls.set(item.action, card);
		}

		const hintRow = parent.createDiv({ cls: "dsv-st-hint-row" });
		this.studioHintEl = hintRow.createEl("input", {
			type: "text",
			placeholder: "补充要求（选填，例如：逐题解答PDF试题并附解析 / 按期末简答格式）",
		});
		this.studioHintEl.value = this.state.studioHint;
		this.studioHintEl.addEventListener("input", () => {
			this.state.studioHint = this.studioHintEl.value;
		});
	}

	private buildModelSelector(parent: HTMLElement): void {
		const wrap = parent.createDiv({ cls: "dsv-st-model-wrap" });
		this.modelSelect = wrap.createEl("select", { cls: "dsv-st-model-select" });
		this.modelSelect.createEl("option", { value: "current", text: `当前（${this.plugin.settings.model}）` });
		this.modelSelect.createEl("option", { value: "flash", text: "Flash" });
		this.modelSelect.createEl("option", { value: "pro", text: "Pro" });
		this.gatewayModel = wrap.createEl("input", { type: "text", cls: "dsv-st-gw-input", placeholder: "网关模型 ID" });
		this.gatewayModel.hidden = true;
		this.modelSelect.addEventListener("change", () => {
			this.gatewayModel.hidden = this.modelSelect.value === "current" || this.isOfficialEndpoint();
		});
	}

	private bindDragDrop(target: HTMLElement): void {
		let depth = 0;
		target.addEventListener("dragenter", (evt: DragEvent) => {
			evt.preventDefault();
			depth += 1;
			target.addClass("is-dragover");
		});
		target.addEventListener("dragover", (evt: DragEvent) => {
			evt.preventDefault();
		});
		target.addEventListener("dragleave", () => {
			depth = Math.max(0, depth - 1);
			if (depth === 0) target.removeClass("is-dragover");
		});
		target.addEventListener("drop", (evt: DragEvent) => {
			evt.preventDefault();
			depth = 0;
			target.removeClass("is-dragover");
			const list = evt.dataTransfer?.files;
			if (!list || !list.length) return;
			const dropped = Array.from(list);
			void this.handleDroppedFiles(dropped);
		});
	}

	private async handleDroppedFiles(files: File[]): Promise<void> {
		for (const file of files) {
			await this.handlePickedLocalFile(file);
		}
	}

	private countLogicalItems(): { count: number; chars: number } {
		const groupedPrefixes = [
			...this.state.files.map((f) => `${f.id}:`),
			...this.state.pdfs.map((p) => `${p.id}:`),
		];
		const standalone = this.state.sources.filter((s) => !groupedPrefixes.some((p) => s.id.startsWith(p)));
		const count = this.state.files.length + this.state.pdfs.length + standalone.length;
		const chars = this.state.sources
			.filter((s) => s.enabled !== false && s.content.trim())
			.reduce((sum, s) => sum + s.content.length, 0);
		return { count, chars };
	}

	private renderMeta(): void {
		const { count, chars } = this.countLogicalItems();
		if (count === 0) {
			this.subtitleEl.setText("拖入 PDF / PPTX / 笔记开始");
		} else {
			this.subtitleEl.setText(`${count} 份资料 · 已就绪约 ${chars.toLocaleString()} 字`);
		}
		const deckBtn = this.tabBtns.get("deck");
		if (deckBtn) deckBtn.setText(count > 0 ? `资料袋 (${count})` : "资料袋");
	}

	private renderTabs(): void {
		const active = this.state.activeTab;
		for (const [id, btn] of this.tabBtns) btn.toggleClass("is-active", id === active);
		this.deckPaneEl.toggleClass("is-hidden", active !== "deck");
		this.qaPaneEl.toggleClass("is-hidden", active !== "qa");
		this.studioPaneEl.toggleClass("is-hidden", active !== "studio");
		this.resultHostEl.toggleClass("is-hidden", active === "deck");
	}

	private populateNotes(query: string): void {
		this.vaultSelect.empty();
		const term = query.trim().toLowerCase();
		const vaultFiles =
			typeof this.app.vault.getFiles === "function"
				? this.app.vault.getFiles()
				: this.app.vault.getMarkdownFiles();
		const all = vaultFiles
			.filter((f) => SUPPORTED_VAULT_EXTS.has((f.extension ?? "md").toLowerCase()) && f.path.toLowerCase().includes(term))
			.sort((a, b) => {
				const aDoc = a.extension.toLowerCase() === "pptx" || a.extension.toLowerCase() === "pdf" ? 0 : 1;
				const bDoc = b.extension.toLowerCase() === "pptx" || b.extension.toLowerCase() === "pdf" ? 0 : 1;
				return aDoc - bDoc || a.path.localeCompare(b.path);
			})
			.slice(0, 200);
		for (const file of all) {
			this.vaultSelect.createEl("option", { value: file.path, text: file.path });
		}
	}

	private resolveCurrentNote(): TFile | null {
		const active = this.app.workspace.getActiveFile();
		if (active && active.extension === "md") return active;
		if (this.initialFile && this.initialFile.extension === "md") return this.initialFile;
		const mostRecent = (
			this.app.workspace as unknown as { getMostRecentLeaf?: () => { view?: { file?: unknown } } | null }
		).getMostRecentLeaf?.()?.view?.file;
		if (mostRecent instanceof TFile && mostRecent.extension === "md") return mostRecent;
		const recent = this.app.workspace.getLastOpenFiles?.() ?? [];
		for (const path of recent) {
			const candidate = this.app.vault.getAbstractFileByPath(path);
			if (candidate instanceof TFile && candidate.extension === "md") return candidate;
		}
		return null;
	}

	private async addCurrent(): Promise<void> {
		const file = this.resolveCurrentNote();
		if (!file) {
			this.state.error = "";
			this.state.info = "当前没有打开的 Markdown 笔记，请直接搜索库内资料或拖入文件。";
			notify(this.state);
			new Notice("当前没有打开的 Markdown 笔记");
			return;
		}
		await this.addPath(file.path);
	}

	private async addPath(path: string): Promise<void> {
		try {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) throw new Error("请选择库内资料文件");
			const ext = file.extension.toLowerCase();
			if (ext === "md" || ext === "txt" || ext === "csv") {
				const id = `vault:${file.path}`;
				const content = await this.app.vault.cachedRead(file);
				const source = { id, title: file.basename, location: file.path, content, enabled: true };
				this.state.sources = this.state.sources.filter((item) => item.id !== id).concat(source);
				this.state.error = "";
				this.state.info = `已加入资料袋：${file.basename}（${content.length} 字）`;
				notify(this.state);
				new Notice(this.state.info);
				return;
			}
			if (ext === "pptx" || ext === "pdf") {
				const buf = await this.app.vault.readBinary(file);
				await this.ingestFileData(file.name, "", new Uint8Array(buf));
				return;
			}
			throw new Error("仅支持 Markdown、TXT、CSV、PPTX 或 PDF 文件");
		} catch (error) {
			this.state.error = message(error);
			notify(this.state);
			new Notice(message(error));
		}
	}

	/** 移动端兼容本地文件选择（body 挂载 + 放开安卓 .md 过滤） */
	private pickLocalFile(): void {
		const input = activeDocument.createElement("input");
		input.type = "file";
		input.multiple = true;
		const isMobileUi = !!activeDocument.body?.classList?.contains("is-mobile");
		if (!isMobileUi) {
			input.accept =
				".md,.txt,.csv,.pptx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/csv,text/markdown";
		}
		input.addClass("dsv-file-input");
		activeDocument.body.appendChild(input);

		let cleaned = false;
		let focusTimer: number | null = null;
		const cleanup = () => {
			if (cleaned) return;
			cleaned = true;
			if (focusTimer !== null) {
				window.clearTimeout(focusTimer);
				focusTimer = null;
			}
			window.removeEventListener("focus", onFocus);
			input.remove();
		};
		const onFocus = () => {
			if (focusTimer !== null) window.clearTimeout(focusTimer);
			focusTimer = window.setTimeout(() => {
				if (!input.files || input.files.length === 0) cleanup();
			}, 1200);
		};
		input.addEventListener("change", () => {
			const picked = input.files ? Array.from(input.files) : [];
			void this.handleDroppedFiles(picked).finally(cleanup);
		});
		window.addEventListener("focus", onFocus);
		input.click();
	}

	private async handlePickedLocalFile(file: File | null): Promise<void> {
		if (!file) return;
		try {
			const buf = await file.arrayBuffer();
			await this.ingestFileData(file.name || "未命名文件", file.type || "", new Uint8Array(buf));
		} catch (error) {
			this.state.error = `读取失败：${message(error)}`;
			notify(this.state);
			new Notice(`读取失败：${message(error)}`);
		}
	}

	private async ingestFileData(name: string, mime: string, bytes: Uint8Array): Promise<void> {
		const kind = detectFileKind(name, mime, bytes);
		if (!kind) throw new Error("不支持该格式（支持 PPTX / PDF / MD / TXT / CSV）");
		if (kind === "pptx") {
			if (bytes.byteLength > 50 * 1024 * 1024) throw new Error("PPTX 超过 50 MB");
			// 跳过解压巨型内嵌图片，避免 >12 页大 PPT 爆内存或触发 48 MiB 限制
			const slides = parsePptx(bytes, { skipMedia: true });
			const identifier = `ppt:${++this.state.counter}`;
			this.state.sources.push(
				...slides.map((slide) => ({
					id: `${identifier}:page:${String(slide.page).padStart(5, "0")}`,
					title: `${name} 第 ${slide.page} 页`,
					location: `${name} P.${slide.page}`,
					content: [slide.text, slide.notes ? `备注：\n${slide.notes}` : ""].filter(Boolean).join("\n"),
					enabled: true,
				}))
			);
			this.state.files.push({ id: identifier, name, slides });
			this.state.activeTab = "deck";
			const batches = Math.ceil(slides.length / 12);
			this.state.error = "";
			this.state.info =
				slides.length > 12
					? `已导入 ${name}（共 ${slides.length} 页）：超过 12 页建议点卡片上的「整份 PPT 入队」，分 ${batches} 批后台拆解。`
					: `已导入 ${name}（共 ${slides.length} 页），可直接切换到「Studio」或「溯源问答」。`;
			notify(this.state);
			new Notice(this.state.info, 6000);
		} else if (kind === "pdf") {
			if (bytes.byteLength > 50 * 1024 * 1024) throw new Error("PDF 超过 50 MB");
			if (this.mediaBytes() + bytes.byteLength > MAX_SESSION_MEDIA) {
				throw new Error("资料袋中的 PDF 缓存超过 48 MiB，请先移除旧的 PDF");
			}
			const result = await parsePdf(bytes);
			const identifier = `pdf:${++this.state.counter}`;
			const lowTextPages = result.pages
				.filter((p) => p.text.replace(/\s+/g, "").length < 40)
				.map((p) => p.page);
			this.state.pdfs.push({
				id: identifier,
				name,
				bytes,
				pages: result.pages.length,
				emptyPages: result.emptyPages,
				lowTextPages,
			});
			this.state.activeTab = "deck";
			this.state.sources.push(
				...result.pages.map((page) => ({
					id: `${identifier}:page:${String(page.page).padStart(5, "0")}`,
					title: `${name} 第 ${page.page} 页`,
					location: `${name} P.${page.page}`,
					content: page.text,
					enabled: !!page.text.trim(),
				}))
			);
			this.state.error = "";
			if (lowTextPages.length > 0) {
				this.state.info = `已导入 ${name}（${result.pages.length} 页，其中 ${lowTextPages.length} 页为扫描/图片或少字页）：点卡片上的「AI 逐页识图」或「一键解试题」即可识别全部内容。`;
			} else {
				this.state.info = `已导入 ${name}（${result.pages.length} 页文本完整），可直接点「一键解试题」或切到 Studio。`;
			}
			notify(this.state);
			new Notice(this.state.info, 6000);
		} else {
			if (bytes.byteLength > 2 * 1024 * 1024) throw new Error("文本文件超过 2 MB");
			const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
			this.state.sources.push({
				id: `file:${++this.state.counter}`,
				title: name,
				location: name,
				content: text,
				enabled: true,
			});
			this.state.error = "";
			this.state.info = `已加入资料袋：${name}（${text.length} 字）`;
			notify(this.state);
			new Notice(this.state.info);
		}
	}

	private mediaBytes(): number {
		return this.state.pdfs.reduce((sum, pdf) => sum + pdf.bytes.length, 0);
	}

	private async addWeb(input: string, button: HTMLButtonElement): Promise<void> {
		if (!this.plugin.settings.webSearchEnabled) {
			new Notice("联网功能当前已关闭，请先在插件设置中开启。");
			return;
		}
		const raw = input.trim().replace(/^doi:\s*/i, "");
		let address: string;
		if (/^10\.\d{4,9}\/\S+$/i.test(raw)) {
			address = `https://doi.org/${encodeURIComponent(raw).replace(/%2F/gi, "/")}`;
		} else {
			try {
				const parsed = new URL(raw);
				if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("invalid URL");
				address = parsed.toString();
			} catch {
				new Notice("请输入有效的 HTTP(S) 网页地址或 DOI，例如 10.1000/example。");
				return;
			}
		}
		button.disabled = true;
		try {
			const page = await readUrl(this.plugin.settings, address);
			const id = `web:${address}`;
			this.state.sources = this.state.sources
				.filter((source) => source.id !== id)
				.concat({ id, title: page.title, location: address, content: page.content, enabled: true });
			this.state.error = "";
			this.state.info = `已抓取：${page.title}（${page.content.length} 字）`;
			notify(this.state);
			new Notice(this.state.info);
		} catch (error) {
			this.state.error = `网页读取失败：${message(error)}`;
			notify(this.state);
			new Notice(this.state.error);
		} finally {
			button.disabled = false;
		}
	}

	private renderSources(): void {
		this.sourceEl.empty();
		const { count } = this.countLogicalItems();
		if (count === 0) {
			this.sourceEl.createDiv({ cls: "dsv-st-empty", text: "资料袋还是空的 — 拖入 PPTX / PDF，或点上方添加当前笔记" });
			return;
		}

		// 1. Grouped PPTX cards (1 clean card per PPT, never 60 rows!)
		for (const ppt of this.state.files) {
			const pages = this.state.sources.filter((s) => s.id.startsWith(`${ppt.id}:`));
			const chars = pages.reduce((sum, s) => sum + s.content.length, 0);
			const allEnabled = pages.some((s) => s.enabled !== false && s.content.trim());
			const batches = Math.ceil(ppt.slides.length / 12);

			const card = this.sourceEl.createDiv({ cls: "dsv-st-source-card" });
			const top = card.createDiv({ cls: "dsv-st-source-top" });
			const check = top.createEl("input", { type: "checkbox" });
			check.checked = allEnabled;
			check.addEventListener("change", () => {
				for (const s of pages) s.enabled = check.checked;
				this.renderMeta();
			});
			const ico = top.createDiv({ cls: "dsv-st-source-ico is-ppt" });
			appendCraftIcon(ico, "ppt");
			const meta = top.createDiv({ cls: "dsv-st-source-meta" });
			meta.createDiv({ cls: "dsv-st-source-title", text: ppt.name });
			meta.createDiv({
				cls: "dsv-st-source-sub",
				text: `${ppt.slides.length} 页 · 分 ${batches} 批后台处理 · 已提取 ${chars.toLocaleString()} 字`,
			});
			const del = top.createEl("button", { cls: "dsv-st-icon-del", text: "×" });
			del.setAttribute("aria-label", "移除");
			del.addEventListener("click", () => {
				this.state.files = this.state.files.filter((x) => x.id !== ppt.id);
				this.state.sources = this.state.sources.filter((s) => !s.id.startsWith(`${ppt.id}:`));
				notify(this.state);
			});

			const actions = card.createDiv({ cls: "dsv-st-source-actions" });
			const enqueueBtn = actions.createEl("button", {
				cls: "dsv-st-primary-btn is-sm",
				text: ppt.slides.length > 12 ? `整份 PPT 后台分片拆解（${batches} 批）` : "整份 PPT 入队",
			});
			enqueueBtn.addEventListener("click", () => void this.enqueue(ppt));
		}

		// 2. Grouped PDF cards (1 clean card per PDF + Batch OCR + One-Click Exam Solver!)
		for (const pdf of this.state.pdfs) {
			const pages = this.state.sources.filter((s) => s.id.startsWith(`${pdf.id}:`));
			const chars = pages.reduce((sum, s) => sum + s.content.length, 0);
			const anyEnabled = pages.some((s) => s.enabled !== false && s.content.trim());
			const pendingScan = pages.filter((s) => s.content.replace(/\s+/g, "").length < 40).length;

			const card = this.sourceEl.createDiv({ cls: "dsv-st-source-card" });
			const top = card.createDiv({ cls: "dsv-st-source-top" });
			const check = top.createEl("input", { type: "checkbox" });
			check.checked = anyEnabled;
			check.addEventListener("change", () => {
				for (const s of pages) if (s.content.trim()) s.enabled = check.checked;
				this.renderMeta();
			});
			const ico = top.createDiv({ cls: "dsv-st-source-ico is-pdf" });
			appendCraftIcon(ico, "note");
			const meta = top.createDiv({ cls: "dsv-st-source-meta" });
			meta.createDiv({ cls: "dsv-st-source-title", text: pdf.name });
			meta.createDiv({
				cls: "dsv-st-source-sub",
				text:
					pendingScan > 0
						? `${pdf.pages} 页 · 已提取 ${chars.toLocaleString()} 字 · ${pendingScan} 页需 AI 识图`
						: `${pdf.pages} 页 · 已就绪 ${chars.toLocaleString()} 字`,
			});
			const del = top.createEl("button", { cls: "dsv-st-icon-del", text: "×" });
			del.setAttribute("aria-label", "移除");
			del.addEventListener("click", () => {
				this.state.pdfs = this.state.pdfs.filter((x) => x.id !== pdf.id);
				this.state.sources = this.state.sources.filter((s) => !s.id.startsWith(`${pdf.id}:`));
				notify(this.state);
			});

			const actions = card.createDiv({ cls: "dsv-st-source-actions" });
			const ocrAllBtn = actions.createEl("button", {
				cls: pendingScan > 0 ? "dsv-st-primary-btn is-sm" : "dsv-st-pill-btn",
				text: pendingScan > 0 ? `AI 识别全部扫描页（${pendingScan} 页）` : "全页重新 AI 识图",
			});
			ocrAllBtn.disabled = this.state.busy;
			ocrAllBtn.addEventListener("click", () => void this.recognizePdfBatch(pdf, pendingScan > 0 ? "scan" : "all"));

			const solveBtn = actions.createEl("button", {
				cls: "dsv-st-pill-btn is-accent",
				text: "一键识别并解试题",
			});
			solveBtn.disabled = this.state.busy;
			solveBtn.addEventListener("click", () => void this.solvePdfExam(pdf));
		}

		// 3. Standalone Notes / Text / Web / DOI cards
		const groupedPrefixes = [
			...this.state.files.map((f) => `${f.id}:`),
			...this.state.pdfs.map((p) => `${p.id}:`),
		];
		const standalone = this.state.sources.filter((s) => !groupedPrefixes.some((p) => s.id.startsWith(p)));
		for (const source of standalone) {
			const card = this.sourceEl.createDiv({ cls: "dsv-st-source-card" });
			const top = card.createDiv({ cls: "dsv-st-source-top" });
			const check = top.createEl("input", { type: "checkbox" });
			check.checked = source.enabled !== false && !!source.content.trim();
			check.disabled = !source.content.trim();
			check.addEventListener("change", () => {
				source.enabled = check.checked;
				this.renderMeta();
			});
			const isWeb = source.id.startsWith("web:");
			const ico = top.createDiv({ cls: `dsv-st-source-ico ${isWeb ? "is-doi" : "is-note"}` });
			appendCraftIcon(ico, isWeb ? "doi" : "note");
			const meta = top.createDiv({ cls: "dsv-st-source-meta" });
			meta.createDiv({ cls: "dsv-st-source-title", text: source.title });
			meta.createDiv({
				cls: "dsv-st-source-sub",
				text: `${source.location || "本地资料"} · ${source.content.length.toLocaleString()} 字`,
			});
			const del = top.createEl("button", { cls: "dsv-st-icon-del", text: "×" });
			del.setAttribute("aria-label", "移除");
			del.addEventListener("click", () => {
				this.state.sources = this.state.sources.filter((item) => item !== source);
				notify(this.state);
			});
		}
	}

	/** 批量逐页识别扫描/图片 PDF（逐页更新进资料袋，随时可停） */
	private async recognizePdfBatch(pdf: PdfEntry, mode: "scan" | "all"): Promise<boolean> {
		if (this.state.busy) return false;
		const settings = { ...this.plugin.settings };
		if (!supportsVision(settings.model)) {
			if (this.isOfficialEndpoint()) {
				settings.model = VISION_MODEL;
			} else {
				const gw = this.gatewayModel?.value?.trim();
				if (gw && supportsVision(gw)) {
					settings.model = gw;
				} else {
					this.state.error = "当前模型不支持图片识图：请改用 DeepSeek 官方地址（自动调用 deepseek-flash 识图），或切到支持看图的模型。";
					notify(this.state);
					new Notice(this.state.error, 7000);
					return false;
				}
			}
		}
		const targetPages: number[] = [];
		for (let p = 1; p <= pdf.pages; p++) {
			const sid = `${pdf.id}:page:${String(p).padStart(5, "0")}`;
			const existing = this.state.sources.find((s) => s.id === sid);
			if (mode === "all" || !existing || existing.content.replace(/\s+/g, "").length < 40) {
				targetPages.push(p);
			}
		}
		if (!targetPages.length) return true;

		this.state.busy = true;
		this.state.ocrCancel = false;
		this.state.error = "";
		this.state.info = "";
		this.plugin.beginBackgroundJob?.();
		let done = 0;
		try {
			for (const pageNum of targetPages) {
				if (this.state.ocrCancel) break;
				this.state.ocrProgress = `正在用 ${settings.model} 识别 ${pdf.name} 第 ${pageNum} / ${pdf.pages} 页（${done + 1}/${targetPages.length}）…`;
				this.plugin.setFabProgress?.(Math.round((done / targetPages.length) * 100));
				notify(this.state);

				const image = await renderPdfPageImage(pdf.bytes, pageNum);
				let result: Awaited<ReturnType<typeof runVisionOcr>>;
				try {
					result = await runVisionOcr(settings, [image.bytes], { confirmedUpload: true });
				} catch (firstErr) {
					const errMsg = message(firstErr);
					if (!/429|5\d\d|超时|timeout/i.test(errMsg)) throw firstErr;
					await new Promise<void>((r) => window.setTimeout(r, 2000));
					result = await runVisionOcr(settings, [image.bytes], { confirmedUpload: true });
				}
				this.plugin.recordUsage(result.usage);

				const sid = `${pdf.id}:page:${String(pageNum).padStart(5, "0")}`;
				const existing = this.state.sources.find((s) => s.id === sid);
				const cleanText = result.text.trim();
				if (existing) {
					existing.content = cleanText;
					existing.enabled = !!cleanText;
				} else {
					this.state.sources.push({
						id: sid,
						title: `${pdf.name} 第 ${pageNum} 页`,
						location: `${pdf.name} P.${pageNum}`,
						content: cleanText,
						enabled: !!cleanText,
					});
				}
				done += 1;
				this.plugin.setFabProgress?.(Math.round((done / targetPages.length) * 100));
			}
			this.state.info = this.state.ocrCancel
				? `已暂停识别，已完成 ${done} / ${targetPages.length} 页并写入资料袋。`
				: `已完成 ${pdf.name} 共 ${done} 页 AI 识别，内容已全部进入资料袋！`;
			new Notice(this.state.info, 6000);
			return done > 0;
		} catch (error) {
			this.state.error = `PDF 识别中断（已完成 ${done}/${targetPages.length} 页）：${message(error)}`;
			new Notice(this.state.error, 8000);
			return done > 0;
		} finally {
			this.state.busy = false;
			this.state.ocrProgress = "";
			this.state.ocrCancel = false;
			this.plugin.setFabProgress?.(null);
			this.plugin.endBackgroundJob?.();
			notify(this.state);
		}
	}

	/** 一键搞定「0.9MB 扫描试题 PDF → 识别文字 → 逐题解答生成解析笔记」 */
	private async solvePdfExam(pdf: PdfEntry): Promise<void> {
		if (this.state.busy) return;
		const pages = this.state.sources.filter((s) => s.id.startsWith(`${pdf.id}:`));
		const needOcr = pages.some((s) => s.content.replace(/\s+/g, "").length < 40);
		if (needOcr) {
			const ok = await this.recognizePdfBatch(pdf, "scan");
			if (!ok) return;
		}
		this.state.activeTab = "qa";
		this.state.question = EXAM_SOLVE_PROMPT;
		if (this.questionEl) this.questionEl.value = EXAM_SOLVE_PROMPT;
		notify(this.state);
		await this.generate("chat");
	}

	private async generate(action: StudioAction): Promise<void> {
		if (this.state.busy) return;
		const question = action === "chat" ? (this.questionEl?.value ?? this.state.question).trim() : (this.studioHintEl?.value ?? this.state.studioHint).trim();
		if (action === "chat" && !question) {
			new Notice("请先输入问题或点击上方快捷指令");
			return;
		}
		let model = this.plugin.settings.model;
		if (this.modelSelect && this.modelSelect.value !== "current") {
			model = this.isOfficialEndpoint()
				? this.modelSelect.value === "flash"
					? "deepseek-flash"
					: "deepseek-v4-pro"
				: this.gatewayModel.value.trim();
			if (!model) {
				new Notice("请填写该网关支持的模型 ID");
				return;
			}
		}

		// 检查是否超过 4 万字且资料袋里有 PPT：自动引导/触发后台分片，绝不死卡报错
		const snapshotSources = this.state.sources.map((s) => ({ ...s }));
		const selectedLength = snapshotSources
			.filter((s) => s.enabled !== false && s.content.trim())
			.reduce((total, s) => total + s.content.length, 0);
		if (selectedLength === 0) {
			const hasPdf = this.state.pdfs.length > 0;
			this.state.error = hasPdf
				? "资料袋里的 PDF 尚未提取到文字（可能是扫描/图片版），请先回「资料袋」点「AI 识别全部扫描页」或「一键识别并解试题」。"
				: "请先在「资料袋」中添加至少一份非空资料。";
			notify(this.state);
			return;
		}
		if (action !== "chat" && selectedLength > NOTEBOOK_LARGE_TEXT_THRESHOLD && this.state.files.length > 0) {
			this.state.activeTab = "deck";
			this.state.info = `当前资料共 ${selectedLength.toLocaleString()} 字（超过 4 万字单次上限），已为你自动转入 PPT 后台分层分片队列！`;
			notify(this.state);
			await this.enqueue(this.state.files[0]);
			return;
		}

		this.state.busy = true;
		this.state.error = "";
		this.state.info = "";
		this.state.result = null;
		notify(this.state);
		try {
			if (action === "chat" && selectedLength > NOTEBOOK_LARGE_TEXT_THRESHOLD) {
				this.state.result = await runNotebookRetrieval({ ...this.plugin.settings, model }, snapshotSources, question, {
					onUsage: (usage) => this.plugin.recordUsage(usage),
				});
			} else {
				this.state.result = await runNotebook({ ...this.plugin.settings, model }, snapshotSources, action, question);
				this.plugin.recordUsage(this.state.result.usage);
			}
		} catch (error) {
			this.state.error = message(error);
		} finally {
			this.state.busy = false;
			notify(this.state);
		}
	}

	private isOfficialEndpoint(): boolean {
		try {
			return new URL(this.plugin.settings.baseUrl).origin === "https://api.deepseek.com";
		} catch {
			return false;
		}
	}

	private renderStatusAndResult(): void {
		this.statusEl.empty();
		if (this.state.ocrProgress) {
			const bar = this.statusEl.createDiv({ cls: "dsv-st-banner is-busy" });
			bar.createSpan({ text: this.state.ocrProgress });
			const stop = bar.createEl("button", { cls: "dsv-st-pill-btn", text: "停止" });
			stop.addEventListener("click", () => {
				this.state.ocrCancel = true;
			});
		} else if (this.state.busy) {
			this.statusEl.createDiv({ cls: "dsv-st-banner is-busy", text: "DeepSeek 正在基于资料生成内容，关闭弹窗也会在后台完成…" });
		} else if (this.state.error) {
			this.statusEl.createDiv({ cls: "dsv-st-banner is-err", text: this.state.error });
		} else if (this.state.info) {
			this.statusEl.createDiv({ cls: "dsv-st-banner is-ok", text: this.state.info });
		}

		this.renderComponent?.unload();
		this.renderComponent = null;
		this.resultHostEl.empty();

		const result = this.state.result;
		if (!result) return;

		const body = this.resultHostEl.createDiv({ cls: "dsv-st-result-body" });
		if (!result.complete) {
			body.createDiv({ cls: "dsv-st-warn", text: `生成未确认完整结束（${result.finishReason}），内容可能截断。` });
		}
		if (result.mindmap && result.mindmap.issues.length) {
			body.createDiv({ cls: "dsv-st-warn", text: `导图语法提醒：${result.mindmap.issues.join("；")}` });
		}

		const rendered = body.createDiv({ cls: "dsv-studio-markdown" });
		const component = new Component();
		component.load();
		this.renderComponent = component;
		void MarkdownRenderer.render(this.app, result.text, rendered, "", component).catch(() => rendered.setText(result.text));

		// Clean citation block matching video screenshot
		if (result.citations.used.length) {
			const citeBox = body.createDiv({ cls: "dsv-st-cites" });
			for (const ref of result.citations.used) {
				const details = citeBox.createEl("details");
				details.createEl("summary", { text: `[${ref.number}] ${ref.title}${ref.location ? ` · ${ref.location}` : ""}` });
				for (const passage of ref.passages) {
					details.createEl("pre", { text: passage.text });
				}
			}
		}

		// Sticky bottom Save & Usage bar (matching video screenshot)
		const saveBar = this.resultHostEl.createDiv({ cls: "dsv-st-savebar" });
		const actionLabel =
			this.state.activeTab === "qa"
				? "问答笔记"
				: STUDIO_CARDS.find((c) => c.action === this.state.activeAction)?.label ?? "资料笔记";
		const firstTitle = this.state.pdfs[0]?.name || this.state.files[0]?.name || this.state.sources[0]?.title || actionLabel;
		const defaultPath = `资料工作台/${safeBaseName(firstTitle)}-${actionLabel}-${todayStamp()}.md`;

		const pathInput = saveBar.createEl("input", {
			type: "text",
			cls: "dsv-st-save-input",
			value: defaultPath,
			placeholder: "保存路径，例如 资料工作台/笔记.md",
		});
		const row = saveBar.createDiv({ cls: "dsv-st-save-row" });
		const saveBtn = row.createEl("button", { cls: "dsv-st-primary-btn", text: "存为笔记" });
		saveBtn.addEventListener("click", () => void this.saveResult(pathInput.value, result, true));

		const usage = result.usage;
		const totalIn = usage.hit + usage.miss;
		const hitPct = totalIn > 0 ? Math.round((usage.hit / totalIn) * 100) : 0;
		row.createSpan({
			cls: "dsv-st-usage",
			text: `缓存命中 ${hitPct}% · 输出 ${usage.out} tok · ${result.model}`,
		});
	}

	private async saveResult(path: string, result: NotebookResult, asSource: boolean): Promise<void> {
		const trimmed = path.trim();
		if (!trimmed) {
			new Notice("请填写新笔记路径");
			return;
		}
		try {
			const refs = result.citations.used
				.map((ref) => `[${ref.number}] ${ref.title}${ref.location ? ` · ${ref.location}` : ""}`)
				.join("\n");
			const content = `${result.text}${refs ? `\n\n## 资料来源\n\n${refs}` : ""}`;
			const finalPath = /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
			const done = await applyOps(this.app, [{ kind: "write", mode: "create", path: finalPath, content }]);
			this.state.info = `已存为笔记：${finalPath}`;
			notify(this.state);
			new Notice(done.join("\n"));
			if (asSource) await this.addPath(finalPath);
		} catch (error) {
			new Notice(`保存失败：${message(error)}`);
		}
	}

	private async enqueue(file: PptEntry): Promise<void> {
		try {
			if (!file.slides.some((slide) => slide.text.trim() || slide.notes.trim())) {
				throw new Error("这份 PPT 幻灯片里没有可提取文字（可能是纯图片课件），请点右上角「整套 PPT 一键交给 DeepSeek」走官方图文解析。");
			}
			const chunks = chunkPptxSlides(file.slides, 12).map((chunk) =>
				JSON.stringify({ text: chunk.text, baseUrl: this.plugin.settings.baseUrl, model: this.plugin.settings.model })
			);
			await this.plugin.jobs.enqueue("pptx-study", file.name, chunks);
			this.state.error = "";
			this.state.info = `已入队后台分层拆解：${file.name}（共 ${file.slides.length} 页 · ${chunks.length} 批）。现在可关掉弹窗继续看笔记，看右下角悬浮球进度环！`;
			notify(this.state);
			new Notice(this.state.info, 6000);
		} catch (error) {
			this.state.error = `入队失败：${message(error)}`;
			notify(this.state);
			new Notice(this.state.error, 8000);
		}
	}

	private renderJobs(jobs: ReadonlyArray<Readonly<BackgroundJob>>): void {
		if (!this.jobEl) return;
		this.jobEl.empty();
		if (this.plugin.jobs.storageError) {
			const errBox = this.jobEl.createDiv({ cls: "dsv-st-banner is-err" });
			errBox.createSpan({ text: `任务存档出错：${this.plugin.jobs.storageError}` });
			const retry = errBox.createEl("button", { cls: "dsv-st-pill-btn", text: "重试保存" });
			retry.addEventListener("click", () =>
				void this.plugin.jobs.retryPersistence().catch((error: unknown) => new Notice(message(error)))
			);
		}
		if (!jobs.length) return;

		this.jobEl.createDiv({ cls: "dsv-st-sec-title", text: "后台分片任务" });
		for (const job of jobs) {
			const card = this.jobEl.createDiv({ cls: "dsv-st-job-card" });
			const pct = job.chunks.length > 0 ? Math.round((job.results.length / job.chunks.length) * 100) : 0;
			const statusMap: Record<string, string> = {
				queued: "排队中",
				running: "后台处理中",
				paused: "已暂停",
				failed: "已中断",
				completed: "已完成",
				cancelled: "已取消",
			};
			const top = card.createDiv({ cls: "dsv-st-job-top" });
			top.createSpan({ cls: "dsv-st-job-title", text: job.title });
			top.createSpan({
				cls: `dsv-st-job-badge is-${job.status}`,
				text: `${statusMap[job.status] ?? job.status} · ${job.results.length}/${job.chunks.length} 批`,
			});

			const track = card.createDiv({ cls: "dsv-st-progress-track" });
			const fill = track.createDiv({ cls: "dsv-st-progress-fill" });
			fill.setCssProps?.({ width: `${pct}%` });

			if (job.error) card.createDiv({ cls: "dsv-st-warn", text: `错误：${job.error}` });

			const ctrls = card.createDiv({ cls: "dsv-st-source-actions" });
			if (job.status === "running" || job.status === "queued") {
				const pause = ctrls.createEl("button", { cls: "dsv-st-pill-btn", text: "暂停" });
				pause.addEventListener("click", () =>
					void this.plugin.jobs.pause(job.id).catch((error: unknown) => new Notice(message(error)))
				);
			}
			if (job.status === "paused" || job.status === "failed") {
				const resume = ctrls.createEl("button", { cls: "dsv-st-pill-btn is-accent", text: "继续" });
				resume.addEventListener("click", () =>
					void this.plugin.jobs.resume(job.id).catch((error: unknown) => new Notice(message(error)))
				);
			}
			if (job.status !== "completed" && job.status !== "cancelled") {
				const cancel = ctrls.createEl("button", { cls: "dsv-st-pill-btn", text: "取消" });
				cancel.addEventListener("click", () =>
					void this.plugin.jobs.cancel(job.id).catch((error: unknown) => new Notice(message(error)))
				);
			}
			if (job.kind === "pptx-study" && job.status === "completed") {
				const synth = ctrls.createEl("button", { cls: "dsv-st-primary-btn is-sm", text: "综合为学习总纲" });
				synth.addEventListener("click", () =>
					void this.plugin.jobs
						.enqueuePptxSynthesis(job.id)
						.then(() => new Notice("已创建综合总纲任务，稍候即可保存"))
						.catch((error: unknown) => new Notice(message(error)))
				);
			}

			if (job.results.length) {
				const details = card.createEl("details");
				details.createEl("summary", { text: `查看已完成结果（${job.results.length} 批）` });
				job.results.forEach((result, index) => details.createEl("pre", { text: `第 ${index + 1} 批\n${result}` }));

				const synthesis = job.kind === "pptx-synthesis";
				const saveRow = card.createDiv({ cls: "dsv-st-save-row" });
				const defaultPath = `资料工作台/${safeBaseName(job.title)}-${synthesis ? "总纲" : "分片"}-${todayStamp()}.md`;
				const path = saveRow.createEl("input", { type: "text", cls: "dsv-st-save-input", value: defaultPath });
				const save = saveRow.createEl("button", {
					cls: "dsv-st-primary-btn is-sm",
					text: synthesis ? "存综合笔记" : "存分片笔记",
				});
				save.addEventListener("click", () => {
					const trimmed = path.value.trim();
					if (!trimmed) {
						new Notice("请填写笔记路径");
						return;
					}
					const finalPath = /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
					const body = [
						`# ${job.title}`,
						synthesis
							? "> 以下为基于分片摘要生成的综合学习总纲。"
							: `> 共 ${job.chunks.length} 批，已完成 ${job.results.length} 批。`,
						...job.results.map((r, idx) => (synthesis ? r : `## 第 ${idx + 1} 批\n\n${r}`)),
					].join("\n\n");
					void applyOps(this.app, [{ kind: "write", mode: "create", path: finalPath, content: body }])
						.then(() => new Notice(`已保存：${finalPath}`))
						.catch((error: unknown) => new Notice(`保存失败：${message(error)}`));
				});
			}
		}
	}
}
