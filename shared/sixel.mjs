// Pure-JS RGBA -> Sixel encoder optimized for crisp terminal diagrams.
// Emits per-row strips so fullscreen/alt-screen scrolling never clips or drops an image.

const MAX_COLORS = 256;

function packRgb(r, g, b) {
	return (r << 16) | (g << 8) | b;
}

function unpackRgb(key) {
	return [(key >> 16) & 0xff, (key >> 8) & 0xff, key & 0xff];
}

function colorDistSq(r1, g1, b1, r2, g2, b2) {
	const dr = r1 - r2;
	const dg = g1 - g2;
	const db = b1 - b2;
	return dr * dr + dg * dg + db * db;
}

/**
 * Build a palette of up to `maxColors` RGB entries from an RGBA buffer.
 * Preserves exact colors when unique opaque colors <= maxColors (common for diagrams).
 * Falls back to popularity quantization with bucket shifts when > maxColors.
 */
function buildPalette(rgba, width, height, maxColors = MAX_COLORS) {
	const total = width * height;
	const exact = new Map();
	let overflow = false;

	for (let i = 0; i < total; i++) {
		const o = i * 4;
		if (rgba[o + 3] < 128) continue;
		const key = packRgb(rgba[o], rgba[o + 1], rgba[o + 2]);
		const count = exact.get(key);
		if (count !== undefined) {
			exact.set(key, count + 1);
		} else if (exact.size < maxColors) {
			exact.set(key, 1);
		} else {
			overflow = true;
			break;
		}
	}

	if (!overflow) {
		const palette = [];
		const lookup = new Map();
		for (const key of exact.keys()) {
			const idx = palette.length;
			palette.push(unpackRgb(key));
			lookup.set(key, idx);
		}
		return { palette, exactLookup: lookup };
	}

	// Count colors quantized to 5 bits per channel (32x32x32 = 32768 buckets)
	// and average the actual RGB values inside each bucket for cleaner anti-aliasing.
	const buckets = new Map();
	for (let i = 0; i < total; i++) {
		const o = i * 4;
		if (rgba[o + 3] < 128) continue;
		const r = rgba[o];
		const g = rgba[o + 1];
		const b = rgba[o + 2];
		const qkey = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
		let entry = buckets.get(qkey);
		if (!entry) {
			entry = { count: 0, rs: 0, gs: 0, bs: 0 };
			buckets.set(qkey, entry);
		}
		entry.count++;
		entry.rs += r;
		entry.gs += g;
		entry.bs += b;
	}

	const sorted = [...buckets.values()].sort((a, b) => b.count - a.count).slice(0, maxColors);
	const palette = sorted.map(e => [
		Math.round(e.rs / e.count),
		Math.round(e.gs / e.count),
		Math.round(e.bs / e.count),
	]);
	return { palette, exactLookup: null };
}

function mapPixel(r, g, b, palette, exactLookup, nearestCache) {
	const key = packRgb(r, g, b);
	if (exactLookup) {
		const idx = exactLookup.get(key);
		if (idx !== undefined) return idx;
	}
	const cached = nearestCache.get(key);
	if (cached !== undefined) return cached;

	let bestIdx = 0;
	let bestDist = Infinity;
	for (let i = 0; i < palette.length; i++) {
		const p = palette[i];
		const d = colorDistSq(r, g, b, p[0], p[1], p[2]);
		if (d < bestDist) {
			bestDist = d;
			bestIdx = i;
			if (d === 0) break;
		}
	}
	nearestCache.set(key, bestIdx);
	return bestIdx;
}

function appendRle(out, code, count) {
	const ch = String.fromCharCode(code + 63);
	if (count >= 4) {
		out.push(`!${count}${ch}`);
	} else {
		for (let i = 0; i < count; i++) out.push(ch);
	}
}

