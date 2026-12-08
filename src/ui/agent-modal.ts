import { App, MarkdownRenderer, Modal, Notice, setIcon } from "obsidian";
import type DeepSeekVoicePlugin from "../main";
import { ApiError, supportsVision, transcribe } from "../deepseek";
import { commitAgent, continueAgent, followUpAgent, runAgent } from "../agent";
import { buildSkillPrompt, getSkill, SKILLS } from "../skills";
import { SkillMineModal } from "./skill-editor";
import { describeOp } from "../vault-tools";
import { WavRecorder } from "../audio";
import { cropImage, pickImage } from "../image";
import { openCropSheet } from "../crop";
import { FULL_RECT } from "../crop-math";
import { prepareShot } from "../shot";
import { releaseShots, updateStaged } from "../shot-save";
import { claimPendingBatch, completePendingOperation, discardPendingStrict, loadPendingState, markPendingInFlight, pendingBatchActive, releasePendingBatch, resolvePendingUncertain, savePending } from "../pending-store";
import { estimateCost, savedByCache, isEmptyUsage, type Usage } from "../usage";
import { F, isEn, s } from "../i18n";
import { AGENT_STEP_LIMIT, MAX_IMAGES } from "../types";
import type { AgentRunResult, AgentState, AgentStep, PendingOp, PickedImage, StopReason, VoiceContext } from "../types";

const MAX_RECORD_SECONDS = 120;
/** 对话流里最多显示几轮，再早的收起来，免得手机上翻半天 */
const MAX_THREAD_TURNS = 6;

function errorMessage(err: unknown): string {
	if (err instanceof ApiError) return err.message;
	return err instanceof Error ? err.message : String(err);
}

export interface AgentModalOptions {
	presetText?: string;
	autoRun?: boolean;
}

export class AgentModal extends Modal {
	private plugin: DeepSeekVoicePlugin;
	private ctx: VoiceContext;
	private presetText: string;
	private autoRun: boolean;

	private inputEl!: HTMLTextAreaElement;
	private runBtn!: HTMLButtonElement;
	private recBtn: HTMLButtonElement | null = null;
	private recLabel: HTMLElement | null = null;
	private recHint: HTMLElement | null = null;
	private recHintTimer: number | null = null;
	private deckEl!: HTMLElement;
	private chipsEl: HTMLElement | null = null;
	private shotsEl: HTMLElement | null = null;
	private shotBtns: HTMLButtonElement[] = [];
	private paused = false;
	/** 跑的时候用户又说了几句，按顺序排着，等这一轮结束接着发 */
	private queue: string[] = [];
	private stepsEl!: HTMLElement;
	private stepsHead!: HTMLElement;
	private resultEl!: HTMLElement;
	private threadEl: HTMLElement | null = null;
	private badgeEl!: HTMLElement;
	private modeBadgeEl!: HTMLElement;
	private statusDotEl!: HTMLElement;
	private newChatBtn!: HTMLButtonElement;
	/** 技能胶囊条：DOM 一次挂载，点选只切 is-on，绝不重建（安卓上重绘会吞点击） */
	private pillEls = new Map<string, HTMLElement>();
	private busy = false;

	private recorder: WavRecorder | null = null;
	private recTimer: number | null = null;
	private transcribing = false;
	private pending: PendingOp[] = [];
	private queueReady = false;
	private queueBlocked = false;
	private images: PickedImage[] = [];
	private state: AgentState | null = null;
	/** 下一句要顺手告诉模型的补充说明（上一批操作执行了 / 被丢弃了） */
	private appliedNote = "";
	private visionHinted = false;
	/** 没开启归档时只提醒一次，别每次加图都弹 */
	private shotHinted = false;
	private stepCount = 0;
	/** 上传的文本附件，随下一条指令一起发 */
	private fileCtx: { name: string; text: string } | null = null;
	private fileChipEl: HTMLElement | null = null;

	constructor(app: App, plugin: DeepSeekVoicePlugin, ctx: VoiceContext, options: AgentModalOptions = {}) {
		super(app);
		this.plugin = plugin;
		this.ctx = ctx;
		this.presetText = options.presetText ?? "";
		this.autoRun = options.autoRun ?? false;
	}

