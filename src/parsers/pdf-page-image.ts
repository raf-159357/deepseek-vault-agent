import { loadPdfJs } from "obsidian";

export interface PdfPageImage {
	page: number;
	mime: "image/jpeg" | "image/png";
	bytes: Uint8Array;
	width: number;
	height: number;
	quality?: number;
}

interface PdfViewport { width: number; height: number; }
interface PdfRenderTask { promise: Promise<void>; }
interface PdfPageProxy {
	getViewport(options: { scale: number }): PdfViewport;
	render(options: { canvasContext: CanvasRenderingContext2D; canvas: HTMLCanvasElement; viewport: PdfViewport }): PdfRenderTask;
	cleanup(): unknown;
}
interface PdfDocumentProxy { numPages: number; getPage(page: number): Promise<PdfPageProxy>; }
interface PdfLoadingTask { promise: Promise<PdfDocumentProxy>; destroy(): Promise<void>; }
interface PdfJs { getDocument(options: {
	data: Uint8Array; disableFontFace: boolean; useSystemFonts: boolean; isEvalSupported: boolean;
	cMapUrl: string; cMapPacked: boolean; standardFontDataUrl: string; wasmUrl: string; iccUrl: string;
}): PdfLoadingTask; }

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_PAGES = 500;
const MAX_SIDE = 2400;
const MAX_PIXELS = 4_000_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

function encodeCanvas(canvas: HTMLCanvasElement, mime: PdfPageImage["mime"], quality?: number): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob((blob) => {
			if (!blob || blob.type !== mime) reject(new Error("此设备无法以所需图片格式导出页面"));
			else resolve(blob);
		}, mime, quality);
	});
}

/** Render exactly one physical page locally. This function never requests OCR or uploads the PDF. */
export async function renderPdfPageImage(
	input: ArrayBuffer | Uint8Array,
	page: number,
	options: { mime?: PdfPageImage["mime"] } = {}
): Promise<PdfPageImage> {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (!bytes.length || bytes.length > MAX_PDF_BYTES) throw new Error("PDF 为空或超过 50 MiB 限制");
	if (!Number.isInteger(page) || page < 1) throw new Error("PDF 页码必须为大于 0 的整数");
	const mime = options.mime ?? "image/jpeg";
	if (mime !== "image/jpeg" && mime !== "image/png") throw new Error("仅支持 JPEG 或 PNG 导出");
	const pdfjs = await loadPdfJs() as PdfJs;
	if (!pdfjs || typeof pdfjs.getDocument !== "function") throw new Error("当前 Obsidian 环境无法加载 PDF 解析器");
	const task = pdfjs.getDocument({ data: bytes.slice(), disableFontFace: false, useSystemFonts: true, isEvalSupported: false,
		cMapUrl: "/lib/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/lib/pdfjs/standard_fonts/",
		wasmUrl: "/lib/pdfjs/wasm/", iccUrl: "/lib/pdfjs/iccs/" });
	try {
		const doc = await task.promise;
		if (!Number.isInteger(doc.numPages) || doc.numPages < 1 || doc.numPages > MAX_PAGES) throw new Error("PDF 页数为空或超过 500 页限制");
		if (page > doc.numPages) throw new Error(`PDF 只有 ${doc.numPages} 页`);
		const source = await doc.getPage(page);
		let canvas: HTMLCanvasElement | null = null;
		try {
			const original = source.getViewport({ scale: 1 });
			if (!Number.isFinite(original.width) || !Number.isFinite(original.height) || original.width <= 0 || original.height <= 0) throw new Error("PDF 页面尺寸无效");
			let scale = Math.min(2, MAX_SIDE / original.width, MAX_SIDE / original.height, Math.sqrt(MAX_PIXELS / original.width / original.height));
			let viewport = source.getViewport({ scale });
			let width = Math.ceil(viewport.width);
			let height = Math.ceil(viewport.height);
			let adjustments = 0;
			while ((width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) && adjustments < 10) {
				adjustments++;
				scale *= 0.99;
				viewport = source.getViewport({ scale });
				width = Math.ceil(viewport.width);
				height = Math.ceil(viewport.height);
			}
			if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) throw new Error("PDF 渲染尺寸无效");
			canvas = activeDocument.createElement("canvas");
			canvas.width = width;
			canvas.height = height;
			const context = canvas.getContext("2d", { alpha: false });
			if (!context) throw new Error("此设备无法创建 PDF 页面画布");
			context.fillStyle = "#ffffff";
			context.fillRect(0, 0, width, height);
			await source.render({ canvasContext: context, canvas, viewport }).promise;
			const qualities: Array<number | undefined> = mime === "image/jpeg" ? [0.92, 0.76, 0.6, 0.45] : [undefined];
			for (const quality of qualities) {
				const blob = await encodeCanvas(canvas, mime, quality);
				if (blob.size > 0 && blob.size <= MAX_OUTPUT_BYTES) {
					return { page, mime, bytes: new Uint8Array(await blob.arrayBuffer()), width, height, quality };
				}
			}
			throw new Error("完整页面图片超过 4 MiB 限制，无法发送；请先缩小原始页面");
		} finally {
			if (canvas) { canvas.width = 0; canvas.height = 0; }
			source.cleanup();
		}
	} finally { await task.destroy(); }
}
