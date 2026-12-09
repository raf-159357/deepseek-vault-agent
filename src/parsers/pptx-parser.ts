/** Local PPTX extraction; slide images are returned, not interpreted as text. */
import { unzipSync, strFromU8 } from "fflate";

export interface PptxImage { path: string; data: Uint8Array; }
export interface PptxSlide { page: number; text: string; notes: string; images: PptxImage[]; }
export interface PptxChunk { firstPage: number; lastPage: number; slides: PptxSlide[]; text: string; }

const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PRESENTATION = "http://schemas.openxmlformats.org/presentationml/2006/main";
const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 100 * 1024 * 1024;

type Files = Record<string, Uint8Array>;
interface Relationship { id: string; type: string; target: string; }

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
	let crc = index;
	for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
	return crc >>> 0;
});

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

/** Read central-directory CRCs in fflate's entry order, including ZIP64 archives. */
function centralChecksums(data: Uint8Array): number[] {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const u16 = (at: number): number => {
		if (at < 0 || at + 2 > data.length) throw new Error("Invalid PPTX ZIP metadata");
		return view.getUint16(at, true);
	};
	const u32 = (at: number): number => {
		if (at < 0 || at + 4 > data.length) throw new Error("Invalid PPTX ZIP metadata");
		return view.getUint32(at, true);
	};
	const u64 = (at: number): number => {
		const number = u32(at) + u32(at + 4) * 0x100000000;
		if (!Number.isSafeInteger(number)) throw new Error("Invalid PPTX ZIP64 size");
		return number;
	};
	let eocd = data.length - 22;
	const min = Math.max(0, data.length - 65557);
	while (eocd >= min && (u32(eocd) !== 0x06054b50 || eocd + 22 + u16(eocd + 20) !== data.length)) eocd--;
	if (eocd < min) throw new Error("Invalid PPTX ZIP directory");
	if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0 || u16(eocd + 8) !== u16(eocd + 10)) throw new Error("Multi-disk PPTX ZIP is unsupported");
	let count = u16(eocd + 8);
	let offset = u32(eocd + 16);
	if (eocd >= 20 && u32(eocd - 20) === 0x07064b50) {
		if (u32(eocd - 16) !== 0 || u32(eocd - 4) !== 1) throw new Error("Multi-disk PPTX ZIP64 is unsupported");
		const zip64 = u64(eocd - 12);
		if (u32(zip64) !== 0x06064b50 || u32(zip64 + 16) !== 0 || u32(zip64 + 20) !== 0) throw new Error("Invalid PPTX ZIP64 directory");
		count = u64(zip64 + 32);
		if (u64(zip64 + 24) !== count) throw new Error("Invalid PPTX ZIP64 entry count");
		offset = u64(zip64 + 48);
	}
	if (count > Math.floor(data.length / 46) || offset > eocd) throw new Error("Invalid PPTX ZIP directory bounds");
	const checksums: number[] = [];
	for (let i = 0; i < count; i++) {
		if (offset + 46 > data.length || u32(offset) !== 0x02014b50) throw new Error("Invalid PPTX ZIP entry");
		const next = offset + 46 + u16(offset + 28) + u16(offset + 30) + u16(offset + 32);
		if (next > eocd) throw new Error("Invalid PPTX ZIP entry bounds");
		checksums.push(u32(offset + 16));
		offset = next;
	}
	return checksums;
}

function xml(files: Files, path: string): Document {
	const data = files[path];
	if (!data) throw new Error(`PPTX is missing ${path}`);
	const doc = new DOMParser().parseFromString(strFromU8(data), "application/xml");
	if (doc.getElementsByTagName("parsererror").length) throw new Error(`Invalid PPTX XML: ${path}`);
	return doc;
}

function resolvePath(baseFile: string, target: string): string {
	const parts = target.startsWith("/") ? [] : baseFile.split("/").slice(0, -1);
	for (const part of target.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (!parts.length) throw new Error("Invalid PPTX relationship path");
			parts.pop();
		} else parts.push(part);
	}
	return parts.join("/");
}

function relsPath(path: string): string {
	const slash = path.lastIndexOf("/");
	return `${path.slice(0, slash)}/_rels/${path.slice(slash + 1)}.rels`;
}

function relationships(files: Files, path: string): Relationship[] {
	const relPath = relsPath(path);
	if (!files[relPath]) return [];
	const elements = xml(files, relPath).getElementsByTagNameNS("*", "Relationship");
	return Array.from(elements).filter((el) => el.getAttribute("TargetMode") !== "External").map((el) => ({
		id: el.getAttribute("Id") ?? "",
		type: el.getAttribute("Type") ?? "",
		target: resolvePath(path, el.getAttribute("Target") ?? ""),
	}));
}

function paragraphs(doc: Document): string {
	return Array.from(doc.getElementsByTagNameNS(DRAWING, "p"))
		.map((p) => Array.from(p.getElementsByTagNameNS(DRAWING, "t")).map((el) => el.textContent ?? "").join(""))
		.filter((line) => line.trim().length > 0).join("\n");
}