	onOpen(): void {
		this.modalEl.addClass("dsv-modal");
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("dsv-content");

		// —— 抬头：标题 + 当前模式徽章 + 后台状态灯 + 新对话 ——
		const head = contentEl.createDiv({ cls: "dsv-head" });
		const headTop = head.createDiv({ cls: "dsv-head-top" });
		const titleWrap = headTop.createDiv({ cls: "dsv-titlewrap" });
		titleWrap.createDiv({ cls: "dsv-title", text: s("amTitle") });
		this.modeBadgeEl = titleWrap.createDiv({ cls: "dsv-modebadge" });
		const tools = headTop.createDiv({ cls: "dsv-head-tools" });
		this.statusDotEl = tools.createDiv({ cls: "dsv-status is-idle" });
		this.statusDotEl.setAttribute("title", isEn() ? "No background task" : "当前没有后台任务");
		this.newChatBtn = tools.createEl("button", { cls: "dsv-newchat", text: s("amNewChat") });
		this.newChatBtn.addEventListener("click", () => void this.newChat());
		const where = this.ctx.file ? this.ctx.file.path : isEn() ? "no note open" : "当前没有打开的笔记";
		head.createDiv({
			cls: "dsv-sub",
			text: isEn() ? `${where} · web access · reads and writes this vault` : `${where} · 可联网 · 可读写本库`,
		});
		this.badgeEl = head.createDiv({ cls: "dsv-badge" });

		// 顶部横向技能胶囊条，替换掉原来会抖动的右侧竖排
		this.buildSkillStrip(head);

		const body = contentEl.createDiv({ cls: "dsv-body" });
		const main = body.createDiv({ cls: "dsv-main" });

		this.buildSuggestions(main);
		this.buildComposer(main);

		this.stepsHead = main.createDiv({ cls: "dsv-steps-head" });
		this.stepsEl = main.createDiv({ cls: "dsv-steps" });
		this.resultEl = main.createDiv({ cls: "dsv-result" });

		const footer = contentEl.createDiv({ cls: "dsv-footer" });
		const closeBtn = footer.createEl("button", { cls: "dsv-btn-quiet", text: s("amClose") });
		closeBtn.addEventListener("click", () => this.close());
		this.runBtn = footer.createEl("button", { cls: "mod-cta dsv-btn-main", text: s("amRun") });
		this.runBtn.addEventListener("click", () => {
			if (this.busy) {
				this.paused = true;
				this.runBtn.setText(isEn() ? "Pausing…" : "正在暂停…");
				return;
			}
			void this.run();
		});

		this.autoGrow();
		this.syncHead();
		this.syncModeBadge();
		void this.restoreQueue();

		window.setTimeout(() => {
			if (this.presetText) {
				this.inputEl.focus();
				this.inputEl.setSelectionRange(this.presetText.length, this.presetText.length);
			}
			if (this.autoRun && this.presetText.trim()) void this.run();
		}, 60);
	}

	onClose(): void {
		this.stopTimer();
		if (this.recorder) {
			void this.recorder.cancel();
			this.recorder = null;
		}
		// 只在没有后台任务时才熄灯：接了 Codex 的 PPT 队列后，关弹窗不该把进度环灭掉
		if (!this.plugin.hasBackgroundJobs?.()) this.plugin.setFabRunning(false);
		this.contentEl.empty();
	}

	/** 顶部胶囊条：定高、可横滑、点选只切类名 */
	private buildSkillStrip(parent: HTMLElement): void {
		const strip = parent.createDiv({ cls: "dsv-strip" });
		const scroller = strip.createDiv({ cls: "dsv-strip-scroll" });
		this.pillEls.clear();
		for (const sk of SKILLS) {
			const on = this.plugin.settings.currentSkillId === sk.id;
			const b = scroller.createEl("button", {
				cls: `dsv-pill${on ? " is-on" : ""}`,
				text: `${sk.icon} ${sk.name}`,
			});
			b.setAttribute("title", `${sk.name} · ${sk.desc}`);
			// data-skill 决定配色：浅色/深色两套墨色表都在 CSS 里，不再内联色值
			b.dataset.skill = sk.id;
			b.addEventListener("click", () => this.selectSkill(sk.id));
			this.pillEls.set(sk.id, b);
		}
		const notebook = scroller.createEl("button", { cls: "dsv-pill", text: isEn() ? "Studio" : "资料工作台" });
		notebook.dataset.skill = "notebook";
		notebook.setAttribute("title", isEn() ? "Open source workspace" : "打开资料工作台");
		notebook.addEventListener("click", () => this.plugin.openNotebook());
		// 右侧渐隐，暗示还能往右滑
		const fade = strip.createDiv({ cls: "dsv-strip-fade" });
		fade.setAttribute("aria-hidden", "true");
		const edit = strip.createEl("button", { cls: "dsv-pill-edit", text: "✎" });
		edit.setAttribute("title", isEn() ? "Edit my additions" : "编辑「我的补充」");
		edit.addEventListener("click", () => {
			new SkillMineModal(this.plugin, this.plugin.settings.currentSkillId, () => this.syncModeBadge()).open();
		});
	}

	private selectSkill(id: string): void {
		if (this.plugin.settings.currentSkillId === id) return;
		this.plugin.settings.currentSkillId = id;
		void this.plugin.saveSettings();
		// 只改类名：不 empty()、不重建，正在响应点击的这个按钮节点始终在 DOM 上
		for (const [key, el] of this.pillEls) el.toggleClass("is-on", key === id);
		this.syncModeBadge();
	}

	private syncModeBadge(): void {
		const skill = getSkill(this.plugin.settings.currentSkillId);
		this.modeBadgeEl.setText(`${skill.icon} ${skill.name}`);
		// 配色同样交给 data-skill 的双主题色表，避免深浅主题下手写色值发闷
		this.modeBadgeEl.dataset.skill = skill.id;
	}

	/** 示例指令：只在还没开始对话时露出来，有轮次就收起，把注意力留给工作区 */
	private buildSuggestions(parent: HTMLElement): void {
		const chips = parent.createDiv({ cls: "dsv-chips" });
		this.chipsEl = chips;
		for (const text of s("amSamples").split("\n")) {
			const chip = chips.createEl("button", { cls: "dsv-chip", text });
			chip.addEventListener("click", () => {
				this.inputEl.value = text;
				this.inputEl.focus();
				this.autoGrow();
			});
		}
	}

