/**
 * 拍照之后的那一步：先框选，再把图放进暂存池。
 * 两个弹窗（语音笔记 / AI 指令）共用这一份流程。
 *
 * 注意这里不写盘、不插当前笔记：用户此刻可能只是要新建一篇，
 * 老笔记一个字节都不该动。真正的归档发生在「确认写入」那一刻（见 shot-save.ts）。
 */
import type { App } from "obsidian";
import { openCropSheet } from "./crop";
import { FULL_RECT } from "./crop-math";
import { cropImage } from "./image";
import { stageShot } from "./shot-save";
import type { PickedImage } from "./types";

export interface ShotPrefs {
	/** 拍完是否先框选 */
	crop: boolean;
	/** 框完是否随笔记归档（否：只发给模型看，不进库） */
	save: boolean;
	/** 用户在框选层里改了勾选，持久化到设置 */
	onSavePref: (save: boolean) => Promise<void>;
}

/** 返回可直接使用的图（已带占位符 token）；用户取消框选时返回 null */
export async function prepareShot(app: App, picked: PickedImage, prefs: ShotPrefs): Promise<PickedImage | null> {
	let image = picked;
	let save = prefs.save;

	if (prefs.crop) {
		const base = picked.original ?? picked.dataUrl;
		const choice = await openCropSheet(base, picked.crop ?? FULL_RECT, prefs.save);
		if (!choice) return null;
		if (choice.save !== prefs.save) {
			save = choice.save;
			await prefs.onSavePref(choice.save);
		}
		image = await cropImage(base, choice.rect, picked);
	}

	if (!save) return image;

	// 只暂存：给一个占位符，落盘时才知道该进哪篇笔记的 assets
	return stageShot(image);
}