/** Throws rather than silently dropping unsupported or oversized source material. */
export function parsePptx(input: ArrayBuffer | Uint8Array, options: { skipMedia?: boolean } = {}): PptxSlide[] {
	const data = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (data.byteLength > MAX_ARCHIVE_BYTES) throw new Error("PPTX exceeds the 50 MB input limit");
	const skipMedia = options.skipMedia === true;
	const checksums = centralChecksums(data);
	let expanded = 0;
	let entryIndex = 0;
	const selected = new Map<string, { size: number; crc: number }>();
	const files = unzipSync(data, { filter: (entry) => {
		const crc = checksums[entryIndex++];
		if (crc === undefined) throw new Error("PPTX ZIP entry count mismatch");
		const isMedia = /^ppt\/media\/[^/]+$/i.test(entry.name);
		const wanted = entry.name === "ppt/presentation.xml" || entry.name === "ppt/_rels/presentation.xml.rels" ||
			/^ppt\/(slides|notesSlides)\/(?:_rels\/)?[^/]+\.(?:xml|rels)$/i.test(entry.name) || (!skipMedia && isMedia);
		if (!wanted) return false;
		if (selected.has(entry.name)) throw new Error(`Duplicate PPTX entry: ${entry.name}`);
		if (!Number.isSafeInteger(entry.size) || !Number.isSafeInteger(entry.originalSize) || entry.size < 0 || entry.originalSize < 0 || entry.size > MAX_ARCHIVE_BYTES) throw new Error(`Invalid PPTX entry size: ${entry.name}`);
		if (entry.compression !== 0 && entry.compression !== 8) throw new Error(`Unsupported PPTX compression: ${entry.name}`);
		if (entry.compression === 0 && entry.size !== entry.originalSize) throw new Error(`PPTX stored entry size mismatch: ${entry.name}`);
		if (entry.originalSize > MAX_ENTRY_BYTES) throw new Error(`PPTX entry exceeds 16 MB: ${entry.name}`);
		expanded += entry.originalSize;
		if (expanded > MAX_EXPANDED_BYTES) throw new Error("PPTX expanded content exceeds 100 MB");
		selected.set(entry.name, { size: entry.originalSize, crc });
		return true;
	} });
	if (entryIndex !== checksums.length) throw new Error("PPTX ZIP entry count mismatch");
	for (const [name, expected] of selected) {
		const bytes = files[name];
		if (!bytes || bytes.length !== expected.size || crc32(bytes) !== expected.crc) throw new Error(`PPTX entry is incomplete or corrupted: ${name}`);
	}
	const presentationPath = "ppt/presentation.xml";
	const rels = relationships(files, presentationPath);
	const slideIds = Array.from(xml(files, presentationPath).getElementsByTagNameNS(PRESENTATION, "sldId"));
	if (!slideIds.length) throw new Error("PPTX contains no slides");
	return slideIds.map((slideId, index) => {
		const id = slideId.getAttributeNS(OFFICE_REL, "id");
		const slidePath = rels.find((rel) => rel.id === id && rel.type.endsWith("/slide"))?.target;
		if (!slidePath || !/^ppt\/slides\/[^/]+\.xml$/i.test(slidePath)) throw new Error(`Missing PPTX slide ${index + 1}`);
		const links = relationships(files, slidePath);
		const notePath = links.find((rel) => rel.type.endsWith("/notesSlide"))?.target;
		const images = links.filter((rel) => rel.type.endsWith("/image") && /^ppt\/media\//i.test(rel.target))
			.map((rel): PptxImage => {
				if (skipMedia) return { path: rel.target, data: new Uint8Array() };
				const image = files[rel.target];
				if (!image) throw new Error(`Missing PPTX image ${rel.target}`);
				return { path: rel.target, data: image };
			});
		return { page: index + 1, text: paragraphs(xml(files, slidePath)),
			notes: notePath ? paragraphs(xml(files, notePath)) : "", images };
	});
}

export function chunkPptxSlides(slides: PptxSlide[], pagesPerChunk = 12): PptxChunk[] {
	if (!Number.isInteger(pagesPerChunk) || pagesPerChunk < 1 || pagesPerChunk > 15) throw new Error("Invalid PPTX chunk size");
	const chunks: PptxChunk[] = [];
	for (let i = 0; i < slides.length; i += pagesPerChunk) {
		const part = slides.slice(i, i + pagesPerChunk);
		chunks.push({ firstPage: part[0].page, lastPage: part[part.length - 1].page, slides: part,
			text: part.map((slide) => `## 第 ${slide.page} 页\n${slide.text || "（无可提取文本）"}${slide.notes ? `\n备注：${slide.notes}` : ""}${slide.images.length ? `\n图片：${slide.images.length} 张（需另行识别）` : ""}`).join("\n\n") });
	}
	return chunks;
}