	/**
	 * 输入区：一整张「静谧工作卡」。
	 * 托盘 + 输入框 + 工具坞收在同一个容器里，只有一个外边框和一圈呼吸光环，
	 * 不再是三段表单往上堆。右侧空位留给 NotebookLM Studio 按钮（Codex 接入）。
	 */
	private buildComposer(parent: HTMLElement): void {
		const composer = parent.createDiv({ cls: "dsv-composer" });

		// Source Deck：图片缩略图与文件胶囊统一收在输入框正上方
		this.deckEl = composer.createDiv({ cls: "dsv-deck is-empty" });
		this.shotsEl = this.deckEl.createDiv({ cls: "dsv-shot-list is-empty" });
		this.fileChipEl = this.deckEl.createDiv({ cls: "dsv-filechip is-empty" });

		this.inputEl = composer.createEl("textarea", { cls: "dsv-input" });
		this.inputEl.rows = 4;
		this.inputEl.placeholder = s("amPlaceholder");
		this.inputEl.value = this.presetText;
		this.inputEl.addEventListener("input", () => this.autoGrow());
		this.inputEl.addEventListener("keydown", (evt: KeyboardEvent) => {
			if (evt.key === "Enter" && (evt.metaKey || evt.ctrlKey)) {
				evt.preventDefault();
				void this.run();
			}
		});

		const dock = composer.createDiv({ cls: "dsv-dock" });
		const fileInput = dock.createEl("input", { type: "file" });
		fileInput.addClass("dsv-file-input");
		fileInput.accept = ".md,.markdown,.txt,.csv,.json";

		const cam = this.dockButton(dock, "camera", s("amCamera"), () => void this.addImage(true));
		const gal = this.dockButton(dock, "image", s("amGallery"), () => void this.addImage(false));
		const fileBtn = this.dockButton(dock, "paperclip", isEn() ? "File" : "文件", () => fileInput.click());
		fileInput.addEventListener("change", () => void this.attachFile(fileInput));
		this.shotBtns = [cam, gal, fileBtn];
		this.dockButton(dock, "book-open", isEn() ? "Studio" : "资料", () => this.plugin.openNotebook());

		if (this.plugin.settings.asrEnabled) {
			const rec = dock.createEl("button", { cls: "dsv-dock-btn" });
			setIcon(rec, "mic");
			this.recLabel = rec.createSpan({ cls: "dsv-dock-label", text: s("vmStart") });
			this.recBtn = rec;
			rec.addEventListener("click", () => void this.toggleRecord());
		}

		// 录音提示：常态不显示，只在录音中/出错/刚转写时露一行
		this.recHint = composer.createDiv({ cls: "dsv-rechint" });
		this.recHint.setText(
			isEn()
				? `Say what it should do, then tap again (max ${MAX_RECORD_SECONDS}s).`
				: `说清楚要它做什么，说完再点一下（最长 ${MAX_RECORD_SECONDS} 秒）。`
		);
	}

	/** 录音提示按需显隐：平时那行字纯占地方 */
	private showRecHint(text: string, autoHideMs?: number): void {
		if (!this.recHint) return;
		this.recHint.setText(text);
		this.recHint.addClass("is-on");
		if (this.recHintTimer !== null) window.clearTimeout(this.recHintTimer);
		if (autoHideMs) {
			this.recHintTimer = window.setTimeout(() => {
				this.recHintTimer = null;
				this.recHint?.removeClass("is-on");
			}, autoHideMs);
		}
	}

	private hideRecHint(): void {
		if (this.recHintTimer !== null) {
			window.clearTimeout(this.recHintTimer);
			this.recHintTimer = null;
		}
		this.recHint?.removeClass("is-on");
	}

