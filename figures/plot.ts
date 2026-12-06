import type { PlotComponent, PlotLayer, PlotRow, PlotScale } from "./schema.ts";
import { contentWidth, lines, num, own, paragraph, rule, translate, xml, type Block, type Drawing } from "./drawing.ts";
import { allocateTracks, packRows, type Measure } from "./layout.ts";

type Scalar = number | string;
interface Scale {
	map(value: unknown): number | undefined;
	ticks: Scalar[];
	band: number;
	minimum: number;
	maximum: number;
	kind: PlotScale["type"];
}
const token = (value: unknown): string => JSON.stringify([typeof value, value]);
function numeric(value: unknown, kind: PlotScale["type"]): number | undefined {
	if (value === null || value === undefined) return undefined;
	if (kind === "time") {
		const n = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
		return Number.isFinite(n) ? n : undefined;
	}
	return typeof value === "number" && Number.isFinite(value) && (kind !== "log" || value > 0) ? value : undefined;
}
function niceStep(range: number, targetCount: number, integerOnly = false): number {
	if (range <= 0 || !Number.isFinite(range)) return 1;
	const roughStep = Math.max(Number.MIN_VALUE, range / Math.max(1, targetCount));
	const power = Math.floor(Math.log10(roughStep));
	const magnitude = Math.pow(10, power);
	const fraction = roughStep / magnitude;
	let step: number;
	if (fraction < 1.5) step = 1 * magnitude;
	else if (fraction < 3.5) step = 2 * magnitude;
	else if (fraction < 7.5) step = 5 * magnitude;
	else step = 10 * magnitude;
	if (integerOnly && step < 1) step = 1;
	return Number.isFinite(step) && step > 0 ? step : roughStep;
}

function fractionBetween(value: number, low: number, high: number): number {
	return Number.isFinite(high - low) ? (value - low) / (high - low)
		: (value / 2 - low / 2) / (high / 2 - low / 2);
}
function logDistance(value: number, base: number): number {
	const relative = (value - base) / base;
	return Number.isFinite(relative) && Math.abs(relative) < 0.5 ? Math.log1p(relative) : Math.log(value) - Math.log(base);
}

