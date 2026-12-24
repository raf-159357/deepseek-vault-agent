import type { CustomSkill, SkillMine } from "./skills";
import type { AttachmentMode } from "./shot-save";
import { App, PluginSettingTab, Setting, Notice, TFile, normalizePath } from "obsidian";
import type DeepSeekVoicePlugin from "./main";
import { chatCompletion } from "./deepseek";
import { getAllSkills, SKILLS } from "./skills";
import { CustomSkillBuilderModal } from "./ui/skill-editor";
import { F, s, setLang, isEn } from "./i18n";
import type { VoiceMode } from "./types";
import { AGENT_STEP_LIMIT } from "./types";
import { estimateCost, savedByCache } from "./usage";
import { installEditorialSnippet } from "./snippet";

export type UiIconPack = "lucide" | "phosphor";
export type UiVibeTheme = "washi" | "komorebi" | "rain" | "caustics" | "fluid";
export type UiLighting = "linear-top" | "apple-edge" | "none";
export type UiSpringFeel = "crisp" | "jelly" | "magnetic" | "off";
export type UiClosePlacement = "safe-top" | "footer-left" | "swipe-only";

export interface DeepSeekVoiceSettings {
	apiKey: string;
	baseUrl: string;
	model: string;
	thinking: boolean;
	temperature: number;
	maxTokens: number;
	defaultMode: VoiceMode;
	requireConfirm: boolean;
	contextChars: number;
	newNoteFolder: string;
	extraSystemPrompt: string;
	asrEnabled: boolean;
	/** —— 以下是 0.2 的 AI 指令（联网 + 读库 + 写库） —— */
	webSearchEnabled: boolean;
	searchCount: number;
	agentMaxSteps: number;
	/** 单次运行的时间上限（分钟）。0 = 不限，靠用户随时暂停 */
	agentTimeLimitMin: number;
	/** 回到前台时，如果上次任务还没跑完，自动接着跑 */
	autoResume: boolean;
	agentContextChars: number;
	/** 默认关：允许 AI 把笔记移入回收站 */
	allowDelete: boolean;
	/** —— 0.4：界面语言与手机悬浮按钮 —— */
	uiLang: "auto" | "zh" | "en";
	floatingButton: boolean;
	/** 让图标自己走动：每隔几秒挪一小段，像个小宠物 */
	fabWander: boolean;
	fabRight: number;
	fabBottom: number;
	/** —— 0.6：累计用量，用来观察缓存命中率 —— */
	cacheStats: CacheStats;
	/** —— 0.7：拍照后框选，以及裁好的图是否随笔记归档 —— */
	cropShot: boolean;
	shotToNote: boolean;
	/** 1.0：图片归档位置。skill = {笔记目录}/assets/年-月/；obsidian = 跟库里的附件设置 */
	attachmentMode: AttachmentMode;
	/** —— 0.8：技能包。currentSkillId 记住上次选的，skillMine 只存用户自己写的那部分 —— */
	currentSkillId: string;
	skillMine: Record<string, SkillMine>;
	/** —— 1.1：用户自定义技能（支持手动填写或 DeepSeek 联网调研自动构建） —— */
	customSkills: CustomSkill[];
	/** —— 1.1：SAG2 本地仓库预处理、多跳 DPP 检索与 DeepSeek 缓存前缀优化 —— */
	sag2Enabled: boolean;
	sag2MaxChars: number;
	sag2CustomVariants: string;
	/** —— 1.1：外观、开源图标、自定义背景照片、纯代码光学背景、灯光与防误触 —— */
	uiIconPack: UiIconPack;
	uiVibeTheme: UiVibeTheme;
	uiLighting: UiLighting;
	uiBgImagePath: string;
	uiBgOpacity: number;
	uiBgBlur: number;
	uiSpringFeel: UiSpringFeel;
	uiClosePlacement: UiClosePlacement;
}

export interface CacheStats {
	/** 请求次数 */
	req: number;
	/** 命中缓存的输入 token */
	hit: number;
	/** 未命中的输入 token */
	miss: number;
	/** 输出 token */
	out: number;
}

export const EMPTY_STATS: CacheStats = { req: 0, hit: 0, miss: 0, out: 0 };

