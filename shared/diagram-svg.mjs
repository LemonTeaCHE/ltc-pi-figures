import { parse, render } from "pele";
import { createHash } from "node:crypto";
import { figureRules, FIGURE_CORNERS } from "./figure-rules.mjs";
import { figureText } from "./figure-text.mjs";
import { terminalSvg } from "./terminal-svg.mjs";

const models = new Map();
const drawings = new Map();
const metrics = new Map();
let modelBytes = 0;
let drawingBytes = 0;
const hash = value => createHash("sha256").update(value).digest("hex");
const touch = (cache, key) => {
	const entry = cache.get(key);
	if (entry) { cache.delete(key); cache.set(key, entry); }
	return entry;
};
function measure(text, size, style) {
	const effective = style & 24 ? size / 1.2 : size;
	const key = `${effective}:${style & 3}`;
	let face = touch(metrics, key);
	if (!face) {
		face = figureText(effective, style);
		if (metrics.size >= 32) metrics.delete(metrics.keys().next().value);
		metrics.set(key, face);
	}
	return face.measure(text);
}

function sharpenEdgeBends(svg) {
	if (FIGURE_CORNERS.edgeBends !== "sharp") return svg;
	return svg.replace(/(<path\b[^>]*\bd=")([^"]*)(")/g, (_match, open, d, close) =>
		open + d.replace(/Q\s*(-?[\d.]+),(-?[\d.]+)\s+(-?[\d.]+),(-?[\d.]+)/g,
			(_bend, cx, cy, x, y) => `L${cx},${cy} L${x},${y}`) + close);
}

export function prepareSvg(input) {
	const { source, em, palette } = input;
	if (typeof source !== "string" || !source.trim() || Buffer.byteLength(source) > 256 * 1024
		|| !(Number.isFinite(em) && em > 0)) throw new Error("Invalid SVG input.");
	const key = hash(JSON.stringify(["svg", source, em, palette]));
	const cached = touch(drawings, key);
	if (cached) return cached.value;
	const value = terminalSvg(source, palette);
	const bytes = Buffer.byteLength(value.svg) * 2 + 512;
	if (bytes <= 4 * 1024 * 1024) {
		while (drawings.size && (drawings.size >= 64 || drawingBytes + bytes > 4 * 1024 * 1024)) {
			const oldest = drawings.keys().next().value;
			drawingBytes -= drawings.get(oldest).bytes; drawings.delete(oldest);
		}
		drawings.set(key, { value, bytes }); drawingBytes += bytes;
	}
	return value;
}

export function prepareDiagram(input) {
	const { kind, source, width, em, palette } = input;
	if (kind !== "mermaid" || typeof source !== "string" || Buffer.byteLength(source) > 256 * 1024
		|| ![width, em].every(value => Number.isFinite(value) && value > 0)) throw new Error("Invalid diagram input.");
	const key = hash(JSON.stringify(input));
	const cached = touch(drawings, key);
	if (cached) return cached.value;
	const rules = figureRules(em);
	const modelKey = hash(JSON.stringify([source, em]));
	let entry = touch(models, modelKey);
	if (!entry) {
		const config = {
			flowchart: {
				nodeSpacing: Math.round(em * 1.35),
				rankSpacing: Math.round(em * 2.1),
				wrappingWidth: Math.min(220, em * 15),
				curve: FIGURE_CORNERS.edgeCurve,
			},
		};
		const model = parse(source, { limit: 65536, maxEdges: 512, config });
		const bytes = Buffer.byteLength(source) * 4 + 4096;
		entry = { model, bytes };
		while (models.size && (models.size >= 64 || modelBytes + bytes > 2 * 1024 * 1024)) {
			const oldest = models.keys().next().value;
			modelBytes -= models.get(oldest).bytes; models.delete(oldest);
		}
		models.set(modelKey, entry); modelBytes += bytes;
	}
	const result = render(entry.model, {
		measurer: { width: measure }, fontFamily: rules.font, fontFamilyMono: rules.font,
		fontSize: em, maxWidth: width, padding: Math.max(6, Math.round(em * 0.55)), responsive: false,
		idPrefix: `figure-${modelKey.slice(0, 16)}`, links: false, images: false, outputLimit: 1024 * 1024,
	});
	let raw = result.svg;
	raw = sharpenEdgeBends(raw);
	raw = raw.replace(/<svg\b([^>]*?)>/, (match, attrs) => /stroke-width=/.test(attrs) ? match : `<svg${attrs} stroke-width="${rules.stroke.base}">`);
	const value = terminalSvg(raw, palette, { textEmPx: em });
	const bytes = Buffer.byteLength(value.svg) * 2 + 512;
	if (bytes <= 4 * 1024 * 1024) {
		while (drawings.size && (drawings.size >= 64 || drawingBytes + bytes > 4 * 1024 * 1024)) {
			const oldest = drawings.keys().next().value;
			drawingBytes -= drawings.get(oldest).bytes; drawings.delete(oldest);
		}
		drawings.set(key, { value, bytes }); drawingBytes += bytes;
	}
	return value;
}
