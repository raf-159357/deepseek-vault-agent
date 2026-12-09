import { App, Component, MarkdownRenderer, Modal, Notice, TFile } from "obsidian";
import type DeepSeekVoicePlugin from "../main";
import { runNotebook, NOTEBOOK_LARGE_TEXT_THRESHOLD, type NotebookSource, type StudioAction } from "../notebook/engine";
import { runNotebookRetrieval } from "../notebook/tool-retrieval";
import { chunkPptxSlides, parsePptx, type PptxSlide } from "../parsers/pptx-parser";
import { parsePdf } from "../parsers/pdf-parser";
import { renderPdfPageImage } from "../parsers/pdf-page-image";
import { runVisionOcr } from "../parsers/vision-ocr";
import { applyOps } from "../vault-tools";
import { readUrl } from "../web";
import type { BackgroundJob } from "../jobs/job-manager";
import { WholePptModal } from "./whole-ppt-modal";

type NotebookResult = Awaited<ReturnType<typeof runNotebook>> | Awaited<ReturnType<typeof runNotebookRetrieval>>;
interface StudioState {
	sources: NotebookSource[];
	files: { name: string; slides: PptxSlide[] }[];
	pdfs: { name: string; bytes: Uint8Array; pages: number }[];
	result: NotebookResult | null;
	busy: boolean;
	error: string;
	info: string;
	counter: number;
	listeners: Set<() => void>;
}
const sessions = new WeakMap<DeepSeekVoicePlugin, StudioState>();
const MAX_SESSION_MEDIA = 48 * 1024 * 1024;
const SUPPORTED_VAULT_EXTS = new Set(["md", "pptx", "pdf", "txt", "csv"]);
function session(plugin: DeepSeekVoicePlugin): StudioState {
	let state = sessions.get(plugin);
	if (!state) {
		state = { sources: [], files: [], pdfs: [], result: null, busy: false, error: "", info: "", counter: 0, listeners: new Set() };
		sessions.set(plugin, state);
	}
	return state;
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
function notify(state: StudioState): void { for (const listener of state.listeners) listener(); }
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function destination(raw: string): string {
	try { const url = new URL(raw); return `${url.origin}${url.pathname}`; } catch { return "无效地址"; }
}

const ACTIONS: [StudioAction, string][] = [
	["study-guide", "学习指南"], ["briefing", "简报"], ["faq", "常见问题"],
	["timeline", "时间线"], ["mind-map", "思维导图"], ["quiz-cards", "测验和闪卡"],
];

/** Source and answer state stays in memory while the plugin remains loaded. */
export class NotebookModal extends Modal {
	private readonly state: StudioState;
	private sourceEl!: HTMLElement;
	private resultEl!: HTMLElement;
	private jobEl!: HTMLElement;
	private statusEl!: HTMLElement;
	private questionEl!: HTMLTextAreaElement;
	private modelSelect!: HTMLSelectElement;
	private gatewayModel!: HTMLInputElement;
	private vaultSelect!: HTMLSelectElement;
	private jobUnsubscribe: (() => void) | null = null;
	private renderComponent: Component | null = null;
	private readonly update = (): void => { this.renderSources(); this.renderResult(); };

	constructor(app: App, private readonly plugin: DeepSeekVoicePlugin, private readonly initialFile: TFile | null = null) {
		super(app);
		this.state = session(plugin);
	}

	onOpen(): void {
		this.modalEl.addClass("dsv-studio-modal");
		const root = this.contentEl;
		root.empty();
		root.createEl("h2", { text: "资料工作台" });
		root.createEl("p", { text: "点击生成会将勾选的资料内容发送到当前设置的 API。整套 PPT 可直接交给 DeepSeek 处理，无需逐页裁剪。PDF 单页识别可手动发起；结果请核对原文。" });
		const wholePpt = root.createEl("button", { cls: "mod-cta", text: "整套 PPT 一键交给 DeepSeek" });
		wholePpt.addEventListener("click", () => {
			const whole = new WholePptModal(this.app, this.plugin);
			whole.open();
			this.plugin.revealModal?.(whole);
		});
		const controls = root.createDiv({ cls: "dsv-studio-controls" });
		const current = controls.createEl("button", { text: "添加当前笔记" });
		current.addEventListener("click", () => void this.addCurrent());
		const search = controls.createEl("input", { type: "search", placeholder: "按路径搜索库内笔记或 PPTX/PDF" });
		this.vaultSelect = controls.createEl("select");
		search.addEventListener("input", () => this.populateNotes(search.value));
		const add = controls.createEl("button", { text: "添加所选库内资料" });
		add.addEventListener("click", () => void this.addPath(this.vaultSelect.value));
		this.populateNotes("");
		const localBtn = controls.createEl("button", { text: "选择本地文件（PPTX / PDF / 文本）" });
		localBtn.addEventListener("click", () => this.pickLocalFile());
		const web = root.createDiv({ cls: "dsv-studio-web" });
		web.createEl("p", { text: "网页地址或 DOI 会发送给当前配置的服务抓取，需要开启联网功能。提取内容可能被截断，也不代表已获取全文。" });
		const webInput = web.createEl("input", { type: "text", placeholder: "网页 URL 或 DOI（例如 10.1000/example）" });
		const webButton = web.createEl("button", { text: "读取网页或 DOI" });
		webButton.addEventListener("click", () => void this.addWeb(webInput.value, webButton));
		root.createEl("h3", { text: "资料袋" });
		this.sourceEl = root.createDiv({ cls: "dsv-studio-sources" });
		root.createEl("h3", { text: "提问或生成" });
		root.createEl("p", { text: "长资料提问可能分多轮请求，每轮可能计费；连接失败不会自动重发。" });
		this.questionEl = root.createEl("textarea", { cls: "dsv-studio-question" });
		this.questionEl.placeholder = "输入问题，或为下面的生成动作补充要求";
		this.questionEl.rows = 3;
		const modelLine = root.createDiv({ cls: "dsv-studio-model" });
		modelLine.createSpan({ text: "本次模型 " });
		this.modelSelect = modelLine.createEl("select");
		this.modelSelect.createEl("option", { value: "current", text: `当前模型（${this.plugin.settings.model}）` });
		this.modelSelect.createEl("option", { value: "flash", text: "Flash" });
		this.modelSelect.createEl("option", { value: "pro", text: "Pro" });
		this.gatewayModel = modelLine.createEl("input", { type: "text", placeholder: "非官方网关：填写该服务支持的模型 ID" });
		this.gatewayModel.hidden = true;
		const updateModelInput = (): void => { this.gatewayModel.hidden = this.modelSelect.value === "current" || this.isOfficialEndpoint(); };
		this.modelSelect.addEventListener("change", updateModelInput);
		modelLine.createEl("p", { text: "仅影响本次生成。非官方网关选择 Flash 或 Pro 时，须填写该服务实际支持的模型 ID。" });
		const actions = root.createDiv({ cls: "dsv-studio-actions" });
		const ask = actions.createEl("button", { text: "提问" });
		ask.addEventListener("click", () => void this.generate("chat"));
		for (const [action, label] of ACTIONS) {
			const button = actions.createEl("button", { text: label });
			button.addEventListener("click", () => void this.generate(action));
		}
		this.statusEl = root.createDiv({ cls: "dsv-studio-status" });
		this.resultEl = root.createDiv({ cls: "dsv-studio-result" });
		root.createEl("h3", { text: "PPT 分片后台任务" });
		root.createEl("p", { text: `入队后整份 PPT 文本按 12 页一批发送到当前配置的服务。资料文本和结果会保存在本库插件目录；如果同步 ${this.app.vault.configDir}，这些内容也可能被同步。每批结果单独保存，不自动生成综合终稿。关弹窗后插件加载期间继续；系统切后台可能暂停。暂停无法中止已发送的请求，当前分片仍可能计费。` });
		this.jobEl = root.createDiv({ cls: "dsv-studio-jobs" });
		this.state.listeners.add(this.update);
		this.jobUnsubscribe = this.plugin.jobs.subscribe((jobs) => this.renderJobs(jobs));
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

	private populateNotes(query: string): void {
		this.vaultSelect.empty();
		const term = query.trim().toLowerCase();
		const vaultFiles = typeof this.app.vault.getFiles === "function"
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
		const mostRecent = (this.app.workspace as unknown as { getMostRecentLeaf?: () => { view?: { file?: unknown } } | null })
			.getMostRecentLeaf?.()?.view?.file;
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
			this.state.info = "当前没有打开的 Markdown 笔记，请在下方选择库内资料。";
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
			throw new Error("请选择库内 Markdown、TXT、CSV、PPTX 或 PDF 文件");
		} catch (error) {
			this.state.error = message(error);
			notify(this.state);
			new Notice(message(error));
		}
	}

	/**
	 * 移动端兼容的本地文件选择：复用 src/image.ts 已在 iOS/Android 验证过的 body 挂载 + 同步 click 模式；
	 * 安卓 WebView 对含 .md 的扩展名 accept 过滤容易失效或不回传文件，因此移动端放开 accept，在 JS 内按后缀与文件头校验。
	 */
	private pickLocalFile(): void {
		const input = activeDocument.createElement("input");
		input.type = "file";
		input.multiple = false;
		const isMobileUi = !!activeDocument.body?.classList?.contains("is-mobile");
		if (!isMobileUi) {
			input.accept = ".md,.txt,.csv,.pptx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/csv,text/markdown";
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
			const picked = input.files?.[0] ?? null;
			void this.handlePickedLocalFile(picked).finally(cleanup);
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
		if (!kind) throw new Error("不支持该文件格式（支持 PPTX / PDF / MD / TXT / CSV）");
		if (kind === "pptx") {
			if (bytes.byteLength > 50 * 1024 * 1024) throw new Error("PPTX 超过 50 MB");
			const slides = parsePptx(bytes);
			const mediaBytes = slides.reduce((sum, slide) => sum + slide.images.reduce((total, image) => total + image.data.length, 0), 0);
			if (this.mediaBytes() + mediaBytes > MAX_SESSION_MEDIA) throw new Error("资料袋中的 PDF 和 PPT 图片总量超过 48 MiB，请先移除文件入口");
			const identifier = `file:${++this.state.counter}`;
			this.state.sources.push(...slides.map((slide) => ({
				id: `${identifier}:page:${String(slide.page).padStart(5, "0")}`,
				title: `${name} 第 ${slide.page} 页`, location: `${name} 第 ${slide.page} 页`,
				content: [slide.text, slide.notes ? `备注：\n${slide.notes}` : ""].filter(Boolean).join("\n"), enabled: true,
			})));
			// Keep page and image counts, but do not keep or individually upload embedded media.
			this.state.files.push({ name, slides: slides.map((slide) => ({ ...slide, images: slide.images.map((image) => ({ path: image.path, data: new Uint8Array() })) })) });
			const empty = slides.filter((slide) => !slide.text.trim() && !slide.notes.trim()).length;
			this.state.error = "";
			this.state.info = `已读取 ${slides.length} 页文本与备注（${empty} 页无可提取文字，图片未识别）。`;
			notify(this.state);
			new Notice(this.state.info);
		} else if (kind === "pdf") {
			if (bytes.byteLength > 50 * 1024 * 1024) throw new Error("PDF 超过 50 MB");
			if (this.mediaBytes() + bytes.byteLength > MAX_SESSION_MEDIA) throw new Error("资料袋中的 PDF 和 PPT 图片总量超过 48 MiB，请先移除文件入口");
			const result = await parsePdf(bytes);
			this.state.pdfs.push({ name, bytes, pages: result.pages.length });
			const identifier = `file:${++this.state.counter}`;
			this.state.sources.push(...result.pages.map((page) => ({
				id: `${identifier}:page:${String(page.page).padStart(5, "0")}`,
				title: `${name} 第 ${page.page} 页`, location: `${name} 第 ${page.page} 页`,
				content: page.text, enabled: !!page.text.trim(),
			})));
			this.state.error = "";
			this.state.info = `已读取 ${result.pages.length} 页 PDF（${result.emptyPages.length} 页无可提取文字；扫描页需 OCR）。`;
			notify(this.state);
			new Notice(this.state.info);
		} else {
			if (bytes.byteLength > 2 * 1024 * 1024) throw new Error("文本文件超过 2 MB");
			const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
			this.state.sources.push({ id: `file:${++this.state.counter}`, title: name, location: name, content: text, enabled: true });
			this.state.error = "";
			this.state.info = `已加入资料袋：${name}（${text.length} 字）`;
			notify(this.state);
			new Notice(this.state.info);
		}
	}

	private mediaBytes(): number {
		return this.state.pdfs.reduce((sum, pdf) => sum + pdf.bytes.length, 0) + this.state.files.reduce((sum, file) => sum + file.slides.reduce((a, slide) => a + slide.images.reduce((b, image) => b + image.data.length, 0), 0), 0);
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
			this.state.sources = this.state.sources.filter((source) => source.id !== id).concat({ id, title: page.title, location: address, content: page.content, enabled: true });
			notify(this.state);
			new Notice("已添加网页提取内容；内容可能被截断，不代表已获取全文。");
		} catch (error) {
			new Notice(`网页读取失败：${message(error)}`);
		} finally { button.disabled = false; }
	}

	private renderSources(): void {
		this.sourceEl.empty();
		const baseUrl = this.plugin.settings.baseUrl;
		const model = this.plugin.settings.model;
		this.sourceEl.createEl("p", { text: `识别接收地址：${destination(baseUrl)}；请求模型：${model}。如更改设置，请重新打开资料工作台。文件缓存 ${(this.mediaBytes() / 1024 / 1024).toFixed(1)} / 48 MiB。` });
		if (!this.state.sources.length) this.sourceEl.createEl("p", { text: "尚未添加资料。" });
		for (const source of this.state.sources) {
			const row = this.sourceEl.createDiv({ cls: "dsv-studio-source" });
			const label = row.createEl("label");
			const checkbox = label.createEl("input", { type: "checkbox" });
			checkbox.checked = source.enabled !== false && !!source.content.trim();
			checkbox.disabled = !source.content.trim();
			checkbox.addEventListener("change", () => { source.enabled = checkbox.checked; });
			label.createSpan({ text: ` ${source.title} · ${source.content.length} 字${source.content.trim() ? "" : " · 无可提取文字"}` });
			const remove = row.createEl("button", { text: "移除" });
			remove.addEventListener("click", () => { this.state.sources = this.state.sources.filter((item) => item !== source); notify(this.state); });
		}
		for (const file of this.state.files) {
			const row = this.sourceEl.createDiv({ cls: "dsv-studio-source" });
			row.createSpan({ text: `${file.name} · ${file.slides.length} 页` });
			row.createSpan({ text: `后台分片使用设置中的模型 ${this.plugin.settings.model}，上方模型选择仅用于工作台生成。` });
			const enqueue = row.createEl("button", { text: "整份 PPT 入队" });
			enqueue.addEventListener("click", () => void this.enqueue(file));
			const remove = row.createEl("button", { text: "移除入队入口" });
			remove.addEventListener("click", () => { this.state.files = this.state.files.filter((item) => item !== file); notify(this.state); });
		}
		for (const pdf of this.state.pdfs) {
			const row = this.sourceEl.createDiv({ cls: "dsv-studio-source" });
			row.createSpan({ text: `${pdf.name} · ${pdf.pages} 页。所选页会先在本地渲染，再作为图片发送至设置中的 API，可能收费；识别结果需核对原文。` });
			const pages = row.createEl("select");
			for (let page = 1; page <= pdf.pages; page++) pages.createEl("option", { value: String(page), text: `第 ${page} 页` });
			const recognize = row.createEl("button", { text: "发送所选 PDF 页识别" });
			recognize.addEventListener("click", () => void this.recognizePdf(pdf, Number(pages.value), baseUrl, model));
			const remove = row.createEl("button", { text: "移除 PDF 识别入口" });
			remove.addEventListener("click", () => { this.state.pdfs = this.state.pdfs.filter((item) => item !== pdf); notify(this.state); });
		}
	}

	private async recognizePdf(pdf: { name: string; bytes: Uint8Array; pages: number }, page: number, baseUrl: string, model: string): Promise<void> {
		if (this.state.busy) return;
		if (this.plugin.settings.baseUrl !== baseUrl || this.plugin.settings.model !== model) { new Notice("接口地址或模型已变化，请重新打开资料工作台后确认。"); return; }
		const settings = { ...this.plugin.settings };
		this.state.busy = true;
		this.state.error = "";
		this.state.result = null;
		notify(this.state);
		try {
			const image = await renderPdfPageImage(pdf.bytes, page);
			const result = await runVisionOcr(settings, [image.bytes], { confirmedUpload: true });
			this.plugin.recordUsage(result.usage);
			this.state.sources.push({ id: `ocr:${++this.state.counter}`, title: `${pdf.name} 第 ${page} 页 AI 识别`, location: `${pdf.name} 第 ${page} 页`, content: `以下为模型识别结果，可能遗漏或错误，需核对 PDF 原页：\n${result.text}`, enabled: true });
			new Notice(`${result.warning} 已加入资料袋。`, 8000);
		} catch (error) { this.state.error = `PDF 页识别失败：${message(error)}`; }
		finally { this.state.busy = false; notify(this.state); }
	}

	private async generate(action: StudioAction): Promise<void> {
		if (this.state.busy) return;
		const question = this.questionEl.value.trim();
		if (action === "chat" && !question) { new Notice("请先输入问题"); return; }
		let model = this.plugin.settings.model;
		if (this.modelSelect.value !== "current") {
			model = this.isOfficialEndpoint()
				? this.modelSelect.value === "flash" ? "deepseek-flash" : "deepseek-v4-pro"
				: this.gatewayModel.value.trim();
			if (!model) { new Notice("请填写该网关支持的模型 ID"); return; }
		}
		this.state.busy = true;
		this.state.error = "";
		this.state.result = null;
		notify(this.state);
		try {
			// Snapshot the selected source content, so later UI changes do not alter a request in flight.
			const sources = this.state.sources.map((source) => ({ ...source }));
			const selectedLength = sources.filter((source) => source.enabled !== false).reduce((total, source) => total + source.content.length, 0);
			if (action === "chat" && selectedLength > NOTEBOOK_LARGE_TEXT_THRESHOLD) {
				this.state.result = await runNotebookRetrieval({ ...this.plugin.settings, model }, sources, question, { onUsage: (usage) => this.plugin.recordUsage(usage) });
			} else {
				this.state.result = await runNotebook({ ...this.plugin.settings, model }, sources, action, question);
				this.plugin.recordUsage(this.state.result.usage);
			}
		} catch (error) { this.state.error = message(error); }
		finally { this.state.busy = false; notify(this.state); }
	}

	private isOfficialEndpoint(): boolean {
		try { return new URL(this.plugin.settings.baseUrl).origin === "https://api.deepseek.com"; }
		catch { return false; }
	}

	private renderResult(): void {
		this.statusEl.setText(this.state.busy ? "正在请求，关闭弹窗后会继续；返回此面板可查看。" : this.state.error ? `请求失败：${this.state.error}` : this.state.info);
		this.renderComponent?.unload();
		this.renderComponent = null;
		this.resultEl.empty();
		const result = this.state.result;
		if (!result) return;
		const usage = result.usage;
		this.resultEl.createEl("p", { text: `请求模型 ${result.model} · 缓存命中 ${usage.hit} · 未命中 ${usage.miss} · 输出 ${usage.out} tokens（用量以接口返回为准）` });
		if (!result.complete) this.resultEl.createEl("p", { text: `生成未确认完整结束（${result.finishReason}），内容可能截断。` });
		if (result.partial && "coverage" in result) {
			this.resultEl.createEl("p", { text: `按需读取覆盖：${result.coverage.map((item) => `${item.title} ${item.readChunks}/${item.totalChunks} 片段`).join("；")}。目录中的未完整读取片段仍可能发送开头预览，不能代表覆盖全文。` });
		} else if (result.partial) {
			const omitted = result.references.filter((ref) => !ref.passages.length).map((ref) => ref.title);
			this.resultEl.createEl("p", { text: `资料过长，本次仅使用部分检索片段，不能代表已覆盖全文。${omitted.length ? `未发送正文的来源：${omitted.join("、")}。` : ""}` });
		}
		if (result.citations.missing) this.resultEl.createEl("p", { text: "回答没有可识别的来源编号，请核对原文。" });
		if (result.citations.invalid.length) this.resultEl.createEl("p", { text: `无效来源编号：${result.citations.invalid.map((n) => `[${n}]`).join(" ")}，请核对原文。` });
		if (result.mindmap) this.resultEl.createEl("p", { text: result.mindmap.issues.length ? `思维导图基础检查未通过：${result.mindmap.issues.join("；")}。请修正后再使用。` : "思维导图基础检查通过，仍需检查实际渲染和内容。" });
		this.resultEl.createEl("p", { text: "来源编号仅定位资料，是否支持对应结论仍需查看原文。" });
		const rendered = this.resultEl.createDiv({ cls: "dsv-studio-markdown" });
		const component = new Component();
		component.load();
		this.renderComponent = component;
		void MarkdownRenderer.render(this.app, result.text, rendered, "", component).catch(() => rendered.setText(result.text));
		for (const ref of result.citations.used) {
			const details = this.resultEl.createEl("details");
			details.createEl("summary", { text: `[${ref.number}] ${ref.title}${ref.location ? ` · ${ref.location}` : ""}` });
			for (const passage of ref.passages) details.createEl("pre", { text: `片段 ${passage.index}（字符 ${passage.start}-${passage.end}）\n${passage.text}` });
		}
		const path = this.resultEl.createEl("input", { type: "text", placeholder: "新笔记路径，例如 工作台/学习指南.md" });
		const sourceLabel = this.resultEl.createEl("label");
		const asSource = sourceLabel.createEl("input", { type: "checkbox" });
		sourceLabel.createSpan({ text: " 保存后加入资料袋" });
		const save = this.resultEl.createEl("button", { text: "保存为新笔记" });
		save.addEventListener("click", () => void this.saveResult(path.value, result, asSource.checked));
	}

	private async saveResult(path: string, result: NotebookResult, asSource: boolean): Promise<void> {
		if (!path.trim()) { new Notice("请填写新笔记路径"); return; }
		try {
			const refs = result.citations.used.map((ref) => `[${ref.number}] ${ref.title}${ref.location ? ` · ${ref.location}` : ""}`).join("\n");
			const omitted = result.references.filter((ref) => !ref.passages.length).map((ref) => ref.title);
			const coverage = "coverage" in result ? result.coverage.map((item) => `${item.title} ${item.readChunks}/${item.totalChunks} 片段`).join("；") : "";
			const warnings = [!result.complete ? `生成未确认完整结束（${result.finishReason}），内容可能截断。` : "", result.partial ? coverage ? `本次未覆盖全文。完整读取片段：${coverage}；未完整读取片段的开头预览可能已发送。` : `本次仅使用部分检索片段，未覆盖全文。${omitted.length ? `未发送正文的来源：${omitted.join("、")}。` : ""}` : "", result.citations.missing ? "回答未提供来源编号。" : "", result.citations.invalid.length ? `无效来源编号：${result.citations.invalid.map((n) => `[${n}]`).join(" ")}。` : "", result.mindmap?.issues.length ? `思维导图基础检查未通过：${result.mindmap.issues.join("；")}。` : ""].filter(Boolean).join("\n");
			const notice = warnings ? `${warnings}\n\n` : "";
			const content = `${notice}${result.text}${refs ? `\n\n## 资料来源\n\n${refs}` : ""}`;
			const done = await applyOps(this.app, [{ kind: "write", mode: "create", path: path.trim(), content }]);
			new Notice(done.join("\n"));
			if (asSource) await this.addPath(/\.md$/i.test(path.trim()) ? path.trim() : `${path.trim()}.md`);
		} catch (error) { new Notice(`保存失败：${message(error)}`); }
	}

	private async enqueue(file: { name: string; slides: PptxSlide[] }): Promise<void> {
		try {
			if (!file.slides.some((slide) => slide.text.trim() || slide.notes.trim())) throw new Error("没有可提取的文字；图片尚未识别");
			const chunks = chunkPptxSlides(file.slides).map((chunk) => JSON.stringify({ text: chunk.text, baseUrl: this.plugin.settings.baseUrl, model: this.plugin.settings.model }));
			await this.plugin.jobs.enqueue("pptx-study", file.name, chunks);
			new Notice("已入队，按整份 PPT 的文本逐批发送。");
		} catch (error) { new Notice(`入队失败：${message(error)}`); }
	}

	private renderJobs(jobs: ReadonlyArray<Readonly<BackgroundJob>>): void {
		this.jobEl.empty();
		if (this.plugin.jobs.storageError) {
			this.jobEl.createEl("p", { text: `任务存储故障：${this.plugin.jobs.storageError}。运行中写入失败可尝试重试保存；如果是启动时加载失败，请检查并恢复任务文件后重启插件。` });
			const retry = this.jobEl.createEl("button", { text: "重试保存（仅写入故障）" });
			retry.addEventListener("click", () => void this.plugin.jobs.retryPersistence().catch((error: unknown) => new Notice(message(error))));
		}
		if (!jobs.length) this.jobEl.createEl("p", { text: "暂无后台任务。" });
		for (const job of jobs) {
			const section = this.jobEl.createEl("details");
			section.createEl("summary", { text: `${job.title} · ${job.status} · ${job.results.length}/${job.chunks.length}` });
			if (job.kind === "pptx-study" && job.status === "completed") {
				section.createEl("p", { text: "综合将再次发送所有分片提炼结果并可能产生费用；综合只依据分片结果，不代表原文逐页核对。" });
				const synthesize = section.createEl("button", { text: "综合为学习总纲" });
				synthesize.addEventListener("click", () => {
					void this.plugin.jobs.enqueuePptxSynthesis(job.id).then(() => new Notice("已创建综合任务")).catch((error: unknown) => new Notice(message(error)));
				});
			}
			if (job.error) section.createEl("p", { text: `错误：${job.error}` });
			if (job.status === "running" || job.status === "queued") {
				const pause = section.createEl("button", { text: "暂停" });
				pause.addEventListener("click", () => void this.plugin.jobs.pause(job.id).catch((error: unknown) => new Notice(message(error))));
			}
			if (job.status === "paused" || job.status === "failed") {
				const resume = section.createEl("button", { text: "继续" });
				resume.addEventListener("click", () => void this.plugin.jobs.resume(job.id).catch((error: unknown) => new Notice(message(error))));
			}
			if (job.status !== "completed" && job.status !== "cancelled") {
				const cancel = section.createEl("button", { text: "取消" });
				cancel.addEventListener("click", () => void this.plugin.jobs.cancel(job.id).catch((error: unknown) => new Notice(message(error))));
			}
			job.results.forEach((result, index) => section.createEl("pre", { text: `第 ${index + 1} 批\n${result}` }));
			if (job.results.length) {
				const synthesis = job.kind === "pptx-synthesis";
				const path = section.createEl("input", { type: "text", placeholder: synthesis ? "综合结果笔记路径" : "分片结果笔记路径" });
				const save = section.createEl("button", { text: synthesis ? "保存综合结果" : "保存已完成分片" });
				save.addEventListener("click", () => {
					if (!path.value.trim()) { new Notice("请填写新笔记路径"); return; }
					const body = [`# ${job.title}`, synthesis ? "以下综合结果基于分片摘要，不能替代原文核对。" : `已完成 ${job.results.length}/${job.chunks.length} 批，以下为各批结果，未自动综合。`, ...job.results.map((result, index) => synthesis ? result : `## 第 ${index + 1} 批\n\n${result}`)].join("\n\n");
					void applyOps(this.app, [{ kind: "write", mode: "create", path: path.value.trim(), content: body }]).then(() => new Notice("分片结果已保存")).catch((error: unknown) => new Notice(`保存失败：${message(error)}`));
				});
			}
		}
	}
}
