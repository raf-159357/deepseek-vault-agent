/**
 * 随插件附带的审美增强 CSS Snippet（手帐 / 科研两用）。
 * 用户在设置里点一下，就复制到 {configDir}/snippets/editorial-journal-academic.css，
 * 再到「外观 → CSS 代码片段」里启用即可。插件不主动改用户的主题文件。
 */
import type { App } from "obsidian";

export const SNIPPET_NAME = "editorial-journal-academic.css";

export const EDITORIAL_SNIPPET = `/* Editorial Craft — 手帐 / 科研排版增强
 * 由 DeepSeek Vault Agent 提供。全部走 Obsidian 主题变量，深浅主题都跟随。
 * 用法：外观 → CSS 代码片段 → 刷新 → 打开 editorial-journal-academic
 *
 * 倾角是手帐专属：只有 frontmatter 写了 cssclasses: [dsv-journal] 的笔记才会歪，
 * 其余笔记（论文、医学图表、嵌入笔记）保持干净画廊，不会被转歪。
 */

/* —— 一、暖纸底与中文行高 —— */
.markdown-rendered,
.markdown-preview-view {
	line-height: 1.78;
	letter-spacing: 0.005em;
}

.markdown-rendered p {
	margin-block: 0.62em;
}

/* 正文微纹：极浅纸纹，只在浅色主题下生效 */
.theme-light .markdown-preview-view,
.theme-light .markdown-rendered {
	background-image: radial-gradient(rgba(120, 100, 70, 0.045) 0.6px, transparent 0.6px);
	background-size: 4px 4px;
}

/* —— 二、通用图片：干净画廊细框，不倾斜 —— */
.markdown-rendered p:has(> .internal-embed.image-embed) {
	margin-block: 0.9em;
}

.markdown-rendered .internal-embed.image-embed.is-loaded,
.markdown-rendered img {
	border-radius: 3px;
}

.markdown-rendered p:has(> .internal-embed.image-embed) img {
	border: 1px solid var(--background-modifier-border);
}

/* 图注：紧跟图片那一行斜体，做成边注 */
.markdown-rendered p:has(> .internal-embed.image-embed) + p em {
	display: block;
	margin-top: -2px;
	font-size: 0.84em;
	color: var(--text-muted);
	letter-spacing: 0.02em;
}

/* —— 三、手帐专属：拍立得相纸微倾（需 cssclasses: [dsv-journal]） —— */
.dsv-journal .markdown-rendered p:has(> .internal-embed.image-embed) {
	padding: 10px 10px 12px;
	background: var(--background-primary);
	border: 1px solid var(--background-modifier-border);
	border-radius: 4px;
	box-shadow:
		0 1px 1px rgba(0, 0, 0, 0.06),
		0 6px 16px rgba(0, 0, 0, 0.08);
	transform: rotate(-0.35deg);
	max-width: 92%;
}

/* 相纸下沿宽一点，才像拍立得 */
.dsv-journal .markdown-rendered p:has(> .internal-embed.image-embed) img {
	border: none;
}

.dsv-journal .markdown-rendered p:has(> .internal-embed.image-embed)::after {
	content: "";
	display: block;
	height: 6px;
}

/* —— 四、Callout 卡片化：柔和、有呼吸 —— */
.markdown-rendered .callout {
	border-radius: 8px;
	border-width: 1px;
	padding: 10px 14px;
	box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}

.markdown-rendered .callout[data-callout="abstract"],
.markdown-rendered .callout[data-callout="note"] {
	background: rgba(var(--interactive-accent-rgb), 0.06);
}

.markdown-rendered .callout[data-callout="warning"] {
	background: rgba(var(--color-orange-rgb, 214, 142, 60), 0.08);
}

.markdown-rendered .callout-title {
	font-weight: 600;
	letter-spacing: 0.01em;
}

/* —— 五、科研：元数据卡与三列表格 —— */
.markdown-rendered table {
	font-size: 0.92em;
	border-collapse: collapse;
}

.markdown-rendered th {
	font-weight: 600;
	letter-spacing: 0.01em;
	border-bottom: 1.5px solid var(--background-modifier-border);
}

.markdown-rendered td,
.markdown-rendered th {
	padding: 6px 10px;
}

/* 三列数据表右侧两列用等宽数字，便于纵向比对 */
.markdown-rendered table {
	font-variant-numeric: tabular-nums;
}

/* 元数据卡：笔记开头的 YAML 在阅读视图里做成小卡 */
.markdown-rendered .frontmatter-container {
	border-radius: 8px;
	padding: 8px 12px;
	background: var(--background-secondary);
}

/* —— 六、标题层级：出版物呼吸感 —— */
.markdown-rendered h1 {
	letter-spacing: -0.015em;
}

.markdown-rendered h2 {
	margin-top: 1.6em;
	padding-bottom: 0.3em;
	border-bottom: 1px solid var(--background-modifier-border);
}

.markdown-rendered h3 {
	margin-top: 1.2em;
}

/* —— 七、打印/导出：去阴影，留排版 —— */
@media print {
	.dsv-journal .markdown-rendered p:has(> .internal-embed.image-embed) {
		transform: none;
		box-shadow: none;
	}
}
`;

/** 复制到 snippets 目录；返回落盘路径。已存在则覆盖（用户随时可以改） */
export async function installEditorialSnippet(app: App): Promise<string> {
	const path = `${app.vault.configDir}/snippets/${SNIPPET_NAME}`;
	await app.vault.adapter.write(path, EDITORIAL_SNIPPET);
	return path;
}
