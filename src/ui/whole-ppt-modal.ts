import { App, Component, MarkdownRenderer, Modal, Notice } from "obsidian";
import type DeepSeekVoicePlugin from "../main";
import { uploadWholeFile, WholeFileError } from "../notebook/whole-file";
import { runWholeOcr, WholeOcrError, type WholeOcrResult } from "../notebook/whole-ocr";
import { applyOps, safePath } from "../vault-tools";

type WholeFileSession = Awaited<ReturnType<typeof uploadWholeFile>>;
type WholeFileAnswer = Awaited<ReturnType<WholeFileSession["ask"]>>;
interface State {
	file: File | null;
	session: WholeFileSession | null;
	boundKey: string;
	boundUrl: string;
	uploadUncertain: boolean;
	ocrUncertain: boolean;
	ocrResult: WholeOcrResult | null;
	busy: boolean;
	status: string;
	result: WholeFileAnswer | null;
	action: string;
	question: string;
	listeners: Set<() => void>;
}
const states = new WeakMap<DeepSeekVoicePlugin, State>();
const templates: Record<string, string> = {
	study: "根据资料制作学习指南，包括术语、重点、简答题及答案。",
	briefing: "根据资料制作简报，包括核心结论、论点和必要的比较。",
	faq: "根据资料制作常见问题及回答，无法从资料确认的内容明确说明。",
	timeline: "根据资料制作时间线；如资料没有明确时间，则按其逻辑脉络排列。",
	mindmap: "根据资料制作思维导图，使用 Obsidian 支持的 Mermaid mindmap 格式。",
	quiz: "根据资料制作选择题与解析，并附问答形式的复习闪卡。",
	custom: "",
};
const choices: [string, string][] = [["study", "学习指南"], ["briefing", "简报"], ["faq", "常见问题"],
	["timeline", "时间线"], ["mindmap", "思维导图"], ["quiz", "测验与闪卡"], ["custom", "自定义任务"]];
const MAX_FILE_BYTES = 100 * 1024 * 1024;

function getState(plugin: DeepSeekVoicePlugin): State {
	let state = states.get(plugin);
	if (!state) {
		state = { file: null, session: null, boundKey: "", boundUrl: "", uploadUncertain: false, ocrUncertain: false, ocrResult: null, busy: false, status: "", result: null,
			action: "study", question: "", listeners: new Set() };
		states.set(plugin, state);
	}
	return state;
}
function notify(state: State): void { for (const listener of state.listeners) listener(); }
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function isOfficial(raw: string): boolean {
	try {
		const url = new URL(raw);
		return url.origin === "https://api.deepseek.com" && ["/", "/v1", "/v1/"].includes(url.pathname) && !url.username && !url.password && !url.search && !url.hash;
	} catch { return false; }
}

/** One user-selected presentation is uploaded as a whole; the provider parses its text and figures. */
export class WholePptModal extends Modal {
	private readonly state: State;
	private fileInput!: HTMLInputElement;
	private fileStatus!: HTMLElement;
	private endpointStatus!: HTMLElement;
	private actionSelect!: HTMLSelectElement;
	private promptInput!: HTMLTextAreaElement;
	private submitButton!: HTMLButtonElement;
	private clearButton!: HTMLButtonElement;
	private ocrButton!: HTMLButtonElement;
	private ocrResultEl!: HTMLElement;
	private resultEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private renderComponent: Component | null = null;
	private readonly update = (): void => this.refresh();

	constructor(app: App, private readonly plugin: DeepSeekVoicePlugin) {
		super(app);
		this.state = getState(plugin);
	}