export const DEFAULT_SETTINGS: DeepSeekVoiceSettings = {
	apiKey: "",
	baseUrl: "https://api.deepseek.com",
	model: "deepseek-flash",
	thinking: false,
	temperature: 0.3,
	maxTokens: 4000,
	defaultMode: "append",
	requireConfirm: true,
	contextChars: 6000,
	newNoteFolder: "",
	extraSystemPrompt: "",
	asrEnabled: true,
	webSearchEnabled: true,
	searchCount: 8,
	agentMaxSteps: 0,
	agentTimeLimitMin: 0,
	autoResume: true,
	agentContextChars: 20000,
	allowDelete: false,
	uiLang: "auto",
	floatingButton: true,
	fabWander: true,
	fabRight: 16,
	fabBottom: 96,
	cacheStats: { ...EMPTY_STATS },
	cropShot: true,
	shotToNote: true,
	attachmentMode: "skill",
	currentSkillId: "journal",
	skillMine: {},
	customSkills: [],
	sag2Enabled: true,
	sag2MaxChars: 2400,
	sag2CustomVariants: "",
	uiIconPack: "lucide",
	uiVibeTheme: "washi",
	uiLighting: "linear-top",
	uiBgImagePath: "",
	uiBgOpacity: 0.45,
	uiBgBlur: 2,
	uiSpringFeel: "crisp",
	uiClosePlacement: "safe-top",
};

/** 老版本的数据里没有 cacheStats，补一个默认值，避免读 undefined */
export function normalizeSettings(data: Partial<DeepSeekVoiceSettings>): DeepSeekVoiceSettings {
	const merged: DeepSeekVoiceSettings = Object.assign({}, DEFAULT_SETTINGS, data);
	merged.cacheStats = Object.assign({}, EMPTY_STATS, data.cacheStats ?? {});
	// 0.7 新增：老数据里没有这两项，默认都算开启
	merged.cropShot = data.cropShot !== false;
	merged.shotToNote = data.shotToNote !== false;
	// 1.0 新增：图片归档位置，默认按笔记 assets 分目录
	merged.attachmentMode = data.attachmentMode === "obsidian" ? "obsidian" : "skill";
	// 0.8 新增：老数据没有技能字段，给一个默认技能
	merged.agentTimeLimitMin = typeof data.agentTimeLimitMin === "number" ? data.agentTimeLimitMin : 0;
	merged.autoResume = data.autoResume !== false;
	merged.fabWander = data.fabWander !== false;
	merged.fabRight =
		typeof data.fabRight === "number" && Number.isFinite(data.fabRight) && data.fabRight >= 8 && data.fabRight <= 1600
			? Math.round(data.fabRight)
			: DEFAULT_SETTINGS.fabRight;
	merged.fabBottom =
		typeof data.fabBottom === "number" && Number.isFinite(data.fabBottom) && data.fabBottom >= 8 && data.fabBottom <= 1600
			? Math.round(data.fabBottom)
			: DEFAULT_SETTINGS.fabBottom;
	merged.currentSkillId = typeof data.currentSkillId === "string" ? data.currentSkillId : "journal";
	merged.skillMine = data.skillMine && typeof data.skillMine === "object" ? data.skillMine : {};
	merged.customSkills = Array.isArray(data.customSkills) ? data.customSkills : [];
	merged.sag2Enabled = data.sag2Enabled !== false;
	merged.sag2MaxChars =
		typeof data.sag2MaxChars === "number" && Number.isFinite(data.sag2MaxChars)
			? Math.max(800, Math.min(8000, Math.floor(data.sag2MaxChars)))
			: 2400;
	merged.sag2CustomVariants = typeof data.sag2CustomVariants === "string" ? data.sag2CustomVariants : "";
	merged.uiIconPack = data.uiIconPack === "phosphor" ? "phosphor" : "lucide";
	merged.uiVibeTheme =
		data.uiVibeTheme === "komorebi" ||
		data.uiVibeTheme === "rain" ||
		data.uiVibeTheme === "caustics" ||
		data.uiVibeTheme === "fluid"
			? data.uiVibeTheme
			: "washi";
	merged.uiLighting = data.uiLighting === "apple-edge" || data.uiLighting === "none" ? data.uiLighting : "linear-top";
	merged.uiBgImagePath = typeof data.uiBgImagePath === "string" ? data.uiBgImagePath : "";
	merged.uiBgOpacity =
		typeof data.uiBgOpacity === "number" && Number.isFinite(data.uiBgOpacity)
			? Math.max(0.1, Math.min(0.88, data.uiBgOpacity))
			: 0.45;
	merged.uiBgBlur =
		typeof data.uiBgBlur === "number" && Number.isFinite(data.uiBgBlur)
			? Math.max(0, Math.min(12, data.uiBgBlur))
			: 2;
	merged.uiSpringFeel =
		data.uiSpringFeel === "jelly" || data.uiSpringFeel === "magnetic" || data.uiSpringFeel === "off"
			? data.uiSpringFeel
			: "crisp";
	merged.uiClosePlacement =
		data.uiClosePlacement === "footer-left" || data.uiClosePlacement === "swipe-only"
			? data.uiClosePlacement
			: "safe-top";
	return merged;
}

