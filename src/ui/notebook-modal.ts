import { App, Component, MarkdownRenderer, Modal, Notice, TFile } from "obsidian";
import type DeepSeekVoicePlugin from "../main";
import { runNotebook, type NotebookSource, type StudioAction } from "../notebook/engine";
import { chunkPptxSlides, parsePptx, type PptxSlide } from "../parsers/pptx-parser";
import { parsePdf } from "../parsers/pdf-parser";
import { applyOps } from "../vault-tools";
import { readUrl } from "../web";
import type { BackgroundJob } from "../jobs/job-manager";

type NotebookResult = Awaited<ReturnType<typeof runNotebook>>;
interface StudioState {
	sources: NotebookSource[];
	files: { name: string; slides: PptxSlide[] }[];
	result: NotebookResult | null;
	busy: boolean;
	error: string;
	counter: number;
	listeners: Set<() => void>;
}
const sessions = new WeakMap<DeepSeekVoicePlugin, StudioState>();
function session(plugin: DeepSeekVoicePlugin): StudioState {
	let state = sessions.get(plugin);
	if (!state) {
		state = { sources: [], files: [], result: null, busy: false, error: "", counter: 0, listeners: new Set() };
		sessions.set(plugin, state);
	}
	return state;
}
function notify(state: StudioState): void { for (const listener of state.listeners) listener(); }
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }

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
	private vaultSelect!: HTMLSelectElement;
	private jobUnsubscribe: (() => void) | null = null;
	private renderComponent: Component | null = null;
	private readonly update = (): void => { this.renderSources(); this.renderResult(); };

	constructor(app: App, private readonly plugin: DeepSeekVoicePlugin) {
		super(app);
		this.state = session(plugin);
	}

	onOpen(): void {
		this.modalEl.addClass("dsv-studio-modal");
		const root = this.contentEl;
		root.empty();
		root.createEl("h2", { text: "资料工作台" });
		root.createEl("p", { text: "点击生成会将勾选的资料内容发送到当前设置的 API。请确认资料适合发送。PPTX 图片和 PDF 扫描页不会识别。" });
		const controls = root.createDiv({ cls: "dsv-studio-controls" });
		const current = controls.createEl("button", { text: "添加当前笔记" });
		current.addEventListener("click", () => void this.addCurrent());
		const search = controls.createEl("input", { type: "search", placeholder: "按路径搜索库内笔记" });
		this.vaultSelect = controls.createEl("select");
		search.addEventListener("input", () => this.populateNotes(search.value));
		const add = controls.createEl("button", { text: "添加所选笔记" });
		add.addEventListener("click", () => void this.addPath(this.vaultSelect.value));
		this.populateNotes("");
		const fileLabel = controls.createEl("label", { text: "添加本地 MD / TXT / CSV / PPTX / PDF 文件 " });
		const input = fileLabel.createEl("input", { type: "file" });
		input.accept = ".md,.txt,.csv,.pptx,.pdf";
		input.addEventListener("change", () => void this.addFile(input));
		const web = root.createDiv({ cls: "dsv-studio-web" });
		web.createEl("p", { text: "网页地址或 DOI 会发送给当前配置的服务抓取，需要开启联网功能。提取内容可能被截断，也不代表已获取全文。" });
		const webInput = web.createEl("input", { type: "text", placeholder: "网页 URL 或 DOI（例如 10.1000/example）" });
		const webButton = web.createEl("button", { text: "读取网页或 DOI" });
		webButton.addEventListener("click", () => void this.addWeb(webInput.value, webButton));
		root.createEl("h3", { text: "资料袋" });
		this.sourceEl = root.createDiv({ cls: "dsv-studio-sources" });
		root.createEl("h3", { text: "提问或生成" });
		this.questionEl = root.createEl("textarea", { cls: "dsv-studio-question" });
		this.questionEl.placeholder = "输入问题，或为下面的生成动作补充要求";
		this.questionEl.rows = 3;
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
		for (const file of this.app.vault.getMarkdownFiles().filter((f) => f.path.toLowerCase().includes(term)).slice(0, 200)) {
			this.vaultSelect.createEl("option", { value: file.path, text: file.path });
		}
	}

	private async addCurrent(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== "md") { new Notice("当前没有打开的 Markdown 笔记"); return; }
		await this.addPath(file.path);
	}

	private async addPath(path: string): Promise<void> {
		try {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile) || file.extension !== "md") throw new Error("请选择库内 Markdown 笔记");
			const id = `vault:${file.path}`;
			const source = { id, title: file.basename, location: file.path, content: await this.app.vault.cachedRead(file), enabled: true };
			this.state.sources = this.state.sources.filter((item) => item.id !== id).concat(source);
			notify(this.state);
		} catch (error) { new Notice(message(error)); }
	}

	private async addFile(input: HTMLInputElement): Promise<void> {
		const file = input.files?.[0];
		input.value = "";
		if (!file) return;
		try {
			const extension = file.name.split(".").pop()?.toLowerCase();
			if (extension === "pptx") {
				if (file.size > 50 * 1024 * 1024) throw new Error("PPTX 超过 50 MB");
				const slides = parsePptx(await file.arrayBuffer());
				const identifier = `file:${++this.state.counter}`;
				this.state.sources.push(...slides.map((slide) => ({
					id: `${identifier}:page:${String(slide.page).padStart(5, "0")}`,
					title: `${file.name} 第 ${slide.page} 页`, location: `${file.name} 第 ${slide.page} 页`,
					content: [slide.text, slide.notes ? `备注：\n${slide.notes}` : ""].filter(Boolean).join("\n"), enabled: true,
				})));
				// Do not retain large binary image bytes when the UI only uses extracted text.
				this.state.files.push({ name: file.name, slides: slides.map((slide) => ({ ...slide, images: slide.images.map((image) => ({ path: image.path, data: new Uint8Array() })) })) });
				const empty = slides.filter((slide) => !slide.text.trim() && !slide.notes.trim()).length;
				new Notice(`已读取 ${slides.length} 页文本与备注，其中 ${empty} 页无可提取文字。图片未识别。`);
			} else if (extension === "pdf") {
				if (file.size > 50 * 1024 * 1024) throw new Error("PDF 超过 50 MB");
				const result = await parsePdf(await file.arrayBuffer());
				const identifier = `file:${++this.state.counter}`;
				this.state.sources.push(...result.pages.map((page) => ({
					id: `${identifier}:page:${String(page.page).padStart(5, "0")}`,
					title: `${file.name} 第 ${page.page} 页`, location: `${file.name} 第 ${page.page} 页`,
					content: page.text, enabled: !!page.text.trim(),
				})));
				new Notice(`已读取 ${result.pages.length} 页 PDF，${result.emptyPages.length} 页无可提取文字；扫描页需要 OCR，此处不支持。`);
			} else {
				if (!extension || !["md", "txt", "csv"].includes(extension)) throw new Error("不支持该文件格式");
				if (file.size > 2 * 1024 * 1024) throw new Error("文本文件超过 2 MB");
				this.state.sources.push({ id: `file:${++this.state.counter}`, title: file.name, location: file.name, content: await file.text(), enabled: true });
			}
			notify(this.state);
		} catch (error) { new Notice(`读取失败：${message(error)}`); }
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
			const enqueue = row.createEl("button", { text: "整份 PPT 入队" });
			enqueue.addEventListener("click", () => void this.enqueue(file));
			const remove = row.createEl("button", { text: "移除入队入口" });
			remove.addEventListener("click", () => { this.state.files = this.state.files.filter((item) => item !== file); notify(this.state); });
		}
	}

	private async generate(action: StudioAction): Promise<void> {
		if (this.state.busy) return;
		const question = this.questionEl.value.trim();
		if (action === "chat" && !question) { new Notice("请先输入问题"); return; }
		this.state.busy = true;
		this.state.error = "";
		notify(this.state);
		try {
			// Snapshot the selected source content, so later UI changes do not alter a request in flight.
			const sources = this.state.sources.map((source) => ({ ...source }));
			this.state.result = await runNotebook(this.plugin.settings, sources, action, question);
			this.plugin.recordUsage(this.state.result.usage);
		} catch (error) { this.state.error = message(error); }
		finally { this.state.busy = false; notify(this.state); }
	}

	private renderResult(): void {
		this.statusEl.setText(this.state.busy ? "正在请求，关闭弹窗后会继续；返回此面板可查看。" : this.state.error ? `请求失败：${this.state.error}` : "");
		this.renderComponent?.unload();
		this.renderComponent = null;
		this.resultEl.empty();
		const result = this.state.result;
		if (!result) return;
		const usage = result.usage;
		this.resultEl.createEl("p", { text: `模型 ${result.model} · 缓存命中 ${usage.hit} · 未命中 ${usage.miss} · 输出 ${usage.out} tokens（以接口返回为准）` });
		if (result.partial) this.resultEl.createEl("p", { text: "资料过长，本次仅使用部分检索片段，不能代表已覆盖全文。" });
		if (result.citations.missing) this.resultEl.createEl("p", { text: "回答没有可识别的来源编号，请核对原文。" });
		if (result.citations.invalid.length) this.resultEl.createEl("p", { text: `无效来源编号：${result.citations.invalid.map((n) => `[${n}]`).join(" ")}，请核对原文。` });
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
			const warnings = [result.partial ? "本次仅使用部分检索片段，未覆盖全文。" : "", result.citations.missing ? "回答未提供来源编号。" : "", result.citations.invalid.length ? `无效来源编号：${result.citations.invalid.map((n) => `[${n}]`).join(" ")}。` : ""].filter(Boolean).join("\n");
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
				const path = section.createEl("input", { type: "text", placeholder: "分片结果笔记路径" });
				const save = section.createEl("button", { text: "保存已完成分片" });
				save.addEventListener("click", () => {
					if (!path.value.trim()) { new Notice("请填写新笔记路径"); return; }
					const body = [`# ${job.title}`, `已完成 ${job.results.length}/${job.chunks.length} 批，以下为各批结果，未自动综合。`, ...job.results.map((result, index) => `## 第 ${index + 1} 批\n\n${result}`)].join("\n\n");
					void applyOps(this.app, [{ kind: "write", mode: "create", path: path.value.trim(), content: body }]).then(() => new Notice("分片结果已保存")).catch((error: unknown) => new Notice(`保存失败：${message(error)}`));
				});
			}
		}
	}
}