	onOpen(): void {
		this.modalEl.addClass("dsv-studio-modal");
		const root = this.contentEl;
		root.empty();
		root.createEl("h2", { text: "整份 PPT 解析" });
		root.createEl("p", { text: "选择一份 PPT/PPTX 并点击发送后，原始完整文件和任务要求会发至 DeepSeek 官方 API；原文件可能含备注、隐藏页、隐藏媒体等，不限于可见幻灯片。服务自动解析文字并尽力检测图表、图片，无需逐页手动处理，但图像可能遗漏，回答并非逐页验证。模型使用 deepseek-flash。" });
		root.createEl("p", { text: "最大 100 MiB；服务端最多处理 1000 页，页数由服务端校验。手机处理大文件可能因内存不足失败。文件请求设置为上传后 1 小时到期（以服务端响应为准），不代表已核实服务端其他数据的删除情况。上传解析按页计费，生成回答另计模型用量；断线或关闭弹窗不一定停止服务端处理，可能仍产生费用。" });
		root.createEl("p", { text: "该方式仅支持 DeepSeek 官方 API 根地址或 /v1 地址。使用其他网关时，可返回资料工作台使用本地 PPTX 分片路径。" });
		this.endpointStatus = root.createEl("p");
		const isMobileUi = typeof activeDocument !== "undefined" && !!activeDocument.body?.classList?.contains("is-mobile");
		const label = root.createEl("label", { text: "选择 PPT / PPTX 文件（最大 100 MiB）" });
		this.fileInput = label.createEl("input", { type: "file" });
		this.fileInput.accept = isMobileUi
			? "*/*"
			: ".ppt,.pptx,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation";
		this.fileInput.addEventListener("change", () => this.selectFile());
		this.fileStatus = root.createEl("p");
		this.clearButton = root.createEl("button", { text: "清除本地会话" });
		this.clearButton.addEventListener("click", () => {
			this.state.file = null; this.state.session = null; this.state.boundKey = ""; this.state.boundUrl = ""; this.state.uploadUncertain = false; this.state.ocrUncertain = false; this.state.ocrResult = null;
			this.state.result = null; this.state.status = "已清除本地会话；已上传文件的服务端到期时间不受此操作影响。";
			this.fileInput.value = ""; notify(this.state);
		});
		const actionLabel = root.createEl("label", { text: "生成内容 " });
		this.actionSelect = actionLabel.createEl("select");
		for (const [value, labelText] of choices) this.actionSelect.createEl("option", { value, text: labelText });
		this.actionSelect.value = this.state.action;
		this.actionSelect.addEventListener("change", () => { this.state.action = this.actionSelect.value; });
		this.promptInput = root.createEl("textarea", { cls: "dsv-studio-question" });
		this.promptInput.placeholder = "输入具体问题或补充要求；自定义任务请填写要求";
		this.promptInput.rows = 4;
		this.promptInput.value = this.state.question;
		this.promptInput.addEventListener("input", () => { this.state.question = this.promptInput.value; });
		this.submitButton = root.createEl("button", { text: "发送整份文件并生成" });
		this.submitButton.addEventListener("click", () => void this.run());
		root.createEl("p", { text: "整份逐页 OCR 与上方图文问答是两个独立服务。点击下方按钮会再次发送完整原文件并按页另计费用，自动返回逐页文字，无需逐页操作；图表、图片和文字可能遗漏或识别错误。断线时服务可能继续处理并计费。" });
		this.ocrButton = root.createEl("button", { text: "整份逐页识别（单独收费）" });
		this.ocrButton.addEventListener("click", () => void this.runOcr());
		this.statusEl = root.createDiv({ cls: "dsv-studio-status" });
		this.ocrResultEl = root.createDiv({ cls: "dsv-studio-result" });
		this.resultEl = root.createDiv({ cls: "dsv-studio-result" });
		this.state.listeners.add(this.update);
		this.refresh();
	}

	onClose(): void {
		this.state.listeners.delete(this.update);
		this.renderComponent?.unload();
		this.renderComponent = null;
		this.contentEl.empty();
	}

