import { App, Notice, normalizePath } from "obsidian";
import type DeepSeekVoicePlugin from "../main";
import type {
	UiClosePlacement,
	UiIconPack,
	UiLighting,
	UiSpringFeel,
	UiVibeTheme,
} from "../settings";
import { appendPluginIcon } from "./icons";

const VIBE_OPTIONS: Array<{ id: UiVibeTheme; name: string; desc: string }> = [
	{ id: "washi", name: "静谧纸墨", desc: "极简棉纸高对比" },
	{ id: "komorebi", name: "窗边树影", desc: "纯代码日光半影" },
	{ id: "rain", name: "窗前微雨", desc: "玻璃雨痕与暖散景" },
	{ id: "caustics", name: "晴光水影", desc: "水面焦散光网" },
	{ id: "fluid", name: "丝绸流光", desc: "柔和涡旋流场" },
];

const LIGHTING_OPTIONS: Array<{ id: UiLighting; name: string }> = [
	{ id: "linear-top", name: "Linear 天窗柔光" },
	{ id: "apple-edge", name: "Apple 边缘呼吸" },
	{ id: "none", name: "纯净无灯光" },
];

const SPRING_OPTIONS: Array<{ id: UiSpringFeel; name: string; desc: string }> = [
	{ id: "crisp", name: "清脆轻弹", desc: "利落跟手不花哨" },
	{ id: "jelly", name: "柔润回弹", desc: "轻柔物理阻尼" },
	{ id: "magnetic", name: "轻磁吸", desc: "工具坞微跟随" },
	{ id: "off", name: "关闭动效", desc: "零动效最省电" },
];

const CLOSE_OPTIONS: Array<{ id: UiClosePlacement; name: string }> = [
	{ id: "safe-top", name: "安全区右上" },
	{ id: "footer-left", name: "底部左侧" },
	{ id: "swipe-only", name: "纯下滑关闭" },
];

export interface AppearanceDrawerController {
	open: () => void;
	close: () => void;
	toggle: () => void;
	isOpen: () => boolean;
	destroy: () => void;
}

/**
 * 弹窗内嵌「实时外观、自定义背景与防误触抽屉」（纯 DOM 构建，零 innerHTML，不依赖 SettingTab 运行时）。
 * 所有选项即时写入 plugin.settings 并触发 onChanged 实时刷新当前弹窗。
 */