	private dockButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
		const b = parent.createEl("button", { cls: "dsv-dock-btn" });
		setIcon(b, icon);
		b.createSpan({ cls: "dsv-dock-label", text: label });
		b.addEventListener("click", onClick);
		return b;
	}

	private recText(text: string): void {
		if (this.recLabel) this.recLabel.setText(text);
		else this.recBtn?.setText(text);
	}

	/** 上传一个文本类文件（md / txt / csv / json），内容随这一句一起发出去 */
	private async attachFile(input: HTMLInputElement): Promise<void> {
		const file = input.files?.[0];
		input.value = "";
		if (!file) return;
		if (file.size > 2 * 1024 * 1024) {
			new Notice(isEn() ? "File is larger than 2 MB." : "文件超过 2 MB，先截一段再上传。");
			return;
		}
		try {
			const text = await file.text();
			this.fileCtx = { name: file.name, text: text.slice(0, 60000) };
			this.renderFileChip();
		} catch {
			new Notice(isEn() ? "Could not read that file." : "读不了这个文件。");
		}
	}

	private renderFileChip(): void {
		if (!this.fileChipEl) return;
		this.fileChipEl.empty();
		if (!this.fileCtx) {
			this.fileChipEl.addClass("is-empty");
			this.syncDeck();
			return;
		}
		this.fileChipEl.removeClass("is-empty");
		this.fileChipEl.createSpan({ text: `📄 ${this.fileCtx.name}` });
		const x = this.fileChipEl.createEl("button", { cls: "dsv-filechip-x", text: "×" });
		x.addEventListener("click", () => {
			this.fileCtx = null;
			this.renderFileChip();
		});
		this.syncDeck();
	}

	/** 托盘空的时候整体收起，不占输入框上面的空间 */
	private syncDeck(): void {
		const empty = this.images.length === 0 && !this.fileCtx;
		this.deckEl.toggleClass("is-empty", empty);
	}

	/** 上次没执行完的写操作：手机上 App 被系统杀掉也能接着用 */
	private async restoreQueue(): Promise<void> {
		this.queueReady = false;
		try {
			const id = this.plugin.manifest.id;
			const saved = await loadPendingState(this.app, id);
			if (pendingBatchActive(this.app, id)) {
				this.queueBlocked = true;
				this.renderBlockedQueue("另一窗口正在执行队列，请等待完成后刷新。", false, true);
				return;
			}
			this.pending = saved.ops;
			if (this.plugin.agentSession) this.plugin.agentSession.pending = saved.ops;
			if (this.state) this.state.pending = saved.ops;
			if (saved.inFlight) {
				this.queueBlocked = true;
				this.renderBlockedQueue("上次操作执行状态不明，可能已写入。请先检查目标笔记或文件，再决定如何处理；不会自动重试。", saved.ops.length > 0, false);
				return;
			}
			this.queueBlocked = false;
			if (!this.state) this.adoptSession();
			if (saved.ops.length) this.renderTurn(null, F.restored(saved.ops.length), saved.ops, "done");
		} catch (error) {
			this.queueBlocked = true;
			this.renderBlockedQueue(`无法读取待执行队列：${errorMessage(error)}。请检查目标和存档，避免重复执行。`, false, false);
		} finally { this.queueReady = true; }
	}

	private renderBlockedQueue(reason: string, canResolveItem: boolean, active: boolean): void {
		this.resultEl.empty();
		this.resultEl.createDiv({ cls: "dsv-error", text: reason });
		if (this.pending.length) this.resultEl.createEl("p", { text: `状态不明的首项：${describeOp(this.pending[0])}` });
		const bar = this.resultEl.createDiv({ cls: "dsv-actions" });
		const refresh = bar.createEl("button", { text: "重新检查队列" });
		refresh.addEventListener("click", () => void this.restoreQueue());
		if (active) return;
		if (canResolveItem) {
			const resolve = bar.createEl("button", { text: "已检查目标，丢弃状态不明的首项" });
			resolve.addEventListener("click", () => void this.resolveUncertain());
		}
		const discard = bar.createEl("button", { text: "已检查目标，丢弃整个队列" });
		discard.addEventListener("click", () => void this.discardBlocked());
	}

	private async resolveUncertain(): Promise<void> {
		try {
			const remaining = await resolvePendingUncertain(this.app, this.plugin.manifest.id);
			this.pending = remaining;
			if (this.state) this.state.pending = remaining;
			if (this.plugin.agentSession) this.plugin.agentSession.pending = remaining;
			await this.restoreQueue();
			new Notice("已丢弃状态不明的首项；其余操作仍需确认。");
		} catch (error) { new Notice(`处理失败：${errorMessage(error)}`); }
	}

	private async discardBlocked(): Promise<void> {
		try {
			await discardPendingStrict(this.app, this.plugin.manifest.id, true);
			this.pending = [];
			if (this.state) this.state.pending = [];
			if (this.plugin.agentSession) this.plugin.agentSession.pending = [];
			await this.restoreQueue();
			new Notice("已丢弃整个待执行队列。");
		} catch (error) { new Notice(`丢弃失败：${errorMessage(error)}`); }
	}

	private queueAvailable(): boolean {
		if (!this.queueReady || this.queueBlocked || pendingBatchActive(this.app, this.plugin.manifest.id)) {
			new Notice("队列仍在检查、执行中或需要先处理状态不明的操作。");
			return false;
		}
		return true;
	}

	/** 关掉弹窗再打开，还是同一段对话 —— 用户不必把背景重讲一遍 */
	private adoptSession(): void {
		const saved = this.plugin.agentSession;
		if (!saved || !saved.messages.length) return;
		this.state = saved;
		this.pending = saved.pending ?? [];
		this.renderTurn(null, F.resumed(saved.turns ?? 1), this.pending, "done");
	}

	/** 抬头上的「第几轮 / 新对话」和输入框提示，都跟着当前有没有对话走 */
	private syncHead(): void {
		const turns = this.state?.turns ?? 0;
		this.badgeEl.setText(turns > 1 ? F.turnsHint(turns) : "");
		this.badgeEl.toggleClass("is-empty", turns <= 1);
		this.newChatBtn.toggleClass("is-hidden", !this.state);
		// 已经聊过就收起示例芯片，把注意力留给工作区
		this.chipsEl?.toggleClass("is-hidden", turns > 0);
		this.inputEl.placeholder = this.state ? s("amPlaceholderNext") : s("amPlaceholder");
		if (!this.busy) this.runBtn.setText(this.state ? s("amSend") : s("amRun"));
	}

	private async discard(): Promise<void> {
		if (!this.queueAvailable()) return;
		const n = this.pending.length;
		try { await discardPendingStrict(this.app, this.plugin.manifest.id); }
		catch (error) { this.showError(`无法丢弃队列：${errorMessage(error)}`); await this.restoreQueue(); return; }
		this.pending = [];
		if (this.state) this.state.pending = [];
		this.appliedNote = n ? F.discardedForModel(n) : "";
		this.renderTurn(null, F.discardedContinue(n), [], "done");
		this.syncHead();
	}

	private async newChat(): Promise<void> {
		if (this.busy || !this.queueAvailable()) return;
		this.state = null;
		this.plugin.agentSession = null;
		this.appliedNote = "";
		this.threadEl = null;
		this.resultEl.empty();
		this.stepsEl.empty();
		this.stepsHead.setText("");
		this.stepCount = 0;
		this.inputEl.value = "";
		// 没写进任何笔记的暂存图跟着对话一起丢掉，Vault 里本来就还没有它们
		if (!this.pending.length) {
			releaseShots(this.images.map((image) => image.token).filter((token): token is string => !!token));
			this.images = [];
			this.renderShots();
		}
		this.autoGrow();
		this.syncHead();
		// 待确认的写操作是真实排好的，开新对话不等于丢弃它们
		if (this.pending.length) this.renderTurn(null, F.newChatKept(this.pending.length), this.pending, "done");
		else new Notice(F.newChatStarted());
		this.inputEl.focus();
	}

	private usageText(usage: Usage, model: string): string {
		const cost = estimateCost(usage, model).toFixed(4);
		const saved = savedByCache(usage, model).toFixed(4);
		return F.usageLine(usage.hit, usage.miss, usage.out, cost, saved);
	}

	private async addImage(useCamera: boolean): Promise<void> {
		if (this.busy) return;
		if (this.images.length >= MAX_IMAGES) {
			new Notice(F.imageLimit(MAX_IMAGES), 5000);
			return;
		}
		try {
			const picked = await pickImage(useCamera);
			if (!picked) return;
			const ready = await prepareShot(this.app, picked, {
				crop: this.plugin.settings.cropShot,
				save: this.plugin.settings.shotToNote,
				onSavePref: async (value) => {
					this.plugin.settings.shotToNote = value;
					await this.plugin.saveSettings();
				},
			});
			if (!ready) return;
			this.images.push(ready);
			this.renderShots();
			// 图只在内存里等着：先说清楚它还没进库，写进哪篇笔记才归到哪
			if (ready.token) new Notice(F.shotStaged(this.images.length), 4000);
			if (!this.plugin.settings.shotToNote && !this.shotHinted) {
				this.shotHinted = true;
				new Notice(F.shotOffHint(), 9000);
			}
			if (!this.visionHinted && !supportsVision(this.plugin.settings.model)) {
				this.visionHinted = true;
				new Notice(F.visionSwap(), 7000);
			}
		} catch (err) {
			new Notice(F.imageFail(err instanceof Error ? err.message : String(err)), 8000);
		}
	}

	private renderShots(): void {
		if (!this.shotsEl) return;
		this.shotsEl.empty();
		this.shotsEl.toggleClass("is-empty", this.images.length === 0);

		this.images.forEach((img, index) => {
			const cell = this.shotsEl?.createDiv({ cls: "dsv-shot" });
			if (!cell) return;
			const thumb = cell.createEl("img", {
				cls: "dsv-shot-img",
				attr: { src: img.dataUrl, alt: img.name },
			});
			thumb.setAttribute("title", s("cropRedo"));
			thumb.addEventListener("click", () => void this.recrop(index));
			if (img.token) {
				// 「待归档」：用户一眼能看出这张图还没落到任何笔记里
				const tag = cell.createSpan({ cls: "dsv-shot-tag", text: isEn() ? "staged" : "待归档" });
				tag.setAttribute("title", isEn() ? "Archived with whichever note you finally write" : "随最终写入的笔记自动归类");
			}
			const del = cell.createEl("button", { cls: "dsv-shot-x", text: "×" });
			del.setAttribute("aria-label", s("amClose"));
			del.addEventListener("click", () => {
				this.images.splice(index, 1);
				this.renderShots();
			});
		});
		this.syncDeck();
	}

	/** 点缩略图重开框选：以未裁的原图为底，反复改也不会越裁越糊 */
	private async recrop(index: number): Promise<void> {
		const current = this.images[index];
		if (!current || this.busy) return;
		const base = current.original ?? current.dataUrl;
		const choice = await openCropSheet(base, current.crop ?? FULL_RECT, this.plugin.settings.shotToNote);
		if (!choice) return;
		// 暂存池里换掉同一张，占位符不变；磁盘上还没有它，不用改文件
		this.images[index] = updateStaged(await cropImage(base, choice.rect, current));
		this.renderShots();
	}

	private autoGrow(): void {
		this.inputEl.setCssProps({ height: `${Math.min(this.inputEl.scrollHeight + 2, 220)}px` });
	}

	private setBusy(busy: boolean, label?: string): void {
		this.busy = busy;
		// 跑的时候按钮变成「暂停」：随时能按，按了就等这一轮跑完停下，状态全留着
		this.runBtn.disabled = false;
		this.runBtn.setText(
			busy ? (this.paused ? (isEn() ? "Pausing…" : "正在暂停…") : isEn() ? "Pause" : "暂停") : label ?? (this.state ? s("amSend") : s("amRun"))
		);
		this.runBtn.toggleClass("is-pause", busy);
		if (busy) this.paused = false;
		for (const btn of this.shotBtns) btn.disabled = busy;
		this.modalEl.toggleClass("is-busy", busy);
		// 后台状态灯 + 悬浮球外圈：跑动时有脉冲，不用点开弹窗也知道在干活
		this.statusDotEl.toggleClass("is-running", busy);
		this.statusDotEl.toggleClass("is-idle", !busy);
		this.statusDotEl.setAttribute(
			"title",
			busy ? (isEn() ? "Working…" : "正在跑…") : isEn() ? "No background task" : "当前没有后台任务"
		);
		this.plugin.setFabRunning(busy);
	}

	private startTimer(): void {
		this.stopTimer();
		this.recTimer = window.setInterval(() => {
			const seconds = Math.floor(this.recorder?.elapsedSeconds ?? 0);
			this.recText(F.recElapsed(seconds));
			if (seconds >= MAX_RECORD_SECONDS) void this.finishRecording();
		}, 250);
	}

	private stopTimer(): void {
		if (this.recTimer !== null) {
			window.clearInterval(this.recTimer);
			this.recTimer = null;
		}
	}

	private async toggleRecord(): Promise<void> {
		if (this.transcribing) return;
		if (this.recorder?.recording) {
			await this.finishRecording();
			return;
		}
		this.recorder = new WavRecorder();
		try {
			await this.recorder.start({ maxSeconds: MAX_RECORD_SECONDS });
			this.recText(F.recElapsed(0));
			this.recBtn?.addClass("is-recording");
			this.showRecHint(s("vmRecording"));
			this.startTimer();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.recorder = null;
			new Notice(F.micFail(msg), 8000);
			this.showRecHint(F.micFailHint());
		}
	}

	private async finishRecording(): Promise<void> {
		const recorder = this.recorder;
		if (!recorder || this.transcribing) return;
		this.stopTimer();
		this.transcribing = true;
		this.recText(s("vmTranscribing"));
		this.hideRecHint();
		this.recBtn?.removeClass("is-recording");
		if (this.recBtn) this.recBtn.disabled = true;

		try {
			const wav = await recorder.stop();
			this.recorder = null;
			const text = await transcribe(this.plugin.settings, wav);
			const existing = this.inputEl.value.trim();
			this.inputEl.value = existing ? `${existing}\n${text}` : text;
			this.autoGrow();
			this.inputEl.focus();
			this.showRecHint(s("vmTranscribed"), 3200);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.recorder = null;
			new Notice(msg, 8000);
			this.showRecHint(msg);
		} finally {
			this.transcribing = false;
			if (this.recBtn) {
				this.recBtn.disabled = false;
				this.recText(s("vmStart"));
				this.recBtn.removeClass("is-recording");
			}
		}
	}

	private addStep(step: AgentStep): void {
		const row = this.stepsEl.createDiv({ cls: `dsv-step${step.ok ? "" : " is-error"}` });
		row.createSpan({ cls: "dsv-step-dot" });
		row.createSpan({ cls: "dsv-step-text", text: step.label });
		this.stepsEl.scrollTop = this.stepsEl.scrollHeight;
		this.stepCount += 1;
		this.stepsHead.setText(F.stepsUsed(this.stepCount, this.stepBudget()));
	}

	private stepBudget(): number {
		const n = Number(this.plugin.settings.agentMaxSteps) || 8;
		return Math.max(1, Math.min(AGENT_STEP_LIMIT, n));
	}

	private showError(message: string): void {
		// 只清掉按钮和上一次的错误，上面的对话记录留着
		this.clearActions();
		const box = this.resultEl.createDiv({ cls: "dsv-error" });
		box.setText(message);
		if (message.includes("API Key") || message.includes("401") || message.includes("API key")) {
			const btn = box.createEl("button", { text: s("amKey") });
			btn.addEventListener("click", () => {
				this.close();
				this.plugin.openSettings();
			});
		}
	}

	private async run(): Promise<void> {
		if (!this.queueAvailable()) return;
		if (this.busy) {
			// 正在跑的时候用户又说了话：排进队列，这一轮结束自动发出去，不打断当前步骤
			const queued = this.inputEl.value.trim();
			if (queued) {
				this.queue.push(queued);
				this.inputEl.value = "";
				this.autoGrow();
				new Notice(isEn() ? `Queued (${this.queue.length}) — sent when this round ends` : `已排队（${this.queue.length} 条），这轮跑完就接着发`);
			}
			return;
		}
		const typed = this.inputEl.value.trim();
		// 只拍了图、没说要求：给它一个稳妥的默认动作
		const filePart = this.fileCtx ? `【附件：${this.fileCtx.name}】\n${this.fileCtx.text}` : "";
		const instruction = [typed || (this.images.length ? s("amPhotoOnly") : ""), filePart].filter((x) => !!x).join("\n\n");
		if (!instruction) {
			new Notice(s("amEmpty"));
			this.inputEl.focus();
			return;
		}

		const state = this.state;
		const before = state ? { ...state.usage } : null;
		const note = this.appliedNote;
		this.appliedNote = "";

		this.stepsEl.empty();
		this.stepCount = 0;
		this.stepsHead.setText("");
		this.setBusy(true);

		try {
			const images = this.images.map((img) => img.dataUrl);
			// 图片此刻只在内存里，交给模型的是占位符；落盘时再换成真实路径
			const shots = this.images.map((img) => img.token).filter((token): token is string => !!token);
			const onStep = (step: AgentStep): void => this.addStep(step);
			const hooks = {
				shouldStop: () => this.paused,
				onCheckpoint: (next: AgentState) => {
					this.state = next;
					this.plugin.agentSession = next;
					void this.plugin.persistSession(next);
				},
			};
			// 当前功能（学 / 文 / 帐 …）合成的提示词块：基座 + 用户的补充
			const skill = getSkill(this.plugin.settings.currentSkillId);
			const skillBlock = buildSkillPrompt(skill, this.plugin.settings.skillMine?.[skill.id]);
			// 已经在对话里就接着说（上文都在），没有才新开一段
			const result = state
				? await followUpAgent(this.app, this.plugin.settings, state, this.ctx, instruction, {
						images,
						shots,
						note,
						onStep,
						skillBlock,
						...hooks,
				  })
				: await runAgent(this.app, this.plugin.settings, this.ctx, instruction, {
						images,
						shots,
						pending: this.pending,
						onStep,
						skillBlock,
						...hooks,
				  });

			// 图已经发出去了，清掉缩略图，免得下一句又带同一张
			this.images = [];
			this.renderShots();
			this.applyResult(instruction, result, before);
		} catch (err) {
			this.showError(errorMessage(err));
		} finally {
			this.setBusy(false);
			if (this.paused) {
				this.paused = false;
				new Notice(isEn() ? "Paused — your next message continues from here" : "已暂停，接着说的话会从断点往下跑…");
			}
			const next = this.queue.shift();
			if (next) {
				this.inputEl.value = next;
				this.autoGrow();
				void this.run();
			}
		}
		this.syncHead();
	}

	/** 一次运行的结果落到界面上：对话流里追加一轮，按钮跟着换 */
	private applyResult(ask: string, result: AgentRunResult, before: Usage | null): void {
		this.state = result.state;
		this.plugin.agentSession = result.state;
		this.pending = result.pending;
		// 接口给的是这一段对话的累计用量，账本只记这一轮新增的
		const delta = before
			? {
					hit: result.usage.hit - before.hit,
					miss: result.usage.miss - before.miss,
					out: result.usage.out - before.out,
			  }
			: result.usage;
		this.plugin.recordUsage(delta);
		void savePending(this.app, this.plugin.manifest.id, this.pending);
		this.renderTurn(ask, result.reply, result.pending, result.stopped, delta, result.model);
		this.syncHead();
	}

	private async runMore(): Promise<void> {
		if (this.busy || !this.state || !this.queueAvailable()) return;
		const before = { ...this.state.usage };
		this.setBusy(true);
		try {
			const result = await continueAgent(this.app, this.plugin.settings, this.state, {
				onStep: (step) => this.addStep(step),
			});
			this.state = result.state;
			this.plugin.agentSession = result.state;
			this.pending = result.pending;
			// 续跑返回的是累计用量，这里只记新增那几步，避免和上一轮重复计账
			const delta = {
				hit: result.usage.hit - before.hit,
				miss: result.usage.miss - before.miss,
				out: result.usage.out - before.out,
			};
			this.plugin.recordUsage(delta);
			void savePending(this.app, this.plugin.manifest.id, this.pending);
			// 续跑是同一条回答的延续，就地更新，不另起一轮
			this.updateLastTurn(result.reply, result.pending, result.stopped, delta, result.model);
		} catch (err) {
			this.showError(errorMessage(err));
		} finally {
			this.setBusy(false);
			if (this.paused) {
				this.paused = false;
				new Notice(isEn() ? "Paused — your next message continues from here" : "已暂停，接着说的话会从断点往下跑…");
			}
			const next = this.queue.shift();
			if (next) {
				this.inputEl.value = next;
				this.autoGrow();
				void this.run();
			}
		}
		this.syncHead();
	}

	private ensureThread(): HTMLElement {
		if (!this.threadEl || !this.threadEl.isConnected) {
			this.resultEl.empty();
			this.threadEl = this.resultEl.createDiv({ cls: "dsv-thread" });
		}
		return this.threadEl;
	}

	/** 按钮和错误条每轮重画，对话记录不动 */
	private clearActions(): void {
		for (const el of Array.from(this.resultEl.querySelectorAll(".dsv-actions, .dsv-ops, .dsv-error"))) {
			el.remove();
		}
	}

	private lastTurn(): HTMLElement | null {
		return (this.threadEl?.lastElementChild as HTMLElement | undefined) ?? null;
	}

	/**
	 * 回答区：先用 Obsidian 官方的 MarkdownRenderer 渲染成原生富文本
	 * （标题、表格、Callout、Mermaid、公式、双链都能点），旁边留一个「源码」开关。
	 * 渲染不可用（老版本 / 测试桩）时退回纯文本，不让整条链路挂掉。
	 */
	private renderReply(host: HTMLElement, markdown: string): void {
		host.empty();
		host.addClass("is-md");
		const rendered = host.createDiv({ cls: "dsv-md" });
		const source = host.createEl("pre", { cls: "dsv-md-src" });
		source.setText(markdown);
		source.addClass("is-hidden");

		let renderedOk = false;
		try {
			const api = MarkdownRenderer as unknown as
				| { render?: (app: App, md: string, el: HTMLElement, path: string, comp: unknown) => Promise<void> }
				| undefined;
			if (api && typeof api.render === "function") {
				renderedOk = true;
				void api
					.render(this.app, markdown, rendered, this.ctx.file?.path ?? "", this.plugin)
					.catch(() => {
						rendered.empty();
						rendered.setText(markdown);
					});
			}
		} catch {
			renderedOk = false;
		}
		if (!renderedOk) rendered.setText(markdown);

		const bar = host.createDiv({ cls: "dsv-md-bar" });
		const toggle = bar.createEl("button", { cls: "dsv-md-toggle", text: isEn() ? "Markdown" : "源码" });
		toggle.addEventListener("click", () => {
			const showSource = source.hasClass("is-hidden");
			source.toggleClass("is-hidden", !showSource);
			rendered.toggleClass("is-hidden", showSource);
			toggle.toggleClass("is-source", showSource);
			toggle.setText(showSource ? (isEn() ? "Back to layout" : "返回排版") : isEn() ? "Markdown" : "源码");
		});
	}

	/** 对话流追加一轮：你说的话 + 它答的话；早于 6 轮的收起，手机上不至于翻半天 */
	private renderTurn(
		ask: string | null,
		reply: string,
		pending: PendingOp[],
		stopped: StopReason,
		usage?: Usage,
		model?: string
	): void {
		const thread = this.ensureThread();
		this.clearActions();

		const turn = thread.createDiv({ cls: ask ? "dsv-turn" : "dsv-turn is-note" });
		if (ask) {
			const row = turn.createDiv({ cls: "dsv-ask" });
			row.createSpan({ cls: "dsv-ask-label", text: F.you() });
			row.createSpan({ cls: "dsv-ask-text", text: ask });
		}
		this.renderReply(turn.createDiv({ cls: "dsv-reply" }), reply);
		if (usage && model && !isEmptyUsage(usage)) {
			turn.createDiv({ cls: "dsv-usage", text: this.usageText(usage, model) });
		}

		while (thread.children.length > MAX_THREAD_TURNS) {
			const oldest = thread.firstElementChild;
			if (!oldest) break;
			oldest.remove();
		}

		this.renderActions(reply, pending, stopped);
		turn.scrollIntoView({ block: "nearest" });
	}

	/** 续跑：同一轮回答换掉，不新起一轮 */
	private updateLastTurn(reply: string, pending: PendingOp[], stopped: StopReason, usage?: Usage, model?: string): void {
		const turn = this.lastTurn();
		this.clearActions();
		if (turn) {
			const body = turn.querySelector<HTMLElement>(".dsv-reply");
			if (body) this.renderReply(body, reply);
			turn.querySelector(".dsv-usage")?.remove();
			if (usage && model && !isEmptyUsage(usage)) {
				turn.createDiv({ cls: "dsv-usage", text: this.usageText(usage, model) });
			}
		}
		this.renderActions(reply, pending, stopped);
	}

	private renderActions(reply: string, pending: PendingOp[], stopped: StopReason): void {
		if (pending.length) {
			const box = this.resultEl.createDiv({ cls: "dsv-ops" });
			box.createDiv({ cls: "dsv-ops-title", text: F.pendingOps(pending.length) });
			for (const op of pending) {
				const row = box.createDiv({ cls: `dsv-op is-${op.kind}` });
				row.createSpan({ cls: "dsv-op-dot" });
				row.createSpan({ cls: "dsv-op-text", text: describeOp(op) });
			}
		}

		const bar = this.resultEl.createDiv({ cls: "dsv-actions" });
		if (pending.length) {
			const go = bar.createEl("button", { cls: "mod-cta dsv-btn-main", text: s("amCommit") });
			go.addEventListener("click", () => void this.commit(go));
		}

		// 不管答完没答完都留一个「接着问」：之前答完只剩复制，对话就断在这儿
		const ask = bar.createEl("button", { text: s("amAsk") });
		ask.addClass("dsv-btn-main");
		if (!pending.length) ask.addClass("mod-cta");
		ask.addEventListener("click", () => this.focusAsk());

		if (stopped !== "done") {
			const more = bar.createEl("button", { text: s("amContinue") });
			more.addEventListener("click", () => void this.runMore());
		}
		const copy = bar.createEl("button", { text: s("amCopyReply") });
		copy.addEventListener("click", () => {
			void navigator.clipboard
				.writeText(reply)
				.then(() => new Notice(s("vmCopied")))
				.catch(() => new Notice(s("vmCopyFail")));
		});
		if (pending.length) {
			const drop = bar.createEl("button", { text: s("amDiscard") });
			drop.addEventListener("click", () => void this.discard());
		}
	}

	private focusAsk(): void {
		this.inputEl.focus();
		this.inputEl.scrollIntoView({ block: "center", behavior: "smooth" });
	}

	private async commit(btn: HTMLButtonElement): Promise<void> {
		if (this.busy || !this.pending.length || !this.queueAvailable()) return;
		const id = this.plugin.manifest.id;
		try { claimPendingBatch(this.app, id); }
		catch (error) { this.showError(errorMessage(error)); await this.restoreQueue(); return; }
		let claimed = true;
		btn.disabled = true;
		btn.setText(s("amCommitting"));
		try {
			const count = this.pending.length;
			// 图片在这里才真正归档：新建笔记进新笔记的 assets，老笔记一个字节都不碰
			const tokens = Array.from(
				new Set(
					this.pending
						.filter((op): op is Extract<PendingOp, { kind: "write" }> => op.kind === "write")
						.flatMap((op) => op.images ?? [])
				)
			);
			const done = await commitAgent(this.app, this.pending, {
				attachmentMode: this.plugin.settings.attachmentMode,
				onBefore: async () => {
					await markPendingInFlight(this.app, id, this.pending);
				},
				onApplied: async () => {
					const remaining = this.pending.slice(1);
					try {
						await completePendingOperation(this.app, id, remaining);
					} catch (error) {
						throw new Error(`已执行的操作无法更新队列存档，必须先检查目标并处理状态不明的操作：${errorMessage(error)}`);
					}
					this.pending = remaining;
					if (this.state) this.state.pending = remaining;
				},
			});
			releaseShots(tokens);
			new Notice(done.length ? F.doneNotice(done[0]) : s("toastApplied"), 6000);
			this.pending = [];
			// 执行完不清空对话：上文还在，下一句可以直接说「再把标题改一下」
			if (this.state) this.state.pending = [];
			this.appliedNote = F.appliedForModel(count);
			this.addStep({
				tool: "commit",
				label: F.appliedOps(done.length),
				ok: true,
			});
			this.plugin.flashFabDone();
			// 手机上连着做事：执行完不关窗，清空输入等着下一句
			this.renderTurn(null, F.appliedContinue(done.length), [], "done");
			this.inputEl.value = "";
			this.autoGrow();
			this.inputEl.focus();
			this.syncHead();
		} catch (err) {
			btn.disabled = false;
			btn.setText(s("amCommit"));
			releasePendingBatch(this.app, id);
			claimed = false;
			await this.restoreQueue();
			new Notice(`执行已停止：${errorMessage(err)}`, 8000);
		} finally {
			if (claimed) releasePendingBatch(this.app, id);
		}
	}
}
