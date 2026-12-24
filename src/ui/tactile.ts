import { App, TFile, normalizePath } from "obsidian";
import type { DeepSeekVoiceSettings, UiSpringFeel } from "../settings";
import { appendPluginIcon } from "./icons";

/** 解析用户自定义背景照片的可用 URL（同时支持库内路径与插件目录路径，不依赖 SettingTab 运行时） */
function resolveBackgroundUrl(app: App, rawPath: string): string | null {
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

/**
 * 为弹窗挂载 1.1 视觉氛围层（纯代码光学背景 / 用户自定义透明照片 + 轻柔雾化 / Linear 或 Apple 灯光）
 * 以及移动端安全区抽屉类名、按压触感（不含弹跳落地）。
 * 所有浏览器 API 均有安全守卫，Node 测试桩环境下零报错。
 */
export function applyModalAtmosphere(
	modalEl: HTMLElement,
	app: App,
	settings: DeepSeekVoiceSettings
): () => void {
	modalEl.addClass("dsv-sheet-modal");
	if (modalEl.dataset) {
		modalEl.dataset.dsvTheme = settings.uiVibeTheme;
		modalEl.dataset.dsvLighting = settings.uiLighting;
		modalEl.dataset.dsvFeel = settings.uiSpringFeel;
		modalEl.dataset.dsvClose = settings.uiClosePlacement;
	}

	const cleanups: Array<() => void> = [];

	// 仅在真实 DOM 环境下挂载背景与灯光层
	if (typeof modalEl.insertBefore === "function" && typeof modalEl.createDiv === "function") {
		for (const child of Array.from(modalEl.children ?? [])) {
			if (child.classList?.contains("dsv-bg-stage")) child.remove();
		}

		const stage = modalEl.createDiv({ cls: "dsv-bg-stage" });
		stage.setAttribute("aria-hidden", "true");
		if (modalEl.firstChild && modalEl.firstChild !== stage) {
			modalEl.insertBefore(stage, modalEl.firstChild);
		}

		const photoUrl = settings.uiBgImagePath ? resolveBackgroundUrl(app, settings.uiBgImagePath) : null;
		if (photoUrl) {
			modalEl.addClass("has-custom-bg");
			const photo = stage.createEl("img", { cls: "dsv-bg-photo" });
			photo.src = photoUrl;
			photo.alt = "";
			photo.setCssProps({
				opacity: String(settings.uiBgOpacity),
				filter: settings.uiBgBlur > 0 ? `blur(${settings.uiBgBlur}px)` : "none",
			});
			// 轻柔雾面层，保证深浅主题下正文绝对清晰可读
			stage.createDiv({ cls: "dsv-bg-veil" });
		} else {
			modalEl.removeClass("has-custom-bg");
			const optical = stage.createDiv({ cls: `dsv-optical is-${settings.uiVibeTheme}` });
			optical.createDiv({ cls: "dsv-optical-a" });
			optical.createDiv({ cls: "dsv-optical-b" });
		}

		if (settings.uiLighting !== "none") {
			stage.createDiv({ cls: `dsv-lighting is-${settings.uiLighting}` });
		}

		cleanups.push(() => {
			stage.remove();
			modalEl.removeClass("has-custom-bg");
		});
	}

	cleanups.push(attachTactilePress(modalEl, settings.uiSpringFeel));

	return () => {
		for (const fn of cleanups) {
			try {
				fn();
			} catch {
				/* 清理时忽略 */
			}
		}
	};
}

/**
 * 轻量按压触感（参考 Liquefy UI 物理阻尼思路，MIT；明确不包含弹跳落地动画）。
 * 使用事件委托，零内存泄漏，不阻塞点击事件。
 */
export function attachTactilePress(root: HTMLElement, feel: UiSpringFeel): () => void {
	if (feel === "off" || typeof root.addEventListener !== "function") return () => {};
	const SELECTOR =
		".dsv-tactile, .dsv-st-card, .dsv-tile, .dsv-droplet-btn, .dsv-dock-btn, .dsv-st-tab, .dsv-sag-pill, .dsv-hero-card";

	let activeEl: HTMLElement | null = null;

	const findTarget = (target: EventTarget | null): HTMLElement | null => {
		if (!target || typeof (target as HTMLElement).closest !== "function") return null;
		return (target as HTMLElement).closest<HTMLElement>(SELECTOR);
	};

	const clearActive = (): void => {
		if (!activeEl) return;
		activeEl.removeClass("is-tactile-down");
		if (feel === "magnetic") {
			activeEl.setCssProps({ "--dsv-mx": "0px", "--dsv-my": "0px" });
		}
		activeEl = null;
	};

	const onDown = (evt: Event): void => {
		const pe = evt as PointerEvent;
		const el = findTarget(pe.target);
		if (!el) return;
		clearActive();
		activeEl = el;
		el.addClass("is-tactile-down");
		if (feel === "magnetic" && typeof el.getBoundingClientRect === "function") {
			const rect = el.getBoundingClientRect();
			const dx = Math.max(-2.5, Math.min(2.5, ((pe.clientX - (rect.left + rect.width / 2)) / Math.max(1, rect.width)) * 5));
			const dy = Math.max(-2.5, Math.min(2.5, ((pe.clientY - (rect.top + rect.height / 2)) / Math.max(1, rect.height)) * 5));
			el.setCssProps({ "--dsv-mx": `${dx.toFixed(1)}px`, "--dsv-my": `${dy.toFixed(1)}px` });
		}
	};

	root.addEventListener("pointerdown", onDown, { passive: true });
	root.addEventListener("pointerup", clearActive, { passive: true });
	root.addEventListener("pointercancel", clearActive, { passive: true });
	root.addEventListener("pointerleave", clearActive, { passive: true });

	return () => {
		clearActive();
		if (typeof root.removeEventListener === "function") {
			root.removeEventListener("pointerdown", onDown);
			root.removeEventListener("pointerup", clearActive);
			root.removeEventListener("pointercancel", clearActive);
			root.removeEventListener("pointerleave", clearActive);
		}
	};
}

/**
 * 顶部安全区下拉手柄 + 防误触关闭键：
 * 1) 顶部下拉条避开 iOS/Android 右上角控制中心下滑热区，往下拖超过 92px 即可关闭抽屉
 * 2) 右侧安全关闭键放在安全区下方，单手易点且不会误触系统下滑
 */
export function mountSheetGrabber(
	contentEl: HTMLElement,
	modalEl: HTMLElement,
	onClose: () => void,
	options: { showSafeClose: boolean; closeTitle?: string }
): HTMLElement {
	const bar = contentEl.createDiv({ cls: "dsv-grabber-bar" });
	const handle = bar.createDiv({ cls: "dsv-grabber-zone" });
	handle.setAttribute("title", "向下拖动关闭");
	handle.createDiv({ cls: "dsv-grabber-pill" });

	if (options.showSafeClose) {
		const closeBtn = bar.createEl("button", { cls: "dsv-safe-close dsv-tactile" });
		closeBtn.setAttribute("aria-label", options.closeTitle ?? "关闭");
		closeBtn.setAttribute("title", options.closeTitle ?? "关闭");
		appendPluginIcon(closeBtn, "close", "lucide", "dsv-ico-svg", 16);
		if (!closeBtn.children.length) closeBtn.setText("×");
		closeBtn.addEventListener("click", (evt) => {
			evt.stopPropagation();
			onClose();
		});
	}

	if (typeof handle.addEventListener === "function") {
		let pointerId: number | null = null;
		let startY = 0;
		let startAt = 0;
		let dy = 0;

		const resetTransform = (): void => {
			modalEl.removeClass("is-sheet-dragging");
			modalEl.setCssProps({ "--dsv-drag-y": "0px" });
		};

		handle.addEventListener("pointerdown", (evt: Event) => {
			const pe = evt as PointerEvent;
			pointerId = pe.pointerId ?? 1;
			startY = pe.clientY ?? 0;
			startAt = Date.now();
			dy = 0;
			modalEl.addClass("is-sheet-dragging");
			try {
				handle.setPointerCapture?.(pointerId);
			} catch {
				/* 忽略不支持捕获的 WebView */
			}
		});

		handle.addEventListener("pointermove", (evt: Event) => {
			const pe = evt as PointerEvent;
			if (pointerId === null || (pe.pointerId !== undefined && pe.pointerId !== pointerId)) return;
			const raw = (pe.clientY ?? 0) - startY;
			// 向上拉只给轻微阻尼，向下拉 1:1 跟随
			dy = raw < 0 ? raw * 0.18 : raw;
			modalEl.setCssProps({ "--dsv-drag-y": `${Math.round(dy)}px` });
		});

		const finish = (evt: Event): void => {
			const pe = evt as PointerEvent;
			if (pointerId === null || (pe.pointerId !== undefined && pe.pointerId !== pointerId)) return;
			try {
				if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
			} catch {
				/* 忽略 */
			}
			const elapsed = Math.max(16, Date.now() - startAt);
			const velocity = dy / elapsed;
			const shouldClose = dy > 92 || (dy > 44 && velocity > 0.45);
			pointerId = null;
			dy = 0;
			resetTransform();
			if (shouldClose) onClose();
		};

		handle.addEventListener("pointerup", finish);
		handle.addEventListener("pointercancel", () => {
			pointerId = null;
			dy = 0;
			resetTransform();
		});
	}

	return bar;
}