function makeScale(spec: PlotScale, values: unknown[], start: number, end: number, tickCount: number, zero: boolean, discretePoints = false): Scale {
	if (spec.type === "band") {
		const categories = spec.domain ?? [...new Map(values.filter((v): v is Scalar => typeof v === "string" || typeof v === "number").map(v => [token(v), v])).values()];
		const positions = new Map(categories.map((v, i) => [token(v), i]));
		const band = Math.abs(end - start) / Math.max(1, categories.length);
		return { kind: spec.type, band, ticks: categories, minimum: 0, maximum: categories.length,
			map(value) { const index = positions.get(token(value)); return index === undefined ? undefined : start + (index + 0.5) * (end - start) / Math.max(1, categories.length); } };
	}

	const finite = values.map(v => numeric(v, spec.type)).filter((n): n is number => n !== undefined);
	let rawLow = spec.domain ? numeric(spec.domain[0], spec.type)! : finite.reduce((a, b) => Math.min(a, b), zero && spec.type === "linear" ? 0 : Infinity);
	let rawHigh = spec.domain ? numeric(spec.domain[1], spec.type)! : finite.reduce((a, b) => Math.max(a, b), zero && spec.type === "linear" ? 0 : -Infinity);
	if (!Number.isFinite(rawLow) || !Number.isFinite(rawHigh)) { rawLow = spec.type === "log" ? 1 : 0; rawHigh = spec.type === "log" ? 10 : spec.type === "time" ? 86_400_000 : 1; }
	if (rawLow === rawHigh) {
		if (spec.type === "log") { rawLow = Math.max(Number.MIN_VALUE, rawLow / 2); rawHigh = Math.min(Number.MAX_VALUE, rawHigh * 2); }
		else {
			const pad = Math.max(spec.type === "time" ? 1000 : 1, Math.abs(rawLow) * 0.05);
			rawLow = Math.max(-Number.MAX_VALUE, rawLow - pad); rawHigh = Math.min(Number.MAX_VALUE, rawHigh + pad);
		}
	}

	if (spec.type === "log") {
		const lo = Math.log(rawLow), distance = logDistance(rawHigh, rawLow);
		const count = Math.max(2, tickCount);
		const ticks = [...new Set(Array.from({ length: count }, (_, i) => i === 0 ? rawLow : i === count - 1 ? rawHigh
			: distance < 0.5 ? rawLow * Math.exp(distance * i / (count - 1)) : Math.exp(lo + distance * i / (count - 1))))];
		return { kind: spec.type, band: 0, ticks, minimum: rawLow, maximum: rawHigh,
			map(value) { const n = numeric(value, spec.type); return n === undefined ? undefined : start + logDistance(n, rawLow) / distance * (end - start); } };
	}

	const allIntegers = spec.type === "linear" && finite.length > 0 && finite.every(v => Number.isInteger(v));
	const uniqueSorted = spec.type === "linear" && allIntegers ? [...new Set(finite)].sort((a, b) => a - b) : [];

	if (discretePoints && !spec.domain && spec.type === "linear" && allIntegers && uniqueSorted.length >= 2 && uniqueSorted.length <= 12) {
		const min = uniqueSorted[0]!, max = uniqueSorted[uniqueSorted.length - 1]!;
		return {
			kind: spec.type, band: 0, ticks: uniqueSorted, minimum: min, maximum: max,
			map(value) {
				const n = numeric(value, spec.type);
				return n === undefined ? undefined : start + fractionBetween(n, min, max) * (end - start);
			}
		};
	}

	const range = rawHigh - rawLow;
	const count = Math.max(2, tickCount);
	const step = niceStep(Number.isFinite(range) ? range : rawHigh / 2 - rawLow / 2,
		Number.isFinite(range) ? count : count / 2, allIntegers);
	const precision = Math.min(100, Math.max(0, -Math.floor(Math.log10(step))));
	let low = spec.domain ? rawLow : Math.floor(rawLow / step) * step;
	if (!spec.domain && zero && rawLow >= 0) low = 0;
	let high = spec.domain ? rawHigh : Math.ceil(rawHigh / step) * step;
	if (!Number.isFinite(low)) low = rawLow;
	if (!Number.isFinite(high)) high = rawHigh;
	if (!(high > low)) { low = rawLow; high = rawHigh; }

	const ticks: number[] = [];
	const maximum = Math.min(256, count * 2 + 3);
	for (let index = 0; index < maximum; index++) {
		const offset = index * step;
		const value = Number.isFinite(offset) ? low + offset : (low / 2 + index * (step / 2)) * 2;
		if (!Number.isFinite(value) || value > high + step * 0.001) break;
		const rounded = step < 1e-100 ? value : Number(value.toFixed(precision));
		if (rounded >= low && rounded <= high && (ticks.length === 0 || rounded > ticks.at(-1)!)) ticks.push(rounded);
	}
	if (ticks.length < 2) ticks.splice(0, ticks.length, low, high);

	return {
		kind: spec.type, band: 0, ticks, minimum: low, maximum: high,
		map(value) {
			const n = numeric(value, spec.type);
			const fraction = n === undefined ? undefined : fractionBetween(n, low, high);
			return fraction === undefined ? undefined : start + fraction * (end - start);
		}
	};
}
function label(value: Scalar, scale: PlotScale): string {
	if (scale.type === "time") {
		const time = numeric(value, "time"), date = new Date(time ?? NaN);
		return Number.isFinite(date.getTime()) ? date.toISOString().replace("T00:00:00.000Z", "").replace("T", " ").replace(/:00\.000Z$/, "").replace(/Z$/, "") : String(value);
	}
	if (typeof value === "number") {
		if (Number.isInteger(value)) return String(value);
		if (value !== 0 && Math.abs(value) < 1e-4) return String(Number(value.toPrecision(6)));
		return String(Number(value.toFixed(4)));
	}
	return String(value);
}
function axisTitle(scale: PlotScale): string { return [scale.label ?? scale.field, scale.unit].filter(v => v !== undefined && v !== "").join(" · "); }
function fields(node: PlotComponent, side: "x" | "y"): string[] {
	return [...new Set([node.scales[side].field, ...node.layers.flatMap(layer => [layer[side], layer[`${side}2` as "x2" | "y2"]].filter((v): v is string => v !== undefined))])];
}
function sample<T>(values: T[], count: number): T[] {
	if (values.length <= count) return values;
	return Array.from({ length: count }, (_, i) => values[Math.round(i * (values.length - 1) / (count - 1))]!);
}

