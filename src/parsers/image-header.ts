export interface ImageHeader { mime: "image/png" | "image/jpeg"; width: number; height: number; }

/** Read dimensions before decoding. Reject truncated or unknown headers. */
export function readImageHeader(data: Uint8Array): ImageHeader {
	const u16be = (i: number): number => (data[i] << 8) | data[i + 1];
	const u32be = (i: number): number => data[i] * 0x1000000 + data[i + 1] * 0x10000 + data[i + 2] * 0x100 + data[i + 3];
	if (data.length >= 33 && [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => data[i] === n) && u32be(8) === 13 && data[12] === 73 && data[13] === 72 && data[14] === 68 && data[15] === 82) {
		let position = 8;
		let end = false;
		while (position + 12 <= data.length) {
			const length = u32be(position);
			if (length > data.length - position - 12) throw new Error("PNG 图片块不完整");
			const tag = String.fromCharCode(...data.subarray(position + 4, position + 8));
			if (position !== 8 && tag === "IHDR") throw new Error("PNG 图片头重复");
			if (["acTL", "fcTL", "fdAT"].includes(tag)) throw new Error("不支持动画 PNG");
			position += length + 12;
			if (tag === "IEND") { end = length === 0; break; }
		}
		if (!end || position !== data.length) throw new Error("PNG 图片不完整或包含多余数据");
		return { mime: "image/png", width: u32be(16), height: u32be(20) };
	}
	if (data.length >= 12 && data[0] === 82 && data[1] === 73 && data[2] === 70 && data[3] === 70 && data[8] === 87 && data[9] === 69 && data[10] === 66 && data[11] === 80) {
		throw new Error("暂不支持 WebP 图片识别，请转换为 PNG 或 JPEG");
	}
	if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
		let i = 2;
		let frame: ImageHeader | null = null;
		while (i + 3 < data.length) {
			if (data[i++] !== 0xff) throw new Error("JPEG 图片标记无效");
			while (i < data.length && data[i] === 0xff) i++;
			const marker = data[i++];
			if (marker === 0xd9 || marker === 0xda) break;
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
			if (i + 1 >= data.length) break;
			const size = u16be(i);
			if (size < 2 || i + size > data.length) throw new Error("JPEG 图片头不完整");
			if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
				if (![0xc0, 0xc1, 0xc2].includes(marker) || frame || size < 11 || size !== 8 + 3 * data[i + 7]) throw new Error("JPEG 图片帧不受支持");
				frame = { mime: "image/jpeg", width: u16be(i + 5), height: u16be(i + 3) };
			}
			i += size;
		}
		if (frame) return frame;
		throw new Error("JPEG 图片尺寸无法识别");
	}
	throw new Error("图片格式不支持，仅接受 PNG 或 JPEG");
}