export function createAppearanceDrawer(
	modalEl: HTMLElement,
	app: App,
	plugin: DeepSeekVoicePlugin,
	callbacks: {
		onChanged: () => void;
		onVisibilityChange: (open: boolean) => void;
		onOpenFullSettings: () => void;
	}
): AppearanceDrawerController {
	let openState = false;
	let backdropEl: HTMLElement | null = null;
	let drawerEl: HTMLElement | null = null;

	const pickLocalPhoto = (): void => {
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
						new Notice("图片超过 12 MB，请先压缩再上传。");
						return;
					}
					const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
					const buf = await file.arrayBuffer();
					const cfgDir = app.vault.configDir;
					const dir = normalizePath(`${cfgDir}/plugins/${plugin.manifest.id}`);
					const dest = normalizePath(`${dir}/custom-bg.${ext}`);
					try {
						await app.vault.adapter.mkdir(dir);
					} catch {
						/* 目录已存在 */
					}
					await app.vault.adapter.writeBinary(dest, buf);
					plugin.settings.uiBgImagePath = dest;
					await plugin.saveSettings();
					callbacks.onChanged();
					renderContent();
					new Notice(`已应用自定义背景：${file.name}`);
				} catch (err) {
					new Notice(`保存背景图失败：${err instanceof Error ? err.message : String(err)}`);
				}
			})();
		});
		input.click();
	};

	const renderContent = (): void => {
		if (!drawerEl) return;
		drawerEl.empty();

		const head = drawerEl.createDiv({ cls: "dsv-ad-head" });
		const hText = head.createDiv();
		hText.createDiv({ cls: "dsv-ad-title", text: "外观、图标与自定义背景" });
		hText.createDiv({ cls: "dsv-ad-sub", text: "全部实时生效，支持上传本地照片并调透明与雾化" });
		const closeBtn = head.createEl("button", { cls: "dsv-lq-icon-btn dsv-tactile" });
		closeBtn.setAttribute("aria-label", "关闭外观抽屉");
		appendPluginIcon(closeBtn, "close", "lucide", "dsv-ico-svg", 15);
		if (!closeBtn.children.length) closeBtn.setText("×");
		closeBtn.addEventListener("click", () => close());

		// 1. 开源图标风格
		const gPack = drawerEl.createDiv({ cls: "dsv-ad-group" });
		const gPackHead = gPack.createDiv({ cls: "dsv-ad-gtitle" });
		gPackHead.createSpan({ text: "开源图标风格（零 AI 味）" });
		gPackHead.createSpan({ text: "即时切换" });
		const packGrid = gPack.createDiv({ cls: "dsv-ad-grid" });
		const packs: Array<{ id: UiIconPack; name: string; desc: string }> = [
			{ id: "lucide", name: "NotebookLM 极简", desc: "Lucide 开源单线（ISC）" },
			{ id: "phosphor", name: "双色高级质感", desc: "Phosphor Duotone（MIT）" },
		];
		for (const p of packs) {
			const b = packGrid.createEl("button", {
				cls: `dsv-ad-choice dsv-tactile${plugin.settings.uiIconPack === p.id ? " is-active" : ""}`,
			});
			b.createSpan({ text: p.name });
			b.createEl("small", { text: p.desc });
			b.addEventListener("click", () => {
				plugin.settings.uiIconPack = p.id;
				void plugin.saveSettings();
				callbacks.onChanged();
				renderContent();
			});
		}

		// 2. 自定义背景照片 + 透明度 + 雾化
		const gPhoto = drawerEl.createDiv({ cls: "dsv-ad-group" });
		const gPhotoHead = gPhoto.createDiv({ cls: "dsv-ad-gtitle" });
		gPhotoHead.createSpan({ text: "自定义背景照片（用户自由上传）" });
		const photoRow = gPhoto.createDiv({ cls: "dsv-ad-pills" });
		const upBtn = photoRow.createEl("button", { cls: "dsv-ad-chip is-active dsv-tactile", text: "上传本地照片" });
		upBtn.addEventListener("click", () => pickLocalPhoto());
		if (plugin.settings.uiBgImagePath) {
			const clrBtn = photoRow.createEl("button", { cls: "dsv-ad-chip dsv-tactile", text: "清除照片" });
			clrBtn.addEventListener("click", () => {
				plugin.settings.uiBgImagePath = "";
				void plugin.saveSettings();
				callbacks.onChanged();
				renderContent();
				new Notice("已清除自定义背景照片");
			});
		}
		gPhoto.createDiv({
			cls: "dsv-ad-hint",
			text: plugin.settings.uiBgImagePath
				? `当前：${plugin.settings.uiBgImagePath.split("/").pop()}`
				: "未上传（当前使用纯代码光学背景）",
		});

		const opRow = gPhoto.createDiv({ cls: "dsv-ad-slider-row" });
		const opMeta = opRow.createDiv({ cls: "dsv-ad-slider-meta" });
		opMeta.createSpan({ text: "背景照片透明度" });
		const opVal = opMeta.createEl("strong", { text: `${Math.round(plugin.settings.uiBgOpacity * 100)}%` });
		const opInput = opRow.createEl("input", { type: "range", cls: "dsv-ad-range" });
		opInput.min = "10";
		opInput.max = "88";
		opInput.step = "2";
		opInput.value = String(Math.round(plugin.settings.uiBgOpacity * 100));
		opInput.addEventListener("input", () => {
			const v = Number(opInput.value) / 100;
			plugin.settings.uiBgOpacity = v;
			opVal.setText(`${Math.round(v * 100)}%`);
			callbacks.onChanged();
		});
		opInput.addEventListener("change", () => {
			void plugin.saveSettings();
		});

		const blRow = gPhoto.createDiv({ cls: "dsv-ad-slider-row" });
		const blMeta = blRow.createDiv({ cls: "dsv-ad-slider-meta" });
		blMeta.createSpan({ text: "背景轻柔雾化" });
		const blVal = blMeta.createEl("strong", { text: `${plugin.settings.uiBgBlur}px` });
		const blInput = blRow.createEl("input", { type: "range", cls: "dsv-ad-range" });
		blInput.min = "0";
		blInput.max = "12";
		blInput.step = "0.5";
		blInput.value = String(plugin.settings.uiBgBlur);
		blInput.addEventListener("input", () => {
			const v = Number(blInput.value);
			plugin.settings.uiBgBlur = v;
			blVal.setText(`${v}px`);
			callbacks.onChanged();
		});
		blInput.addEventListener("change", () => {
			void plugin.saveSettings();
		});

		// 3. 纯代码光学背景 + 灯光氛围
		const gVibe = drawerEl.createDiv({ cls: "dsv-ad-group" });
		gVibe.createDiv({ cls: "dsv-ad-gtitle" }).createSpan({ text: "纯代码光学背景 & 灯光氛围" });
		const vibeGrid = gVibe.createDiv({ cls: "dsv-ad-grid" });
		for (const v of VIBE_OPTIONS) {
			const b = vibeGrid.createEl("button", {
				cls: `dsv-ad-choice dsv-tactile${plugin.settings.uiVibeTheme === v.id ? " is-active" : ""}`,
			});
			b.createSpan({ text: v.name });
			b.createEl("small", { text: v.desc });
			b.addEventListener("click", () => {
				plugin.settings.uiVibeTheme = v.id;
				void plugin.saveSettings();
				callbacks.onChanged();
				renderContent();
			});
		}
		const lightRow = gVibe.createDiv({ cls: "dsv-ad-pills" });
		for (const l of LIGHTING_OPTIONS) {
			const c = lightRow.createEl("button", {
				cls: `dsv-ad-chip dsv-tactile${plugin.settings.uiLighting === l.id ? " is-active" : ""}`,
				text: l.name,
			});
			c.addEventListener("click", () => {
				plugin.settings.uiLighting = l.id;
				void plugin.saveSettings();
				callbacks.onChanged();
				renderContent();
			});
		}

		// 4. 按压触感（严禁弹跳落地）& 防误触关闭位置
		const gFeel = drawerEl.createDiv({ cls: "dsv-ad-group" });
		gFeel.createDiv({ cls: "dsv-ad-gtitle" }).createSpan({ text: "按压反馈手感（无弹跳落地）与防误触" });
		const feelGrid = gFeel.createDiv({ cls: "dsv-ad-grid" });
		for (const sp of SPRING_OPTIONS) {
			const b = feelGrid.createEl("button", {
				cls: `dsv-ad-choice dsv-tactile${plugin.settings.uiSpringFeel === sp.id ? " is-active" : ""}`,
			});
			b.createSpan({ text: sp.name });
			b.createEl("small", { text: sp.desc });
			b.addEventListener("click", () => {
				plugin.settings.uiSpringFeel = sp.id;
				void plugin.saveSettings();
				callbacks.onChanged();
				renderContent();
			});
		}
		const closeRow = gFeel.createDiv({ cls: "dsv-ad-pills" });
		for (const cp of CLOSE_OPTIONS) {
			const c = closeRow.createEl("button", {
				cls: `dsv-ad-chip dsv-tactile${plugin.settings.uiClosePlacement === cp.id ? " is-active" : ""}`,
				text: cp.name,
			});
			c.addEventListener("click", () => {
				plugin.settings.uiClosePlacement = cp.id;
				void plugin.saveSettings();
				callbacks.onChanged();
				renderContent();
			});
		}

		const fullBtn = drawerEl.createEl("button", {
			cls: "dsv-ad-full-btn dsv-tactile",
			text: "打开插件完整设置（API Key / 模型 / 自定义技能）",
		});
		fullBtn.addEventListener("click", () => {
			close();
			callbacks.onOpenFullSettings();
		});
	};

	const open = (): void => {
		if (openState) return;
		openState = true;
		if (!backdropEl) {
			backdropEl = modalEl.createDiv({ cls: "dsv-popover-backdrop is-drawer" });
			backdropEl.addEventListener("click", () => close());
		}
		if (!drawerEl) {
			drawerEl = modalEl.createDiv({ cls: "dsv-appear-drawer" });
		}
		renderContent();
		callbacks.onVisibilityChange(true);
	};

	const close = (): void => {
		if (!openState) return;
		openState = false;
		backdropEl?.remove();
		backdropEl = null;
		drawerEl?.remove();
		drawerEl = null;
		callbacks.onVisibilityChange(false);
	};

	return {
		open,
		close,
		toggle: () => (openState ? close() : open()),
		isOpen: () => openState,
		destroy: () => close(),
	};
}