interface LabelRect { x: number; y: number; width: number; height: number }

function labelSpace(row: number, gap: number, viewport: LabelRect) {
	const bins = new Map<number, LabelRect[]>();
	const rows = (rect: LabelRect) => [Math.floor(rect.y / row), Math.floor((rect.y + rect.height) / row)];
	return {
		reserve(rect: LabelRect) {
			if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
			const x = Math.max(viewport.x, rect.x), y = Math.max(viewport.y, rect.y);
			const width = Math.min(viewport.x + viewport.width, rect.x + rect.width) - x;
			const height = Math.min(viewport.y + viewport.height, rect.y + rect.height) - y;
			if (width <= 0 || height <= 0) return;
			rect = { x, y, width, height };
			const [first, last] = rows(rect);
			for (let at = first; at <= last; at++) { const entries = bins.get(at) ?? []; entries.push(rect); bins.set(at, entries); }
		},
		free(rect: LabelRect) {
			const [first, last] = rows({ ...rect, y: rect.y - gap, height: rect.height + gap * 2 });
			for (let at = first; at <= last; at++) for (const other of bins.get(at) ?? []) {
				if (rect.x < other.x + other.width + gap && rect.x + rect.width + gap > other.x
					&& rect.y < other.y + other.height + gap && rect.y + rect.height + gap > other.y) return false;
			}
			return true;
		},
	};
}

function plotMetrics(node: PlotComponent, d: Drawing) {
	const xFields = fields(node, "x"), yFields = fields(node, "y");
	const xValues = node.data.flatMap(row => xFields.map(field => own(row, field)));
	const yValues = node.data.flatMap(row => yFields.map(field => own(row, field)));
	const zeroY = node.layers.some(layer => (layer.mark === "area" || layer.mark === "rect" && node.scales.x.type === "band") && layer.y2 === undefined);
	const zeroX = node.layers.some(layer => layer.mark === "rect" && node.scales.y.type === "band" && layer.x2 === undefined);
	const x = makeScale(node.scales.x, xValues, 0, 1, 6, zeroX, !zeroX);
	const y = makeScale(node.scales.y, yValues, 1, 0, 5, zeroY);
	const xLabels = x.ticks.map(value => label(value, node.scales.x));
	const yLabels = y.ticks.map(value => label(value, node.scales.y));
	const yPreferred = Math.max(d.char, ...yLabels.map(value => contentWidth(value, d)));
	const yMinimum = Math.max(d.char, ...yLabels.map(value => d.minimum(value)));
	const yRows = yLabels.map(value => paragraph(value, yPreferred, d).height);
	const verticalSpan = yRows.reduce((sum, height) => sum + height + d.pad, 0);
	const tickSpan = xLabels.reduce((sum, value) => sum + contentWidth(value, d) + d.pad * 2, 0);
	const legendNames = node.layers.flatMap(layer => layer.series === undefined ? [] : node.data.map(row => String(own(row, layer.series!))));
	const legendSpan = Math.max(0, ...legendNames.map(value => contentWidth(value, d) + d.char * 3));
	const planePreferred = Math.max(tickSpan, verticalSpan * d.row / d.char, legendSpan);
	const planeMinimum = Math.max(d.row, ...xLabels.map(value => d.minimum(value)));
	const continuous = x.kind !== "band";
	const rightPreferred = continuous ? Math.max(d.pad, ...xLabels.map(value => contentWidth(value, d) / 2)) : d.pad;
	const rightMinimum = continuous ? Math.max(d.pad, ...xLabels.map(value => d.minimum(value) / 2)) : d.pad;
	return { xValues, yValues, zeroX, zeroY, xLabels, yLabels, x, y,
		yPreferred, yMinimum, planePreferred, planeMinimum, rightPreferred, rightMinimum };
}

