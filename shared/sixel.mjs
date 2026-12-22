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
	const rMean = (r1 + r2) >> 1;
	const dr = r1 - r2;
	const dg = g1 - g2;
	const db = b1 - b2;
	return ((512 + rMean) * dr * dr >> 8) + 4 * dg * dg + ((767 - rMean) * db * db >> 8);
}

function makeBox(buckets) {
	let rMin = 255, rMax = 0;
	let gMin = 255, gMax = 0;
	let bMin = 255, bMax = 0;
	let totalCount = 0;
	for (let i = 0; i < buckets.length; i++) {
		const b = buckets[i];
		if (b.r < rMin) rMin = b.r;
		if (b.r > rMax) rMax = b.r;
		if (b.g < gMin) gMin = b.g;
		if (b.g > gMax) gMax = b.g;
		if (b.b < bMin) bMin = b.b;
		if (b.b > bMax) bMax = b.b;
		totalCount += b.count;
	}
	const rSpan = rMax - rMin;
	const gSpan = gMax - gMin;
	const bSpan = bMax - bMin;
	// Weight green slightly higher for perceptual accuracy
	const rScore = rSpan * 1.0;
	const gScore = gSpan * 1.25;
	const bScore = bSpan * 0.9;
	const axis = gScore >= rScore && gScore >= bScore ? "g" : rScore >= bScore ? "r" : "b";
	const maxSpan = Math.max(rScore, gScore, bScore);
	const priority = buckets.length > 1 && maxSpan > 0 ? maxSpan * Math.log2(totalCount + 1) : 0;
	return { buckets, totalCount, axis, priority };
}

/**
 * Build a palette of up to `maxColors` RGB entries from an RGBA buffer.
 * Preserves exact colors when unique opaque colors <= maxColors (common for diagrams).
 * Falls back to perceptual median-cut quantization on 6-bit buckets when > maxColors,
 * ensuring small-area accents and multi-shade heatmap levels are never starved by anti-aliasing.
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

	// Quantize into 6-bit per channel buckets (64x64x64) preserving exact centroids
	const bucketMap = new Map();
	for (let i = 0; i < total; i++) {
		const o = i * 4;
		if (rgba[o + 3] < 128) continue;
		const r = rgba[o];
		const g = rgba[o + 1];
		const b = rgba[o + 2];
		const qkey = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
		let entry = bucketMap.get(qkey);
		if (!entry) {
			entry = { count: 0, rs: 0, gs: 0, bs: 0, r: 0, g: 0, b: 0 };
			bucketMap.set(qkey, entry);
		}
		entry.count++;
		entry.rs += r;
		entry.gs += g;
		entry.bs += b;
	}

	const allBuckets = [];
	for (const entry of bucketMap.values()) {
		entry.r = Math.round(entry.rs / entry.count);
		entry.g = Math.round(entry.gs / entry.count);
		entry.b = Math.round(entry.bs / entry.count);
		allBuckets.push(entry);
	}

	if (!allBuckets.length) return { palette: [], exactLookup: null };

	const boxes = [makeBox(allBuckets)];
	while (boxes.length < maxColors) {
		let bestIdx = -1;
		let bestPriority = 0;
		for (let i = 0; i < boxes.length; i++) {
			if (boxes[i].priority > bestPriority) {
				bestPriority = boxes[i].priority;
				bestIdx = i;
			}
		}
		if (bestIdx < 0) break;
		const box = boxes[bestIdx];
		const axis = box.axis;
		box.buckets.sort((a, b) => a[axis] - b[axis]);
		const half = box.totalCount / 2;
		let acc = 0;
		let split = 1;
		for (let i = 0; i < box.buckets.length - 1; i++) {
			acc += box.buckets[i].count;
			if (acc >= half) {
				split = i + 1;
				break;
			}
		}
		const left = box.buckets.slice(0, split);
		const right = box.buckets.slice(split);
		if (!left.length || !right.length) {
			box.priority = 0;
			continue;
		}
		boxes[bestIdx] = makeBox(left);
		boxes.push(makeBox(right));
	}

	// Deduplicate palette entries that collapse to the same Sixel 0..100 RGB triple
	const palette = [];
	const seenSixel = new Set();
	for (const box of boxes) {
		let rs = 0, gs = 0, bs = 0, count = 0;
		for (const entry of box.buckets) {
			rs += entry.rs;
			gs += entry.gs;
			bs += entry.bs;
			count += entry.count;
		}
		const r = Math.round(rs / count);
		const g = Math.round(gs / count);
		const b = Math.round(bs / count);
		const sixelKey = (Math.round(r * 100 / 255) << 14) | (Math.round(g * 100 / 255) << 7) | Math.round(b * 100 / 255);
		if (seenSixel.has(sixelKey)) continue;
		seenSixel.add(sixelKey);
		palette.push([r, g, b]);
	}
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
