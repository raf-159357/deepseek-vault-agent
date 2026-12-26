import { App, TFile, normalizePath } from "obsidian";
import type { DeepSeekVoiceSettings, UiSpringFeel } from "../settings";
import { OpticalWebGLEngine } from "./optical-engine";

export interface ModalAtmosphereHandle {
	refresh: (settings: DeepSeekVoiceSettings) => void;
	setPaused: (paused: boolean) => void;
	destroy: () => void;
}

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
 * 为弹窗挂载 v1.1.1 完整视觉氛围层：
 * 1) 轻量化 30fps / 0.5x WebGL 纯代码光学背景（静谧纸墨 / 窗边树影 / 窗前微雨 / 晴光水影 / 丝绸流光），不支持时自动退化为纯 CSS
 * 2) 用户自由上传透明背景照片 + 轻柔雾化纱 + 视差微跟随
 * 3) Linear 天窗柔光 / Apple 边缘呼吸灯光
 * 4) 按压触感（不含弹跳落地）与点击涟漪环
 * 支持通过返回的 handle.refresh(settings) 在不关闭弹窗的前提下实时刷新全部外观。
 */
export function applyModalAtmosphere(
	modalEl: HTMLElement,
	app: App,
	settings: DeepSeekVoiceSettings
): ModalAtmosphereHandle {
	modalEl.addClass("dsv-sheet-modal");

	const cleanups: Array<() => void> = [];
	let tactileCleanup: (() => void) | null = null;
	let currentFeel: UiSpringFeel | null = null;
	let engine: OpticalWebGLEngine | null = null;
	let stageEl: HTMLElement | null = null;
	let opticalEl: HTMLElement | null = null;
	let photoEl: HTMLImageElement | null = null;
	let veilEl: HTMLElement | null = null;
	let lightingEl: HTMLElement | null = null;
	let fxCanvas: HTMLCanvasElement | null = null;

	const syncDatasets = (cfg: DeepSeekVoiceSettings): void => {
		if (!modalEl.dataset) return;
		modalEl.dataset.dsvTheme = cfg.uiVibeTheme;
		modalEl.dataset.dsvLighting = cfg.uiLighting;
		modalEl.dataset.dsvFeel = cfg.uiSpringFeel;
		modalEl.dataset.dsvClose = cfg.uiClosePlacement;
		modalEl.dataset.dsvIcons = cfg.uiIconPack;
	};

	const bindTactile = (feel: UiSpringFeel): void => {
		if (currentFeel === feel) return;
		tactileCleanup?.();
		tactileCleanup = attachTactilePress(modalEl, feel);
		currentFeel = feel;
	};

	// 仅在真实 DOM 环境下挂载背景、WebGL 与灯光层
	if (typeof modalEl.insertBefore === "function" && typeof modalEl.createDiv === "function") {
		for (const child of Array.from(modalEl.children ?? [])) {
			if (child.classList?.contains("dsv-bg-stage") || child.classList?.contains("dsv-fx-canvas")) {
				child.remove();
			}
		}

		const stage = modalEl.createDiv({ cls: "dsv-bg-stage" });
		stage.setAttribute("aria-hidden", "true");
		if (modalEl.firstChild && modalEl.firstChild !== stage) {
			modalEl.insertBefore(stage, modalEl.firstChild);
		}
		stageEl = stage;

		const glCanvas = stage.createEl("canvas", { cls: "dsv-bg-gl" });
		opticalEl = stage.createDiv({ cls: `dsv-optical is-${settings.uiVibeTheme}` });
		opticalEl.createDiv({ cls: "dsv-optical-a" });
		opticalEl.createDiv({ cls: "dsv-optical-b" });

		photoEl = stage.createEl("img", { cls: "dsv-bg-photo" });
		photoEl.alt = "";
		veilEl = stage.createDiv({ cls: "dsv-bg-veil" });

		stage.createDiv({ cls: "dsv-ambient-arc" });
		lightingEl = stage.createDiv({ cls: `dsv-lighting is-${settings.uiLighting}` });

		fxCanvas = modalEl.createEl("canvas", { cls: "dsv-fx-canvas" });
		fxCanvas.setAttribute("aria-hidden", "true");

		engine = new OpticalWebGLEngine(modalEl, glCanvas, fxCanvas, photoEl, settings.uiVibeTheme);
		stage.toggleClass("has-webgl", engine.isWebGLActive());

		// 将指针移动与点击轻量转发给光学引擎（视差 + 点击涟漪），绝不阻塞点击
		if (typeof modalEl.addEventListener === "function") {
			let lastX = 0;
			let lastY = 0;
			const onPointerMove = (evt: Event): void => {
				const pe = evt as PointerEvent;
				if (typeof modalEl.getBoundingClientRect !== "function") return;
				const rect = modalEl.getBoundingClientRect();
				const lx = (pe.clientX ?? 0) - rect.left;
				const ly = (pe.clientY ?? 0) - rect.top;
				engine?.onPointerMove(lx, ly, lx - lastX, ly - lastY);
				lastX = lx;
				lastY = ly;
			};
			const onPointerDown = (evt: Event): void => {
				const pe = evt as PointerEvent;
				if (typeof modalEl.getBoundingClientRect !== "function") return;
				const rect = modalEl.getBoundingClientRect();
				engine?.onClick((pe.clientX ?? 0) - rect.left, (pe.clientY ?? 0) - rect.top);
			};
			modalEl.addEventListener("pointermove", onPointerMove, { passive: true });
			modalEl.addEventListener("pointerdown", onPointerDown, { passive: true });
			cleanups.push(() => {
				if (typeof modalEl.removeEventListener === "function") {
					modalEl.removeEventListener("pointermove", onPointerMove);
					modalEl.removeEventListener("pointerdown", onPointerDown);
				}
			});
		}

		cleanups.push(() => {
			engine?.destroy();
			engine = null;
			stageEl?.remove();
			stageEl = null;
			fxCanvas?.remove();
			fxCanvas = null;
			modalEl.removeClass("has-custom-bg");
		});
	}

	const refresh = (cfg: DeepSeekVoiceSettings): void => {
		syncDatasets(cfg);
		bindTactile(cfg.uiSpringFeel);
		engine?.setTheme(cfg.uiVibeTheme);
		stageEl?.toggleClass("has-webgl", !!engine?.isWebGLActive());

		if (opticalEl) {
			opticalEl.className = `dsv-optical is-${cfg.uiVibeTheme}`;
		}
		if (lightingEl) {
			lightingEl.className = `dsv-lighting is-${cfg.uiLighting}`;
		}

		if (photoEl && veilEl) {
			const photoUrl = cfg.uiBgImagePath ? resolveBackgroundUrl(app, cfg.uiBgImagePath) : null;
			if (photoUrl) {
				modalEl.addClass("has-custom-bg");
				if (photoEl.src !== photoUrl) photoEl.src = photoUrl;
				photoEl.addClass("is-active");
				photoEl.toggleClass("has-blur", cfg.uiBgBlur > 0);
				photoEl.setCssProps({
					"--dsv-photo-opacity": String(cfg.uiBgOpacity),
					"--dsv-photo-blur": `${Math.max(0, cfg.uiBgBlur)}px`,
				});
				veilEl.addClass("is-active");
				engine?.setHasPhoto(true);
			} else {
				modalEl.removeClass("has-custom-bg");
				photoEl.removeClass("is-active");
				photoEl.removeClass("has-blur");
				if (typeof photoEl.removeAttribute === "function") photoEl.removeAttribute("src");
				veilEl.removeClass("is-active");
				engine?.setHasPhoto(false);
			}
		}
	};

	refresh(settings);

	return {
		refresh,
		setPaused: (paused: boolean) => {
			modalEl.toggleClass("has-popover", paused);
			engine?.setPaused(paused);
		},
		destroy: () => {
			tactileCleanup?.();
			tactileCleanup = null;
			for (const fn of cleanups) {
				try {
					fn();
				} catch {
					/* 清理时忽略 */
				}
			}
		},
	};
}