	private selectFile(): void {
		const file = this.fileInput.files?.[0];
		if (!file) return;
		const isPptMime = /powerpoint|presentationml/i.test(file.type || "");
		if ((!/\.(pptx|ppt)$/i.test(file.name) && !isPptMime) || file.size < 1 || file.size > MAX_FILE_BYTES) {
			new Notice("请选择非空、最大 100 MiB 的 PPT 或 PPTX 文件");
			this.state.file = null; this.state.session = null; this.state.boundKey = ""; this.state.boundUrl = ""; this.state.uploadUncertain = false; this.state.ocrUncertain = false; this.state.ocrResult = null;
			this.state.result = null; this.state.status = "所选文件不可用，请重新选择。";
			this.fileInput.value = "";
			notify(this.state);
			return;
		}
		this.state.file = file;
		this.state.session = null;
		this.state.boundKey = "";
		this.state.boundUrl = "";
		this.state.uploadUncertain = false;
		this.state.ocrUncertain = false;
		this.state.ocrResult = null;
		this.state.result = null;
		this.state.status = "已选择文件，点击发送后才会上传。";
		notify(this.state);
	}

	private async runOcr(): Promise<void> {
		if (this.state.busy) return;
		const file = this.state.file;
		if (!file) { new Notice("请先选择一份 PPT 或 PPTX 文件"); return; }
		const settings = { ...this.plugin.settings };
		if (!isOfficial(settings.baseUrl)) { new Notice("逐页 OCR 仅支持 DeepSeek 官方地址；其他网关请使用本地分片。"); return; }
		if (!settings.apiKey.trim()) { new Notice("请先在插件设置中填写 DeepSeek API Key"); return; }
		if (this.state.ocrUncertain) { new Notice("上次 OCR 结果不明，可能已计费；如决定重试，请重新选择文件。"); return; }
		this.state.busy = true;
		this.state.ocrResult = null;
		this.state.status = "正在单独发送整份文件进行逐页 OCR，服务按页计费，请勿重复发送。";
		notify(this.state);
		try {
			this.state.ocrResult = await runWholeOcr(settings, file);
			this.state.status = "逐页 OCR 完成；结果可能有误或遗漏，请对照原文件核对。";
		} catch (error) {
			if (error instanceof WholeOcrError && error.outcomeUnknown) {
				this.state.ocrUncertain = true;
				this.state.status = `OCR 结果不明：${errorText(error)}${error.ocrId ? ` 识别 ID：${error.ocrId}。` : ""} 可能已计费；如决定重试，请重新选择文件。`;
			} else this.state.status = `逐页 OCR 失败：${errorText(error)}`;
		} finally { this.state.busy = false; notify(this.state); }
	}

