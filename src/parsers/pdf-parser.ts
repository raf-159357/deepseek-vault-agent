import { loadPdfJs } from "obsidian";

export interface PdfPage { page: number; text: string; }
export interface PdfExtraction { pages: PdfPage[]; emptyPages: number[]; }

interface PdfTextItem { str?: unknown; hasEOL?: unknown; }
interface PdfPageProxy { getTextContent(): Promise<{ items: PdfTextItem[] }>; cleanup(): unknown; }
interface PdfDocumentProxy { numPages: number; getPage(page: number): Promise<PdfPageProxy>; }
interface PdfLoadingTask { promise: Promise<PdfDocumentProxy>; destroy(): Promise<void>; }
interface PdfJs { getDocument(options: {
	data: Uint8Array; disableFontFace: boolean; useSystemFonts: boolean; isEvalSupported: boolean;
	cMapUrl: string; cMapPacked: boolean; standardFontDataUrl: string;
}): PdfLoadingTask; }

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_PAGES = 500;
const MAX_TEXT_CHARS = 2_000_000;

/** PDF.js comes from Obsidian; PDF bytes remain in the client, without OCR. */
export async function parsePdf(input: ArrayBuffer | Uint8Array): Promise<PdfExtraction> {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (!bytes.length || bytes.length > MAX_PDF_BYTES) throw new Error("PDF 为空或超过 50 MiB 限制");
	const pdfjs = await loadPdfJs() as PdfJs;
	if (!pdfjs || typeof pdfjs.getDocument !== "function") throw new Error("当前 Obsidian 环境无法加载 PDF 解析器");
	// PDF.js may transfer the buffer to a worker; keep the caller's copy intact.
	const task = pdfjs.getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false, isEvalSupported: false,
		// These are the local asset paths used by Obsidian's own PDF viewer.
		cMapUrl: "/lib/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/lib/pdfjs/standard_fonts/" });
	try {
		const doc = await task.promise;
		if (!Number.isInteger(doc.numPages) || doc.numPages < 1 || doc.numPages > MAX_PAGES) {
			throw new Error("PDF 页数为空或超过 500 页限制");
		}
		const pages: PdfPage[] = [];
		const emptyPages: number[] = [];
		let total = 0;
		for (let page = 1; page <= doc.numPages; page++) {
			const proxy = await doc.getPage(page);
			try {
				const content = await proxy.getTextContent();
				if (!Array.isArray(content.items)) throw new Error(`PDF 第 ${page} 页文本结构无效`);
				const text = content.items
					.map((item) => {
						const str = typeof item.str === "string" ? item.str : "";
						return item.hasEOL === true ? `${str}\n` : str;
					})
					.join("")
					.replace(/[ \t]+\n/g, "\n")
					.replace(/\n{3,}/g, "\n\n")
					.trim();
				total += text.length;
				if (total > MAX_TEXT_CHARS) throw new Error("PDF 可提取文本超过 200 万字符限制");
				pages.push({ page, text });
				if (!text) emptyPages.push(page);
			} finally { proxy.cleanup(); }
		}
		return { pages, emptyPages };
	} finally { await task.destroy(); }
}