export function measurePlot(node: PlotComponent, d: Drawing): Measure {
	const m = plotMetrics(node, d);
	const minimum = m.yMinimum + m.planeMinimum + m.rightMinimum + d.pad;
	return { minimum, preferred: Math.max(minimum, m.yPreferred + m.planePreferred + m.rightPreferred + d.pad) };
}

export function renderPlot(node: PlotComponent, width: number, d: Drawing): Block {
	const m = plotMetrics(node, d);
	const tracks = allocateTracks([
		{ minimum: m.yMinimum, preferred: m.yPreferred },
		{ minimum: m.planeMinimum, preferred: m.planePreferred, grow: 1 },
		{ minimum: m.rightMinimum, preferred: m.rightPreferred },
	], width - d.pad);
	const labelWidth = tracks[0]!, plotWidth = tracks[1]!;
	const left = labelWidth + d.pad;
	width = left + plotWidth + tracks[2]!;
	const yHeading = paragraph(axisTitle(node.scales.y), plotWidth, d, "muted");
	const tickHeights = m.yLabels.map(value => paragraph(value, labelWidth, d).height);
	const tickHalf = Math.max(d.row, ...tickHeights) / 2;
	const labelCap = plotWidth;
	const labelHeight = node.layers.filter(layer => layer.mark === "label").reduce((height, layer) => node.data.reduce((result, row) => {
		const value = own(row, layer.text!);
		return value === null ? result : Math.max(result, Math.min(d.row * 2, lines(String(value), labelCap, d).length * d.row));
	}, height), 0);
	const headroom = Math.max(tickHalf, labelHeight ? labelHeight + d.gap : 0);
	const top = yHeading.height + d.gap + headroom;
	const tickSpan = tickHeights.reduce((sum, height) => sum + height + d.pad, 0);
	const numericSpan = Math.max(d.row, tickSpan - (tickHeights[0] ?? d.row) / 2 - (tickHeights.at(-1) ?? d.row) / 2 - d.pad);
	const plotHeight = m.y.kind === "band" ? Math.max(d.row, tickSpan) : Math.max(numericSpan, plotWidth * d.char / d.row);
	const bottom = top + plotHeight;
	const x = makeScale(node.scales.x, m.xValues, left, left + plotWidth, 6, m.zeroX, !m.zeroX);
	const y = makeScale(node.scales.y, m.yValues, bottom, top, 5, m.zeroY, false);
	const output = [`<g data-figure-role="axis-title">${translate(yHeading, left, 0)}</g>`];
	const grid: string[] = [], yTicks: string[] = [];
	for (const value of y.ticks) {
		const at = y.map(value)!;
		if (Math.abs(at - bottom) > 0.001) grid.push(rule(left, at, left + plotWidth, at, d, "grid"));
		const body = paragraph(label(value, node.scales.y), labelWidth, d, "muted", "end");
		yTicks.push(translate(body, 0, at - body.height / 2));
	}
	output.push(`<g data-figure-role="grid">${grid.join("")}</g>`,
		`<g data-figure-role="axis">${rule(left, top, left, bottom, d, "axis")}${rule(left, bottom, left + plotWidth, bottom, d, "axis")}</g>`,
		`<g data-figure-role="y-ticks">${yTicks.join("")}</g>`);
	const maxXTickLabelWidth = Math.max(d.char, ...x.ticks.map(v => contentWidth(label(v, node.scales.x), d)));
	const neededSlotWidth = maxXTickLabelWidth + d.pad * 2;
	const maxAllowedTicks = Math.max(2, Math.floor(plotWidth / neededSlotWidth));
	const xTicks = x.ticks.length <= maxAllowedTicks ? x.ticks : sample(x.ticks, maxAllowedTicks);
	let tickHeight = 0;
	const tickTop = bottom + Math.max(tickHalf, d.tick) + d.gap;
	const xTickParts: string[] = [];
	for (const [index, value] of xTicks.entries()) {
		const at = x.map(value);
		if (at === undefined) continue;
		const textValue = label(value, node.scales.x);
		const before = index ? (at + x.map(xTicks[index - 1])!) / 2 + d.pad / 2 : 0;
		const after = index + 1 < xTicks.length ? (at + x.map(xTicks[index + 1])!) / 2 - d.pad / 2 : width;
		const slot = Math.max(d.char, 2 * Math.min(at - before, after - at));
		const textW = Math.min(contentWidth(textValue, d), slot);
		const body = paragraph(textValue, textW, d, "muted", "middle");
		tickHeight = Math.max(tickHeight, body.height);
		xTickParts.push(rule(at, bottom, at, bottom + d.tick, d, "axis"));
		xTickParts.push(translate(body, Math.max(0, Math.min(width - body.width, at - body.width / 2)), tickTop));
	}
	output.push(`<g data-figure-role="x-ticks">${xTickParts.join("")}</g>`);
	const clip = d.id();
	const marks: string[] = [];
	const labels: { value: string; context: string; px: number; py: number }[] = [];
	const annotations: { value: string; role: string }[] = [];
	const occupied = labelSpace(d.row, d.gap / 2, { x: left, y: top - headroom, width: plotWidth, height: plotHeight + headroom });
	const series = new Map<string, { index: number; name: string }>();
	const encodings = new Map<string, number>();
	const style = (layer: PlotLayer, row: PlotRow) => {
		const value = layer.series === undefined ? null : own(row, layer.series);
		const key = layer.series === undefined ? token([layer.x ?? node.scales.x.field, layer.y2 ?? layer.y ?? node.scales.y.field]) : token([layer.series, value]);
		if (!encodings.has(key)) encodings.set(key, encodings.size);
		const index = encodings.get(key)!;
		if (layer.series === undefined) return { index, name: "" };
		if (!series.has(key)) series.set(key, { index, name: value === null ? "—" : String(value) });
		return series.get(key)!;
	};
	const ink = (index: number) => xml(d.color(`c${index % 6 + 1}`));
	const dash = (index: number) => index < 6 ? "" : ` stroke-dasharray="${num(d.em * (1 + Math.floor(index / 6) % 3))} ${num(d.em * 0.3)}"`;
	for (const layer of node.layers) {
		const xf = layer.x ?? node.scales.x.field, yf = layer.y ?? node.scales.y.field;
		const groups = new Map<string, { row: PlotRow; px?: number; py?: number; index: number }[]>();
		for (const row of node.data) {
			const s = style(layer, row), key = layer.series === undefined ? "" : token(own(row, layer.series));
			const current = groups.get(key) ?? [];
			current.push({ row, px: x.map(own(row, xf)), py: y.map(own(row, yf)), index: s.index }); groups.set(key, current);
		}
		for (const group of groups.values()) {
			if (layer.mark === "line" || layer.mark === "area") {
				let segment: typeof group = [];
				const flush = () => {
					if (!segment.length) return;
					const color = ink(segment[0]!.index);
					const upper = segment.map((p, index) => `${index ? "L" : "M"}${num(p.px!)} ${num(p.py!)}`).join(" ");
					if (layer.mark === "line") marks.push(`<path d="${upper}" fill="none" stroke="${color}" stroke-width="${num(d.heavy)}"${dash(segment[0]!.index)}/>`);
					else {
						const baseline = (row: PlotRow) => layer.y2 === undefined ? y.map(y.kind === "log" ? y.minimum : 0) ?? bottom : y.map(own(row, layer.y2));
						const lower = [...segment].reverse().map(p => `L${num(p.px!)} ${num(baseline(p.row)!)}`).join(" ");
						marks.push(`<path d="${upper} ${lower} Z" fill="${color}" fill-opacity="0.2" stroke="${color}" stroke-width="${num(d.stroke)}"${dash(segment[0]!.index)}/>`);
					}
					segment = [];
				};
				for (const point of group) {
					if (point.px === undefined || point.py === undefined || (layer.mark === "area" && layer.y2 !== undefined && y.map(own(point.row, layer.y2)) === undefined)) flush();
					else segment.push(point);
				}
				flush(); continue;
			}
			for (const { row, px, py, index } of group) {
				if (px === undefined || py === undefined) continue;
				const color = ink(index);
				switch (layer.mark) {
					case "point":
						occupied.reserve({ x: px - d.pointMargin, y: py - d.pointMargin, width: d.pointMargin * 2, height: d.pointMargin * 2 });
						if (Math.floor(index / 6) % 2) marks.push(`<rect x="${num(px - d.dot / 2)}" y="${num(py - d.dot / 2)}" width="${num(d.dot)}" height="${num(d.dot)}" fill="${color}"/>`);
						else marks.push(`<circle cx="${num(px)}" cy="${num(py)}" r="${num(d.pointRadius)}" fill="${color}"/>`);
						break;
					case "label": {
						const value = own(row, layer.text!);
						if (value === null) continue;
						labels.push({ value: String(value), context: `${String(own(row, xf))} · ${String(own(row, yf))}`, px, py });
						break;
					}
					case "rule": {
						const spanning = layer.x2 === undefined && layer.y2 === undefined;
						const horizontal = spanning && layer.y !== undefined && layer.x === undefined;
						const startX = horizontal ? left : px;
						const startY = spanning && !horizontal ? bottom : py;
						const endX = horizontal ? left + plotWidth : layer.x2 === undefined ? px : x.map(own(row, layer.x2));
						const endY = spanning && !horizontal ? top : layer.y2 === undefined ? py : y.map(own(row, layer.y2));
						if (endX !== undefined && endY !== undefined) marks.push(`<line x1="${num(startX)}" y1="${num(startY)}" x2="${num(endX)}" y2="${num(endY)}" stroke="${color}" stroke-width="${num(d.stroke)}"${dash(index)}/>`);
						break;
					}
					case "rect": {
						const isXBand = Boolean(x.band);
						const isYBand = Boolean(y.band);
						const endX = layer.x2 === undefined ? px : x.map(own(row, layer.x2));
						const endY = layer.y2 === undefined ? py : y.map(own(row, layer.y2));
						if (endX === undefined || endY === undefined) continue;
						let rectX: number;
						let rectY: number;
						let w: number;
						let h: number;
						if (layer.x2 === undefined && layer.y2 === undefined) {
							if (isXBand) {
								const baseY = y.map(0) ?? bottom;
								w = x.band! * 0.7;
								h = Math.max(1, Math.abs(py - baseY));
								rectX = px - w / 2;
								rectY = Math.min(py, baseY);
							} else if (isYBand) {
								const baseX = x.map(0) ?? left;
								w = Math.max(1, Math.abs(px - baseX));
								h = y.band! * 0.7;
								rectX = Math.min(px, baseX);
								rectY = py - h / 2;
							} else {
								w = d.pointMargin * 2;
								h = d.pointMargin * 2;
								rectX = px - w / 2;
								rectY = py - h / 2;
							}
						} else {
							w = layer.x2 === undefined ? (isXBand ? x.band! * 0.7 : d.pointMargin * 2) : Math.abs(endX - px);
							h = layer.y2 === undefined ? (isYBand ? y.band! * 0.7 : d.pointMargin * 2) : Math.abs(endY - py);
							rectX = layer.x2 === undefined ? px - w / 2 : Math.min(px, endX);
							rectY = layer.y2 === undefined ? py - h / 2 : Math.min(py, endY);
						}
						occupied.reserve({ x: rectX, y: rectY, width: w, height: h });
						marks.push(`<rect x="${num(rectX)}" y="${num(rectY)}" width="${num(w)}" height="${num(h)}" fill="${color}"/>`);
						break;
					}
				}
			}
		}
	}
	const labelMarks: string[] = [];
	for (const entry of labels) {
		let body = paragraph(entry.value, Math.max(d.char, Math.min(labelCap, contentWidth(entry.value, d))), d);
		let reference = 0;
		const annotate = () => {
			annotations.push({ value: `${entry.context} · ${entry.value}`, role: "fg" });
			reference = annotations.length;
			body = paragraph(String(reference), Math.min(labelCap, contentWidth(String(reference), d)), d);
		};
		if (body.height > Math.min(d.row * 2, plotHeight / 2)) annotate();
		const place = (): LabelRect | undefined => {
			const centered = Math.max(left, Math.min(left + plotWidth - body.width, entry.px - body.width / 2));
			const candidates = [
				{ x: centered, y: entry.py - body.height - d.gap },
				{ x: centered, y: entry.py + d.gap },
				{ x: entry.px + d.gap, y: entry.py - body.height / 2 },
				{ x: entry.px - body.width - d.gap, y: entry.py - body.height / 2 },
			];
			return candidates.map(position => ({ ...position, width: body.width, height: body.height })).find(rect =>
				rect.x >= left - 0.001 && rect.x + rect.width <= left + plotWidth + 0.001
				&& rect.y >= top - headroom - 0.001 && rect.y + rect.height <= bottom + 0.001 && occupied.free(rect));
		};
		let position = place();
		if (!position && !reference) { annotate(); position = place(); }
		if (position) { occupied.reserve(position); labelMarks.push(translate(body, position.x, position.y)); }
	}
	const bleed = d.bleed;
	output.push(`<defs><clipPath id="${clip}"><rect x="${num(left - bleed)}" y="${num(top - bleed)}" width="${num(plotWidth + bleed * 2)}" height="${num(plotHeight + bleed * 2)}"/></clipPath></defs>`
		+ `<g data-figure-role="marks" clip-path="url(#${clip})">${marks.join("")}</g>`
		+ `<g data-figure-role="data-labels">${labelMarks.join("")}</g>`);
	let height = tickTop + tickHeight + d.gap;
	const xHeading = paragraph(axisTitle(node.scales.x), plotWidth, d, "muted", "middle");
	output.push(`<g data-figure-role="axis-title">${translate(xHeading, left, height)}</g>`); height += xHeading.height;
	const legend = [...series.values()].map(entry => ({ ...entry,
		body: paragraph(entry.name, Math.max(d.char, plotWidth - d.char * 3), d, `c${entry.index % 6 + 1}`) }));
	if (legend.length) height += d.pad;
	const legendParts: string[] = [];
	for (const indices of packRows(legend.map(entry => entry.body.width + d.char * 3), plotWidth, d.em)) {
		const used = indices.reduce((sum, index) => sum + legend[index]!.body.width + d.char * 3, Math.max(0, indices.length - 1) * d.em);
		let cursor = left + Math.max(0, (plotWidth - used) / 2), rowHeight = 0;
		for (const index of indices) {
			const entry = legend[index]!, baseline = height + d.em * 0.65;
			legendParts.push(`<line x1="${num(cursor)}" y1="${num(baseline)}" x2="${num(cursor + d.char * 2)}" y2="${num(baseline)}" stroke="${ink(entry.index)}" stroke-width="${num(d.heavy)}"${dash(entry.index)}/>`);
			legendParts.push(translate(entry.body, cursor + d.char * 3, height));
			cursor += entry.body.width + d.char * 3 + d.em; rowHeight = Math.max(rowHeight, entry.body.height);
		}
		height += rowHeight + d.pad;
	}
	output.push(`<g data-figure-role="legend">${legendParts.join("")}</g>`);
	for (const [index, annotation] of annotations.entries()) {
		const body = paragraph(`${index + 1} · ${annotation.value}`, width, d, annotation.role);
		output.push(translate(body, 0, height)); height += body.height;
	}
	return { svg: output.join(""), width, height };
}