function encodeStrip(indices, width, y0, y1, palette, paletteDefs) {
	const stripHeight = y1 - y0;
	const usedColors = new Set();
	for (let y = y0; y < y1; y++) {
		const rowOffset = y * width;
		for (let x = 0; x < width; x++) {
			const idx = indices[rowOffset + x];
			if (idx >= 0) usedColors.add(idx);
		}
	}

	// DCS P1=0 (default aspect), P2=1 (leave unset pixels transparent), P3=0; 'q' enters sixel mode.
	const out = [`\x1bP0;1;0q"1;1;${width};${stripHeight}`];
	if (!usedColors.size) {
		out.push("\x1b\\");
		return out.join("");
	}

	for (const idx of usedColors) {
		out.push(paletteDefs[idx]);
	}

	const bandWidth = width;
	const colorColumns = new Uint8Array(bandWidth);

	for (let bandY = y0; bandY < y1; bandY += 6) {
		if (bandY > y0) out.push("-");
		const bandHeight = Math.min(6, y1 - bandY);
		const bandColors = new Set();
		for (let dy = 0; dy < bandHeight; dy++) {
			const rowOffset = (bandY + dy) * width;
			for (let x = 0; x < width; x++) {
				const idx = indices[rowOffset + x];
				if (idx >= 0) bandColors.add(idx);
			}
		}

		let firstColor = true;
		for (const colorIdx of bandColors) {
			colorColumns.fill(0);
			let minX = bandWidth;
			let maxX = -1;
			for (let dy = 0; dy < bandHeight; dy++) {
				const bit = 1 << dy;
				const rowOffset = (bandY + dy) * width;
				for (let x = 0; x < width; x++) {
					if (indices[rowOffset + x] === colorIdx) {
						colorColumns[x] |= bit;
						if (x < minX) minX = x;
						if (x > maxX) maxX = x;
					}
				}
			}
			if (maxX < minX) continue;
			if (!firstColor) out.push("$");
			firstColor = false;
			out.push(`#${colorIdx}`);
			if (minX > 0) appendRle(out, 0, minX);
			let runCode = colorColumns[minX];
			let runLen = 1;
			for (let x = minX + 1; x <= maxX; x++) {
				const code = colorColumns[x];
				if (code === runCode) {
					runLen++;
				} else {
					appendRle(out, runCode, runLen);
					runCode = code;
					runLen = 1;
				}
			}
			appendRle(out, runCode, runLen);
		}
	}

	out.push("\x1b\\");
	return out.join("");
}

/**
 * Encode an RGBA buffer into per-row Sixel DCS sequences.
 * @param {Uint8Array} rgba - Raw RGBA pixels (width * height * 4)
 * @param {number} width - Image width in pixels
 * @param {number} height - Image height in pixels
 * @param {number} cellHeightPx - Terminal cell height in pixels
 * @param {{ maxColors?: number }} [options]
 * @returns {{ strips: string[], rows: number, widthPx: number, heightPx: number }}
 */
export function encodeSixelRows(rgba, width, height, cellHeightPx, options = {}) {
	if (!rgba || !(width >= 1) || !(height >= 1) || !(cellHeightPx >= 1)) {
		return { strips: [], rows: 0, widthPx: 0, heightPx: 0 };
	}
	const step = Math.max(1, Math.round(cellHeightPx));
	const { palette, exactLookup } = buildPalette(rgba, width, height, options.maxColors ?? MAX_COLORS);
	const paletteDefs = palette.map(([r, g, b], idx) =>
		`#${idx};2;${Math.round(r * 100 / 255)};${Math.round(g * 100 / 255)};${Math.round(b * 100 / 255)}`
	);

	const total = width * height;
	const indices = new Int16Array(total);
	const nearestCache = new Map();
	for (let i = 0; i < total; i++) {
		const o = i * 4;
		indices[i] = rgba[o + 3] < 128
			? -1
			: mapPixel(rgba[o], rgba[o + 1], rgba[o + 2], palette, exactLookup, nearestCache);
	}

	const strips = [];
	for (let y0 = 0; y0 < height; y0 += step) {
		const y1 = Math.min(height, y0 + step);
		strips.push(encodeStrip(indices, width, y0, y1, palette, paletteDefs));
	}
	return { strips, rows: strips.length, widthPx: width, heightPx: height };
}