export function modelOptions(): Record<string, string> {
	if (isEn()) {
		return {
			"deepseek-flash": "deepseek-flash (V4.1-Flash — fast and cheap, fine for daily use)",
			"deepseek-v4-pro": "deepseek-v4-pro (stronger, slower, pricier)",
		};
	}
	return {
		"deepseek-flash": "deepseek-flash（V4.1-Flash，快且便宜，日常够用）",
		"deepseek-v4-pro": "deepseek-v4-pro（更强，慢一些、贵一些）",
	};
}

export class VoiceNotesSettingTab extends PluginSettingTab {
	plugin: DeepSeekVoicePlugin;

	constructor(app: App, plugin: DeepSeekVoicePlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const t = s;

		new Setting(containerEl)
			.setName(t("setApiKeyName"))
			.setDesc(t("setApiKeyDesc"))
			.addText((text) => {
				text.inputEl.type = "password";
				text.inputEl.autocapitalize = "off";
				text.inputEl.autocomplete = "off";
				text.setPlaceholder("sk-...")
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = value.trim();
						await this.plugin.saveSettings();
					});
			})
			.addButton((btn) =>
				btn.setButtonText(t("setTest")).onClick(async () => {
					btn.setDisabled(true);
					btn.setButtonText(t("setTesting"));
					try {
						const reply = await chatCompletion(this.plugin.settings, [
							{ role: "system", content: isEn() ? "Reply with one word: ok" : "只回复两个字：可用" },
							{ role: "user", content: "ping" },
						]);
						new Notice(`${isEn() ? "Connected: " : "连接成功："}${reply.slice(0, 40)}`);
					} catch (err) {
						new Notice(`${isEn() ? "Failed: " : "连接失败："}${errorText(err)}`, 10000);
					} finally {
						btn.setDisabled(false);
						btn.setButtonText(t("setTest"));
					}
				})
			);

		new Setting(containerEl).setName(t("setBaseName")).setDesc(t("setBaseDesc")).addText((text) =>
			text
				.setPlaceholder("https://api.deepseek.com")
				.setValue(this.plugin.settings.baseUrl)
				.onChange(async (value) => {
					this.plugin.settings.baseUrl = value.trim() || DEFAULT_SETTINGS.baseUrl;
					await this.plugin.saveSettings();
				})
		);

		new Setting(containerEl)
			.setName(t("setModelName"))
			.setDesc(t("setModelDesc"))
			.addDropdown((dd) => {
				for (const [id, label] of Object.entries(modelOptions())) dd.addOption(id, label);
				dd.setValue(this.plugin.settings.model).onChange(async (value) => {
					this.plugin.settings.model = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(t("setThinkingName"))
			.setDesc(t("setThinkingDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.thinking).onChange(async (value) => {
					this.plugin.settings.thinking = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(t("setAsrName"))
			.setDesc(t("setAsrDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.asrEnabled).onChange(async (value) => {
					this.plugin.settings.asrEnabled = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName(t("setAgentHead")).setHeading();

		new Setting(containerEl)
			.setName(t("setWebName"))
			.setDesc(t("setWebDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.webSearchEnabled).onChange(async (value) => {
					this.plugin.settings.webSearchEnabled = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(t("setSearchName"))
			.setDesc(t("setSearchDesc"))
			.addSlider((slider) =>
				slider
					.setLimits(3, 20, 1)
					.setValue(this.plugin.settings.searchCount)
					.onChange(async (value) => {
						this.plugin.settings.searchCount = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("setStepsName"))
			.setDesc(t("setStepsDesc"))
			.addSlider((slider) =>
				slider
					.setLimits(2, AGENT_STEP_LIMIT, 1)
					.setValue(this.plugin.settings.agentMaxSteps)
					.onChange(async (value) => {
						this.plugin.settings.agentMaxSteps = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("setCtxName"))
			.setDesc(t("setCtxDesc"))
			.addText((text) => {
				text.inputEl.type = "number";
				text.setValue(String(this.plugin.settings.agentContextChars)).onChange(async (value) => {
					const n = Number(value);
					if (Number.isFinite(n) && n >= 1000) {
						this.plugin.settings.agentContextChars = Math.floor(n);
						await this.plugin.saveSettings();
					}
				});
			});

		new Setting(containerEl)
			.setName(t("setDeleteName"))
			.setDesc(t("setDeleteDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.allowDelete).onChange(async (value) => {
					this.plugin.settings.allowDelete = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName(t("setShotsHead")).setHeading();

		new Setting(containerEl)
			.setName(t("setCropName"))
			.setDesc(t("setCropDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.cropShot).onChange(async (value) => {
					this.plugin.settings.cropShot = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(t("setShotSaveName"))
			.setDesc(t("setShotSaveDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.shotToNote).onChange(async (value) => {
					this.plugin.settings.shotToNote = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(t("setAttachName"))
			.setDesc(t("setAttachDesc"))
			.addDropdown((dd) => {
				dd.addOption("skill", t("setAttachSkill"));
				dd.addOption("obsidian", t("setAttachObsidian"));
				dd.setValue(this.plugin.settings.attachmentMode).onChange(async (value) => {
					this.plugin.settings.attachmentMode = value === "obsidian" ? "obsidian" : "skill";
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(t("setSnippetName"))
			.setDesc(t("setSnippetDesc"))
			.addButton((btn) =>
				btn.setButtonText(t("setSnippetBtn")).onClick(async () => {
					try {
						const path = await installEditorialSnippet(this.app);
						new Notice(F.snippetDone(path), 8000);
					} catch (err) {
						new Notice(F.snippetFail(errorText(err)), 8000);
					}
				})
			);

		new Setting(containerEl).setName(t("setModeHead")).setDesc(t("setModeDesc")).addDropdown((dd) => {
			dd.addOption("append", t("setModeAppend"));
			dd.addOption("replace-note", t("setModeRewrite"));
			dd.addOption("replace-selection", t("setModeSelection"));
			dd.addOption("create-note", t("setModeCreate"));
			dd.setValue(this.plugin.settings.defaultMode).onChange(async (value) => {
				this.plugin.settings.defaultMode = value as VoiceMode;
				await this.plugin.saveSettings();
			});
		});

		new Setting(containerEl)
			.setName(isEn() ? "Function" : "默认学习与写作技能")
			.setDesc(
				isEn()
					? "Default skill mode: Study, Exam Review, Paper Breakdown, Journal, Thinking Framework, or your custom skills."
					: "可在学习拆解 / 期末复习 / 文献拆解 / 手帐打卡 / 思维框架提取或自定义技能间快速切换。"
			)
			.addDropdown((dd) => {
				for (const sk of getAllSkills(this.plugin.settings.customSkills)) {
					dd.addOption(sk.id, isEn() ? sk.name : `${sk.icon} · ${sk.name}`);
				}
				dd.setValue(this.plugin.settings.currentSkillId).onChange(async (value) => {
					this.plugin.settings.currentSkillId = value;
					await this.plugin.saveSettings();
				});
			})
			.addButton((btn) =>
				btn.setButtonText(isEn() ? "+ Custom / AI build" : "+ 新建 / AI 调研构建").onClick(() => {
					const modal = new CustomSkillBuilderModal(this.plugin, undefined, () => this.display());
					modal.open();
					this.plugin.revealModal?.(modal);
				})
			);

		this.renderCustomSkills(containerEl);
		this.renderSag2Settings(containerEl);
		this.renderAppearanceSettings(containerEl);

		new Setting(containerEl)
			.setName(t("setConfirmName"))
			.setDesc(t("setConfirmDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.requireConfirm).onChange(async (value) => {
					this.plugin.settings.requireConfirm = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName(t("setNoteCtxName"))
			.setDesc(t("setNoteCtxDesc"))
			.addText((text) => {
				text.inputEl.type = "number";
				text.setValue(String(this.plugin.settings.contextChars)).onChange(async (value) => {
					const n = Number(value);
					if (Number.isFinite(n) && n >= 0) {
						this.plugin.settings.contextChars = Math.floor(n);
						await this.plugin.saveSettings();
					}
				});
			});

		new Setting(containerEl)
			.setName(t("setFolderName"))
			.setDesc(t("setFolderDesc"))
			.addText((text) =>
				text
					.setPlaceholder("00_Inbox")
					.setValue(this.plugin.settings.newNoteFolder)
					.onChange(async (value) => {
						this.plugin.settings.newNoteFolder = value.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("setTempName"))
			.setDesc(t("setTempDesc"))
			.addSlider((slider) =>
				slider
					.setLimits(0, 1, 0.05)
					.setValue(this.plugin.settings.temperature)
					.onChange(async (value) => {
						this.plugin.settings.temperature = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(t("setExtraName"))
			.setDesc(t("setExtraDesc"))
			.addTextArea((ta) => {
				ta.setPlaceholder(t("setExtraPlaceholder"))
					.setValue(this.plugin.settings.extraSystemPrompt)
					.onChange(async (value) => {
						this.plugin.settings.extraSystemPrompt = value;
						await this.plugin.saveSettings();
					});
				ta.inputEl.rows = 4;
			});

		new Setting(containerEl)
			.setName(t("setUiName"))
			.setDesc(t("setUiDesc"))
			.addDropdown((dd) => {
				dd.addOption("auto", t("uiAuto"));
				dd.addOption("zh", t("uiZh"));
				dd.addOption("en", t("uiEn"));
				dd.setValue(this.plugin.settings.uiLang).onChange(async (value) => {
					const next = value === "zh" || value === "en" ? value : "auto";
					this.plugin.settings.uiLang = next;
					await this.plugin.saveSettings();
					this.plugin.applyLanguage();
					this.display();
				});
			});

		new Setting(containerEl)
			.setName(t("setFabName"))
			.setDesc(t("setFabDesc"))
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.floatingButton).onChange(async (value) => {
					this.plugin.settings.floatingButton = value;
					await this.plugin.saveSettings();
					this.plugin.syncFab();
				})
			)
			.addButton((btn) =>
				btn.setButtonText(isEn() ? "Reset position" : "重置回右下角").onClick(() => {
					const info = this.plugin.resetFabPosition();
					new Notice(isEn() ? `Floating button reset (${info})` : `大肥鱼已重置回右下角（${info}）`, 6000);
					this.display();
				})
			);

		new Setting(containerEl)
			.setName(isEn() ? "Floating button gentle walk" : "悬浮球小步走动")
			.setDesc(
				isEn()
					? "Let the floating button stroll gently inside the safe area (same as v1.0.6). Turn off to keep it fixed."
					: "延续 1.0.6 风格在安全可见区内偶尔轻步挪动；关闭后完全静止在你拖动的位置。"
			)
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.fabWander).onChange(async (value) => {
					this.plugin.settings.fabWander = value;
					await this.plugin.saveSettings();
				})
			);

		this.renderStats(containerEl);

		const help = containerEl.createDiv({ cls: "dsv-settings-help" });
		new Setting(help).setName(t("setHelpHead")).setHeading();
		help.createEl("p", { text: t("setHelp1") });
		help.createEl("p", { text: t("setHelp2") });
	}

	/** 用量与缓存：能看到命中率到底是多少，而不是只听插件说「做了缓存优化」 */
	private renderStats(containerEl: HTMLElement): void {
		const stats = this.plugin.settings.cacheStats;
		const total = stats.hit + stats.miss;
		const rate = total > 0 ? Math.round((stats.hit / total) * 100) : 0;
		const usage = { hit: stats.hit, miss: stats.miss, out: stats.out };
		const model = this.plugin.settings.model;
		const summary =
			stats.req > 0
				? `${s("setStatsDesc")}\n${F.statsSummary(
						stats.req,
						rate,
						estimateCost(usage, model).toFixed(4),
						savedByCache(usage, model).toFixed(4)
				  )}`
				: s("setStatsDesc");

		const setting = new Setting(containerEl)
			.setName(s("setStatsName"))
			.setDesc(summary)
			.addButton((btn) =>
				btn.setButtonText(s("statsReset")).onClick(async () => {
					this.plugin.settings.cacheStats = { ...EMPTY_STATS };
					await this.plugin.saveSettings();
					new Notice(s("statsCleared"));
					this.display();
				})
			);
		if (stats.req === 0) setting.settingEl.addClass("dsv-stats-empty");
	}

	/** 自定义学习技能列表（支持编辑、删除与让 DeepSeek 联网调研生成） */
	private renderCustomSkills(containerEl: HTMLElement): void {
		const list = this.plugin.settings.customSkills;
		if (!list.length) return;
		for (const cs of list) {
			new Setting(containerEl)
				.setName(`${cs.icon} ${cs.name}`)
				.setDesc(`${cs.desc}${cs.folder ? ` · 目录：${cs.folder}` : ""}`)
				.addButton((btn) =>
					btn.setButtonText(isEn() ? "Edit" : "编辑").onClick(() => {
						const modal = new CustomSkillBuilderModal(this.plugin, cs, () => this.display());
						modal.open();
						this.plugin.revealModal?.(modal);
					})
				)
				.addButton((btn) =>
					btn.setButtonText(isEn() ? "Delete" : "删除").onClick(async () => {
						this.plugin.settings.customSkills = this.plugin.settings.customSkills.filter((x) => x.id !== cs.id);
						if (this.plugin.settings.currentSkillId === cs.id) this.plugin.settings.currentSkillId = SKILLS[0].id;
						await this.plugin.saveSettings();
						this.display();
					})
				);
		}
	}

	/** SAG2 本地仓库预处理、多跳 DPP 检索与 DeepSeek 缓存优化设置 */
	private renderSag2Settings(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(isEn() ? "SAG2 Vault Pre-Indexing & Cache Optimization" : "SAG2 仓库预处理检索与省 Token 缓存")
			.setHeading();

		const stats = this.plugin.sag2?.stats();
		const statusText = stats
			? `当前已索引 ${stats.noteCount} 篇笔记 / ${stats.chunkCount} 个语义章节（累计免整篇读取约 ${stats.totalSavedChars.toLocaleString()} 字）。`
			: "安装后自动扫描全库并增量监听新笔记，本地 0 Token 完成多跳去重召回，并稳定 DeepSeek 缓存前缀。";

		new Setting(containerEl)
			.setName(isEn() ? "Enable SAG2 local vault index" : "启用 SAG2 本地仓库预处理引擎")
			.setDesc(statusText)
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.sag2Enabled).onChange(async (value) => {
					this.plugin.settings.sag2Enabled = value;
					await this.plugin.saveSettings();
					if (value) void this.plugin.sag2?.init();
				})
			)
			.addButton((btn) =>
				btn.setButtonText(isEn() ? "Rebuild index" : "立即重建索引").onClick(async () => {
					if (!this.plugin.sag2) return;
					btn.setDisabled(true);
					btn.setButtonText("索引中…");
					try {
						const next = await this.plugin.sag2.rebuild();
						new Notice(`SAG2 索引重建完成：${next.noteCount} 篇笔记 / ${next.chunkCount} 个章节`);
						this.display();
					} finally {
						btn.setDisabled(false);
						btn.setButtonText(isEn() ? "Rebuild index" : "立即重建索引");
					}
				})
			);

		new Setting(containerEl)
			.setName(isEn() ? "SAG2 retrieval character budget" : "SAG2 单次召回字符预算")
			.setDesc(
				isEn()
					? "Controls total characters returned per rag_search_vault call to minimize DeepSeek token spend."
					: "单次查库最多回灌给 DeepSeek 的精选去重片段字数（默认 2400 字，越精简越省 Token）。"
			)
			.addSlider((slider) =>
				slider
					.setLimits(1000, 6000, 200)
					.setValue(this.plugin.settings.sag2MaxChars)
					.onChange(async (value) => {
						this.plugin.settings.sag2MaxChars = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(isEn() ? "Custom synonym / abbreviation rules" : "自定义学科简称 / 同义词展开（可选）")
			.setDesc(
				isEn()
					? "One pair per line (e.g. abbr=full name). Merged with built-in SAG2 medical/general abbreviations."
					: "每行一条（如：高数=高等数学），仅在本地查询展开时生效，不修改笔记原文。"
			)
			.addTextArea((ta) => {
				ta.setPlaceholder("高数=高等数学\n线代=线性代数");
				ta.setValue(this.plugin.settings.sag2CustomVariants).onChange(async (value) => {
					this.plugin.settings.sag2CustomVariants = value;
					await this.plugin.saveSettings();
				});
				ta.inputEl.rows = 3;
			});
	}

	/** 外观、开源图标、自定义背景照片、纯代码光学背景、灯光与移动端防误触设置 */
	private renderAppearanceSettings(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(isEn() ? "Appearance, Custom Background & Mobile Ergonomics" : "外观、自定义背景与防误触设置")
			.setHeading();

		new Setting(containerEl)
			.setName(isEn() ? "Icon style" : "界面图标风格")
			.setDesc(
				isEn()
					? "Choose between NotebookLM minimal line icons (Lucide) or Phosphor Duotone."
					: "在 NotebookLM 极简线稿（Lucide）与双色质感（Phosphor Duotone）间自由切换。"
			)
			.addDropdown((dd) => {
				dd.addOption("lucide", "NotebookLM 极简线稿（Lucide）");
				dd.addOption("phosphor", "双色高级质感（Phosphor Duotone）");
				dd.setValue(this.plugin.settings.uiIconPack).onChange(async (value) => {
					this.plugin.settings.uiIconPack = value === "phosphor" ? "phosphor" : "lucide";
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(isEn() ? "Pure-code optical background" : "纯代码光学背景")
			.setDesc(
				isEn()
					? "Subtle procedural atmosphere when no custom photo is set."
					: "未设置自定义背景照片时展示的轻量纯代码光学背景。"
			)
			.addDropdown((dd) => {
				dd.addOption("washi", "静谧纸墨（极简省电）");
				dd.addOption("komorebi", "木漏れ日 · 窗边树影");
				dd.addOption("rain", "窗前微雨 · 玻璃雨痕");
				dd.addOption("caustics", "晴光水影 · 液态焦散");
				dd.addOption("fluid", "丝绸流光 · 柔光流场");
				dd.setValue(this.plugin.settings.uiVibeTheme).onChange(async (value) => {
					this.plugin.settings.uiVibeTheme = value as UiVibeTheme;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(isEn() ? "Ambient lighting" : "环境灯光氛围")
			.setDesc(isEn() ? "Subtle top spotlight or input border breathing glow." : "顶部柔和天窗金属光晕或输入框边缘呼吸微光。")
			.addDropdown((dd) => {
				dd.addOption("linear-top", "Linear 天窗顶光");
				dd.addOption("apple-edge", "Apple 边缘呼吸光");
				dd.addOption("none", "纯净无灯光");
				dd.setValue(this.plugin.settings.uiLighting).onChange(async (value) => {
					this.plugin.settings.uiLighting = value as UiLighting;
					await this.plugin.saveSettings();
				});
			});

		const bgDesc = this.plugin.settings.uiBgImagePath
			? `当前背景图：${this.plugin.settings.uiBgImagePath}`
			: "可填写库内图片路径，或直接上传本地照片作为弹窗透明背景（默认不内置图片）。";
		new Setting(containerEl)
			.setName(isEn() ? "Custom background photo" : "自定义背景照片")
			.setDesc(bgDesc)
			.addText((text) =>
				text
					.setPlaceholder("assets/my-bg.jpg")
					.setValue(this.plugin.settings.uiBgImagePath)
					.onChange(async (value) => {
						this.plugin.settings.uiBgImagePath = value.trim();
						await this.plugin.saveSettings();
					})
			)
			.addButton((btn) =>
				btn.setButtonText(isEn() ? "Upload photo" : "上传照片").onClick(() => this.pickCustomBackground())
			)
			.addButton((btn) =>
				btn.setButtonText(isEn() ? "Clear" : "清除").onClick(async () => {
					this.plugin.settings.uiBgImagePath = "";
					await this.plugin.saveSettings();
					new Notice("已清除自定义背景照片");
					this.display();
				})
			);

		new Setting(containerEl)
			.setName(isEn() ? "Background photo opacity" : "背景照片透明度")
			.setDesc(
				isEn()
					? `Current: ${Math.round(this.plugin.settings.uiBgOpacity * 100)}%`
					: `控制背景照片显示强度，默认 45%（当前 ${Math.round(this.plugin.settings.uiBgOpacity * 100)}%）。`
			)
			.addSlider((slider) =>
				slider
					.setLimits(10, 88, 2)
					.setValue(Math.round(this.plugin.settings.uiBgOpacity * 100))
					.onChange(async (value) => {
						this.plugin.settings.uiBgOpacity = value / 100;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(isEn() ? "Background soft blur" : "背景轻柔雾化（px）")
			.setDesc(
				isEn()
					? `Current: ${this.plugin.settings.uiBgBlur}px`
					: `轻微柔化背景细节，保证文字绝对清晰（当前 ${this.plugin.settings.uiBgBlur}px）。`
			)
			.addSlider((slider) =>
				slider
					.setLimits(0, 12, 0.5)
					.setValue(this.plugin.settings.uiBgBlur)
					.onChange(async (value) => {
						this.plugin.settings.uiBgBlur = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName(isEn() ? "Button tactile feel" : "按压反馈手感")
			.setDesc(isEn() ? "Subtle tactile press scale (no bouncy icon drops)." : "按钮与卡片的按压微回弹手感（克制跟手，不含弹跳落地）。")
			.addDropdown((dd) => {
				dd.addOption("crisp", "清脆轻弹（推荐）");
				dd.addOption("jelly", "柔润回弹");
				dd.addOption("magnetic", "轻磁吸跟随");
				dd.addOption("off", "关闭动效（省电）");
				dd.setValue(this.plugin.settings.uiSpringFeel).onChange(async (value) => {
					this.plugin.settings.uiSpringFeel = value as UiSpringFeel;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(isEn() ? "Mobile close button placement" : "手机弹窗关闭键防误触位置")
			.setDesc(
				isEn()
					? "Keeps close away from the phone top-right control center gesture area. Dragging down the top bar also closes."
					: "抽屉顶部自动避开手机右上角系统下滑热区；支持按住顶栏横条下滑关闭，也可自定义关闭按钮位置。"
			)
			.addDropdown((dd) => {
				dd.addOption("safe-top", "安全区右上（避开系统下拉区）");
				dd.addOption("footer-left", "底部左侧（大拇指直达）");
				dd.addOption("swipe-only", "仅顶部下滑关闭（最极简）");
				dd.setValue(this.plugin.settings.uiClosePlacement).onChange(async (value) => {
					this.plugin.settings.uiClosePlacement = value as UiClosePlacement;
					await this.plugin.saveSettings();
				});
			});
	}

	/** 从手机/电脑选择自定义背景照片，存入插件目录，不占用 data.json */
	private pickCustomBackground(): void {
		const input = activeDocument.createElement("input");
		input.type = "file";
		input.accept = "image/*";
		input.addClass("dsv-file-input");
		activeDocument.body.appendChild(input);
		input.addEventListener("change", () => {
			const file = input.files?.[0];
			input.remove();
			if (!file) return;
			void (async () => {
				try {
					if (file.size > 12 * 1024 * 1024) {
						new Notice("图片超过 12 MB，请先压缩一下再上传。");
						return;
					}
					const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
					const buf = await file.arrayBuffer();
					const cfgDir = this.app.vault.configDir;
					const dir = normalizePath(`${cfgDir}/plugins/${this.plugin.manifest.id}`);
					const dest = normalizePath(`${dir}/custom-bg.${ext}`);
					try {
						await this.app.vault.adapter.mkdir(dir);
					} catch {
						/* 目录已存在 */
					}
					await this.app.vault.adapter.writeBinary(dest, buf);
					this.plugin.settings.uiBgImagePath = dest;
					await this.plugin.saveSettings();
					new Notice(`自定义背景已保存：${file.name}`);
					this.display();
				} catch (err) {
					new Notice(`保存背景图失败：${errorText(err)}`);
				}
			})();
		});
		input.click();
	}

	/** 供外部解析已选背景照片的可用 URL（同时支持库内路径和插件目录路径） */
	static resolveBackgroundUrl(app: App, rawPath: string): string | null {
		const trimmed = (rawPath || "").trim();
		if (!trimmed) return null;
		const normalized = normalizePath(trimmed);
		const file = app.vault.getAbstractFileByPath(normalized);
		if (file instanceof TFile) {
			return app.vault.getResourcePath(file);
		}
		const adapter = app.vault.adapter as unknown as { getResourcePath?: (p: string) => string };
		if (typeof adapter?.getResourcePath === "function") {
			return adapter.getResourcePath(normalized);
		}
		return null;
	}
}

export function errorText(err: unknown): string {
	if (err instanceof Error) return err.message;
	return String(err);
}

export { setLang };