/**
 * 轻量按压触感（参考 Liquefy UI 物理阻尼思路，MIT；明确不包含弹跳落地动画）。
 * 使用事件委托，零内存泄漏，不阻塞点击事件。
 */
export function attachTactilePress(root: HTMLElement, feel: UiSpringFeel): () => void {
	if (feel === "off" || typeof root.addEventListener !== "function") return () => {};
	const SELECTOR =
		".dsv-tactile, .dsv-st-card, .dsv-tile, .dsv-droplet-btn, .dsv-dock-btn, .dsv-st-tab, .dsv-sag-pill, .dsv-smart-mini, .dsv-top-seg-btn, .dsv-lq-icon-btn, .dsv-close-pill";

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
 * 顶部安全区下拉手柄：
 * 避开 iOS/Android 右上角控制中心下滑热区，往下拖超过 92px（或快速轻甩）即可关闭抽屉。
 */
export function mountSheetGrabber(
	contentEl: HTMLElement,
	modalEl: HTMLElement,
	onClose: () => void,
	options: { hintText?: string } = {}
): HTMLElement {
	const bar = contentEl.createDiv({ cls: "dsv-grabber-bar" });
	const handle = bar.createDiv({ cls: "dsv-grabber-zone" });
	handle.setAttribute("title", "向下拖动关闭");
	handle.createDiv({ cls: "dsv-grabber-pill" });

	if (options.hintText) {
		bar.createSpan({ cls: "dsv-grabber-hint", text: options.hintText });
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