	private async run(): Promise<void> {
		if (this.state.busy) return;
		const file = this.state.file;
		if (!file) { new Notice("请先选择一份 PPT 或 PPTX 文件"); return; }
		const settings = { ...this.plugin.settings };
		if (!isOfficial(settings.baseUrl)) { new Notice("整份 PPT 解析仅支持 DeepSeek 官方 API 根地址或 /v1 地址；其他网关请使用本地分片。"); return; }
		if (!settings.apiKey.trim()) { new Notice("请先在插件设置中填写 DeepSeek API Key"); return; }
		if (this.state.uploadUncertain) { new Notice("上次上传结果不明，请先核查服务端文件；如要重新上传，请重新选择文件。"); return; }
		if (this.state.session && Date.now() >= this.state.session.expiresAt * 1000) {
			this.state.session = null;
			this.state.boundUrl = "";
			this.state.boundKey = "";
			this.state.status = "已上传文件到期；再次点击将重新上传并可能产生解析费用。";
			notify(this.state);
			return;
		}
		const action = this.state.action;
		const extra = this.state.question.trim();
		if (action === "custom" && !extra) { new Notice("请填写自定义任务"); return; }
		const question = [templates[action] ?? "", extra,
			"请依据文件作答，尽可能标出来源页码；图表或文字无法辨认时说明，禁止编造。"].filter(Boolean).join("\n\n");
		if (this.state.session && (this.state.boundUrl !== settings.baseUrl || this.state.boundKey !== settings.apiKey)) {
			new Notice("API 地址或密钥已变更，请重新选择文件后上传。"); return;
		}
		this.state.busy = true;
		this.state.status = this.state.session ? "正在向 DeepSeek 发送任务并生成，可能产生模型费用。" : "正在上传并解析整份文件，之后生成回答；请勿重复发送。";
		this.state.result = null;
		notify(this.state);
		try {
			if (!this.state.session) {
				this.state.session = await uploadWholeFile(settings, file);
				this.state.boundUrl = settings.baseUrl;
				this.state.boundKey = settings.apiKey;
				this.state.status = "上传解析完成，正在生成回答。";
				notify(this.state);
			}
			const result = await this.state.session.ask(question);
			this.plugin.recordUsage(result.usage);
			this.state.result = result;
			this.state.status = result.complete ? "生成结束。内容是模型回答，未逐页验证。" : `生成未确认完整结束（${result.finishReason}）；内容可能截断或不完整，请核对。`;
		} catch (error) {
			if (error instanceof WholeFileError && error.phase === "upload" && error.outcomeUnknown) {
				this.state.uploadUncertain = true;
				this.state.status = `上传结果不明：${errorText(error)}${error.fileId ? ` 文件 ID：${error.fileId}。` : ""} 请先核查服务端文件；如决定重试，请重新选择文件。`;
			} else this.state.status = `处理失败：${errorText(error)}`;
		} finally { this.state.busy = false; notify(this.state); }
	}

	private refresh(): void {
		const official = isOfficial(this.plugin.settings.baseUrl);
		this.endpointStatus.setText(official ? "当前目标：DeepSeek 官方 API（deepseek-flash）。" : "当前服务不是 DeepSeek 官方 API 根地址或 /v1 地址，此方式不可用。请返回资料工作台使用本地分片。");
		this.fileStatus.setText(this.state.file ? `已选：${this.state.file.name}（${(this.state.file.size / 1024 / 1024).toFixed(2)} MiB）${this.state.session ? `；服务端返回到期时间：${new Date(this.state.session.expiresAt * 1000).toLocaleString()}。` : ""}` : "尚未选择文件。关闭并重新打开此面板时，选中的文件暂存于本次插件会话内存。");
		this.fileInput.disabled = this.state.busy;
		this.clearButton.disabled = this.state.busy;
		this.actionSelect.disabled = this.state.busy;
		this.promptInput.disabled = this.state.busy;
		this.submitButton.disabled = this.state.busy || !official || this.state.uploadUncertain;
		this.ocrButton.disabled = this.state.busy || !official || this.state.ocrUncertain;
		this.submitButton.setText(this.state.session ? "使用已上传文件生成" : "发送整份文件并生成");
		this.statusEl.setText(this.state.status);
		this.renderOcr();
		this.renderComponent?.unload();
		this.renderComponent = null;
		this.resultEl.empty();
		const result = this.state.result;
		if (!result) return;
		this.resultEl.createEl("p", { text: `模型 ${result.model} · 输入缓存命中 ${result.usage.hit} · 未命中 ${result.usage.miss} · 输出 ${result.usage.out} tokens；模型回答未逐页验证。` });
		if (!result.complete) this.resultEl.createEl("p", { text: `生成未确认完整结束（${result.finishReason}），请核对并按需继续提问。` });
		if (result.historyTrimmed) this.resultEl.createEl("p", { text: "较早的对话已从本次上下文移除；文件仍会引用。" });
		const rendered = this.resultEl.createDiv({ cls: "dsv-md" });
		const component = new Component();
		component.load();
		this.renderComponent = component;
		void MarkdownRenderer.render(this.app, result.text, rendered, "", component).catch(() => rendered.setText(result.text));
		const save = this.resultEl.createDiv({ cls: "dsv-studio-save" });
		const path = save.createEl("input", { type: "text", placeholder: "保存为新笔记的路径" });
		const button = save.createEl("button", { text: "保存为新笔记" });
		button.addEventListener("click", () => void this.saveResult(path.value, result));
	}

