import { Modal, Notice } from "obsidian";
import type DeepSeekVoicePlugin from "../main";
import {
	getSkill,
	isBuiltinSkill,
	TOGGLE_SPECS,
	type CustomSkill,
	type SkillMine,
	type ToggleKey,
} from "../skills";
import { generateCustomSkillWithDeepSeek } from "../skill-builder";

/**
 * 单个功能的「我的补充」。
 * 基座（随插件升级）不在这里改，这里只存用户自己加的那部分，
 * 升级后自动叠到新基座上，不会被覆盖。
 */
export class SkillMineModal extends Modal {
	constructor(
		private plugin: DeepSeekVoicePlugin,
		private skillId: string,
		private onDone?: () => void
	) {
		super(plugin.app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("dsv-skilledit");
		const skill = getSkill(this.skillId, this.plugin.settings.customSkills);
		const stored = this.plugin.settings.skillMine[this.skillId];
		const mine: SkillMine = {
			extraPrompt: stored?.extraPrompt ?? "",
			toggles: { ...(stored?.toggles ?? {}) },
			outline: stored?.outline,
			folder: stored?.folder,
			moc: stored?.moc,
		};

		contentEl.createEl("h3", { text: `${skill.icon} ${skill.name} · 我的补充` });
		contentEl.createEl("p", {
			cls: "dsv-skilledit-tip",
			text: isBuiltinSkill(this.skillId)
				? "基座模板会随插件升级，这里写的只属于你自己，升级不会丢。安全与事实类规则（不编造、写操作要确认）不在这里改。"
				: "自定义技能的补充规则：你可以在设置中修改该技能本身，或在这里追加临时偏好。",
		});

		const keys: ToggleKey[] = skill.controls.length ? skill.controls : ["newFile"];
		const toggles: Array<[ToggleKey, string, string]> = keys.map((key) => [
			key,
			TOGGLE_SPECS[key].label,
			TOGGLE_SPECS[key].desc,
		]);

		for (const [key, label, desc] of toggles) {
			const row = contentEl.createDiv({ cls: "dsv-skilledit-row" });
			const left = row.createDiv({ cls: "dsv-skilledit-text" });
			left.createDiv({ cls: "dsv-skilledit-label", text: label });
			left.createDiv({ cls: "dsv-skilledit-desc", text: desc });
			const box = row.createEl("input", { type: "checkbox" });
			box.checked = mine.toggles[key] === true;
			box.addEventListener("change", () => {
				mine.toggles[key] = box.checked;
			});
		}

		contentEl.createDiv({ cls: "dsv-skilledit-label", text: "再补充几句（可选）" });
		const area = contentEl.createEl("textarea", { cls: "dsv-skilledit-area" });
		area.placeholder = "例如：我是临床医学大二，解剖名词一律标英文缩写；笔记不要超过 400 字。";
		area.value = mine.extraPrompt;
		const counter = contentEl.createDiv({ cls: "dsv-skilledit-count" });
		const paint = (): void => {
			counter.setText(`${area.value.length} / 800`);
		};
		area.addEventListener("input", paint);
		paint();

		const bar = contentEl.createDiv({ cls: "dsv-skilledit-bar" });
		const cancel = bar.createEl("button", { text: "取消" });
		cancel.addEventListener("click", () => this.close());
		const reset = bar.createEl("button", { text: "清空" });
		reset.addEventListener("click", () => {
			area.value = "";
			mine.extraPrompt = "";
			for (const [key] of toggles) mine.toggles[key] = undefined;
			contentEl.querySelectorAll("input[type=checkbox]").forEach((el) => {
				(el as HTMLInputElement).checked = false;
			});
			paint();
		});
		const save = bar.createEl("button", { cls: "mod-cta", text: "保存" });
		save.addEventListener("click", () => {
			mine.extraPrompt = area.value.slice(0, 800);
			if (mine.extraPrompt.length >= 800) new Notice("补充超过 800 字，已截断。");
			this.plugin.settings.skillMine[this.skillId] = mine;
			void this.plugin.saveSettings();
			this.onDone?.();
			this.close();
			new Notice(`${skill.name} 的补充已保存`);
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * 新建 / 编辑用户自定义学习技能，支持「让 DeepSeek 联网调研并自动构建」。
 */
export class CustomSkillBuilderModal extends Modal {
	private draft: CustomSkill;
	private readonly editingId: string | null;

	constructor(
		private plugin: DeepSeekVoicePlugin,
		existing?: CustomSkill,
		private onSaved?: (skill: CustomSkill) => void
	) {
		super(plugin.app);
		this.editingId = existing?.id ?? null;
		this.draft = existing
			? { ...existing, outline: [...(existing.outline ?? [])], toggles: { ...(existing.toggles ?? {}) } }
			: {
					id: `custom-${Date.now().toString(36)}`,
					name: "",
					icon: "定",
					color: "#5b5280",
					desc: "",
					folder: "",
					moc: "",
					outline: [],
					fragment: "",
					toggles: { links: true, questions: true },
				};
	}

	onOpen(): void {
		this.modalEl.addClass("dsv-modal");
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("dsv-skilledit");

		contentEl.createEl("h3", {
			text: this.editingId ? `编辑自定义技能 · ${this.draft.name}` : "新建自定义技能 / AI 调研构建",
		});

		// —— 区块 1：与 DeepSeek 沟通联网构建学习框架 ——
		const aiBox = contentEl.createDiv({ cls: "dsv-ai-builder-box" });
		aiBox.createDiv({
			cls: "dsv-skilledit-label",
			text: "让 DeepSeek 联网调研并帮你构建学习技能（推荐）",
		});
		const goalInput = aiBox.createEl("textarea", { cls: "dsv-skilledit-area" });
		goalInput.rows = 2;
		goalInput.placeholder =
			"告诉 DeepSeek 你想怎么学，例如：我要备考临床执业医师，希望结合历年真题、易错鉴别表和口诀整理笔记；或：读生物信息学 Nature 论文并拆解代码复现步骤。";
		const aiRow = aiBox.createDiv({ cls: "dsv-ai-builder-row" });
		const webWrap = aiRow.createEl("label", { cls: "dsv-ai-web-check" });
		const webChk = webWrap.createEl("input", { type: "checkbox" });
		webChk.checked = this.plugin.settings.webSearchEnabled;
		webWrap.createSpan({ text: "允许 DeepSeek 联网调研该领域学习法" });
		const genBtn = aiRow.createEl("button", { cls: "mod-cta", text: "DeepSeek 调研并生成" });
		const statusEl = aiBox.createDiv({ cls: "dsv-skilledit-tip" });

		// —— 区块 2：结构化字段（可全手动填，也可 AI 生成后微调） ——
		const nameRow = contentEl.createDiv({ cls: "dsv-form-grid" });
		const nameWrap = nameRow.createDiv();
		nameWrap.createDiv({ cls: "dsv-skilledit-label", text: "技能名称" });
		const nameInput = nameWrap.createEl("input", { type: "text", cls: "dsv-form-input" });
		nameInput.placeholder = "例如：执医冲刺";
		nameInput.value = this.draft.name;

		const iconWrap = nameRow.createDiv();
		iconWrap.createDiv({ cls: "dsv-skilledit-label", text: "单字徽章" });
		const iconInput = iconWrap.createEl("input", { type: "text", cls: "dsv-form-input" });
		iconInput.placeholder = "如：医";
		iconInput.value = this.draft.icon;

		const descLabel = contentEl.createDiv({ cls: "dsv-skilledit-label", text: "一句话简介" });
		descLabel.addClass("dsv-mt-sm");
		const descInput = contentEl.createEl("input", { type: "text", cls: "dsv-form-input" });
		descInput.placeholder = "例如：按考纲拆解高频考点、鉴别表与记忆口诀";
		descInput.value = this.draft.desc;

		const pathRow = contentEl.createDiv({ cls: "dsv-form-grid dsv-mt-sm" });
		const folderWrap = pathRow.createDiv();
		folderWrap.createDiv({ cls: "dsv-skilledit-label", text: "默认保存目录（可选）" });
		const folderInput = folderWrap.createEl("input", { type: "text", cls: "dsv-form-input" });
		folderInput.placeholder = "如：执医备考";
		folderInput.value = this.draft.folder;

		const mocWrap = pathRow.createDiv();
		mocWrap.createDiv({ cls: "dsv-skilledit-label", text: "总索引 MOC 路径（可选）" });
		const mocInput = mocWrap.createEl("input", { type: "text", cls: "dsv-form-input" });
		mocInput.placeholder = "如：执医备考/执医 MOC.md";
		mocInput.value = this.draft.moc ?? "";

		contentEl.createDiv({ cls: "dsv-skilledit-label dsv-mt-sm", text: "章节骨架（用 / 分隔）" });
		const outlineInput = contentEl.createEl("input", { type: "text", cls: "dsv-form-input" });
		outlineInput.placeholder = "核心考纲 / 病理机制 / 易混鉴别表 / 记忆口诀 / 真题自测";
		outlineInput.value = this.draft.outline.join(" / ");

		contentEl.createDiv({ cls: "dsv-skilledit-label dsv-mt-sm", text: "专属写作与检索规范（发给 DeepSeek 的模板规则）" });
		const fragArea = contentEl.createEl("textarea", { cls: "dsv-skilledit-area" });
		fragArea.rows = 5;
		fragArea.placeholder = "告诉 DeepSeek 用这个技能时应该怎么查库（优先 rag_search_vault）、怎么组织结构、给哪些自测题或表格…";
		fragArea.value = this.draft.fragment;

		genBtn.addEventListener("click", () => {
			void (async () => {
				if (!goalInput.value.trim()) {
					new Notice("请先写一句你想构建的学习场景。");
					return;
				}
				genBtn.disabled = true;
				genBtn.setText("正在调研生成…");
				try {
					const res = await generateCustomSkillWithDeepSeek(this.plugin.settings, goalInput.value, {
						useWebSearch: webChk.checked,
						onStatus: (m) => statusEl.setText(m),
					});
					this.draft = { ...res.skill, id: this.editingId ?? res.skill.id };
					nameInput.value = this.draft.name;
					iconInput.value = this.draft.icon;
					descInput.value = this.draft.desc;
					folderInput.value = this.draft.folder;
					mocInput.value = this.draft.moc ?? "";
					outlineInput.value = this.draft.outline.join(" / ");
					fragArea.value = this.draft.fragment;
					statusEl.setText(`${res.sourcesNote}，检查无误后点下方「保存技能」即可生效。`);
					new Notice(`已生成技能「${this.draft.name}」，可微调后保存。`);
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					statusEl.setText(`生成失败：${msg}`);
					new Notice(`生成失败：${msg}`, 7000);
				} finally {
					genBtn.disabled = false;
					genBtn.setText("DeepSeek 调研并生成");
				}
			})();
		});

		const bar = contentEl.createDiv({ cls: "dsv-skilledit-bar" });
		const cancel = bar.createEl("button", { text: "取消" });
		cancel.addEventListener("click", () => this.close());
		if (this.editingId) {
			const del = bar.createEl("button", { text: "删除此技能" });
			del.addEventListener("click", () => {
				this.plugin.settings.customSkills = this.plugin.settings.customSkills.filter((c) => c.id !== this.editingId);
				if (this.plugin.settings.currentSkillId === this.editingId) {
					this.plugin.settings.currentSkillId = "study";
				}
				void this.plugin.saveSettings();
				this.onSaved?.(this.draft);
				this.close();
				new Notice(`已删除自定义技能「${this.draft.name}」`);
			});
		}
		const save = bar.createEl("button", { cls: "mod-cta", text: "保存技能" });
		save.addEventListener("click", () => {
			const name = nameInput.value.trim();
			if (!name) {
				new Notice("请填写技能名称。");
				return;
			}
			const next: CustomSkill = {
				id: this.editingId ?? this.draft.id,
				name,
				icon: (iconInput.value.trim() || name.slice(0, 1) || "定").slice(0, 2),
				color: this.draft.color || "#5b5280",
				desc: descInput.value.trim() || "自定义学习与写作模式",
				folder: folderInput.value.trim().replace(/^\/+|\/+$/g, ""),
				moc: mocInput.value.trim().replace(/^\/+/, "") || undefined,
				outline: outlineInput.value
					.split(/[/／,，]+/)
					.map((x) => x.trim())
					.filter(Boolean),
				fragment: fragArea.value.trim() || `按「${name}」的要求整理笔记，优先通过 rag_search_vault 关联旧笔记并建 [[双链]]。`,
				toggles: this.draft.toggles ?? { links: true, questions: true },
			};
			const list = this.plugin.settings.customSkills.filter((c) => c.id !== next.id);
			list.push(next);
			this.plugin.settings.customSkills = list;
			this.plugin.settings.currentSkillId = next.id;
			void this.plugin.saveSettings();
			this.onSaved?.(next);
			this.close();
			new Notice(`已保存并切换至技能「${next.name}」`);
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