	private renderOcr(): void {
		this.ocrResultEl.empty();
		const result = this.state.ocrResult;
		if (!result) return;
		this.ocrResultEl.createEl("h3", { text: `逐页识别结果（${result.pageCount} 页）` });
		this.ocrResultEl.createEl("p", { text: result.truncatedPages.length ? `以下页返回内容被截断：${result.truncatedPages.join("、")}。请对照原件。` : "原样保留服务返回的逐页文字和版式标记；未验证识别完整性。" });
		for (const page of result.pages) {
			const detail = this.ocrResultEl.createEl("details");
			detail.createEl("summary", { text: `第 ${page.page} 页${page.truncated ? "（服务返回截断）" : ""}` });
			detail.addEventListener("toggle", () => {
				if (detail.open) {
					if (!detail.querySelector("pre")) detail.createEl("pre", { text: page.text });
				} else detail.querySelector("pre")?.remove();
			});
		}
		const save = this.ocrResultEl.createDiv({ cls: "dsv-studio-save" });
		const path = save.createEl("input", { type: "text", placeholder: "保存逐页结果的新笔记路径" });
		const button = save.createEl("button", { text: "保存完整逐页结果" });
		button.addEventListener("click", () => void this.saveOcr(path.value, result));
	}

	private async saveOcr(path: string, result: WholeOcrResult): Promise<void> {
		if (!path.trim()) { new Notice("请输入新笔记路径"); return; }
		const applied: string[] = [];
		try {
			const original = safePath(path.trim().replace(/\.md$/i, ""));
			const full = result.pages.map((page) => `## 第 ${page.page} 页${page.truncated ? "（服务返回截断）" : ""}\n\n${page.text}`).join("\n\n");
			const max = 180_000;
			const chunks: string[] = [];
			for (let start = 0; start < full.length;) {
				let end = Math.min(start + max, full.length);
				if (end < full.length && /[\uD800-\uDBFF]/.test(full[end - 1]) && /[\uDC00-\uDFFF]/.test(full[end])) end--;
				chunks.push(full.slice(start, end)); start = end;
			}
			const ops = chunks.map((content, index) => ({ kind: "write" as const, mode: "create" as const,
				path: safePath(`${original}${chunks.length > 1 ? `-第${index + 1}部分` : ""}.md`),
				content: `> OCR 原始结果，图文可能遗漏或错误；请核对原文件。${chunks.length > 1 ? `本文件为第 ${index + 1}/${chunks.length} 部分。` : ""}\n\n${content}` }));
			for (const op of ops) if (this.app.vault.getAbstractFileByPath(op.path)) throw new Error(`「${op.path}」已存在，请换用新路径。`);
			const done = await applyOps(this.app, ops, { onApplied: async (op) => { if (op.kind === "write") applied.push(op.path); } });
			new Notice(done.join("\n"));
		} catch (error) { new Notice(`保存失败：${errorText(error)}${applied.length ? `；已保存：${applied.join("、")}。其余部分未完成。` : ""}`); }
	}

	private async saveResult(path: string, result: WholeFileAnswer): Promise<void> {
		if (!path.trim()) { new Notice("请输入新笔记路径"); return; }
		try {
			const done = await applyOps(this.app, [{ kind: "write", mode: "create", path: path.trim(),
				content: `> 模型基于上传文件生成；图片可能遗漏，内容未逐页验证。${result.complete ? "" : `生成未确认完整结束（${result.finishReason}），内容可能截断。`}\n\n${result.text}` }]);
			new Notice(done.join("\n"));
		} catch (error) { new Notice(`保存失败：${errorText(error)}`); }
	}
}
