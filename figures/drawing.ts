import { figureEmPx } from "../shared/figure-font.mjs";
import { figureRules } from "../shared/figure-rules.mjs";
import { figureText } from "../shared/figure-text.mjs";
import { sanitizeCssColor } from "../shared/css-color.ts";
import type { Tone } from "./schema.ts";

export interface FigureRenderOptions {
	width: number;
	cellWidth: number;
	cellHeight: number;
	palette: Readonly<Record<string, string>>;
}
export interface Block { svg: string; width: number; height: number }
export interface Drawing {
	em: number;
	char: number;
	row: number;
	gap: number;
	pad: number;
	columnGap: number;
	stroke: number;
	hairline: number;
	heavy: number;
	marker: number;
	tick: number;
	bleed: number;
	dot: number;
	pointRadius: number;
	pointMargin: number;
	statusLead: number;
	font: string;
	measure(value: string): number;
	minimum(value: string): number;
	wrap(value: string, width: number): string[];
	runs(value: string): { font: string; text: string; width: number }[];
	color(role: string): string;
	id(): string;
}

export const xml = (text: string): string => text.replace(/[&<>"']/g, value => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[value]!);
export const num = (value: number): string => {
	if (!Number.isFinite(value)) throw new Error("Figure geometry must be finite.");
	return String(Math.round(value * 1000) / 1000);
};
export function drawing(options: FigureRenderOptions): Drawing {
	if (![options.width, options.cellWidth, options.cellHeight].every(value => Number.isFinite(value) && value > 0)) throw new Error("Figure dimensions must be positive and finite.");
	const em = figureEmPx(options.cellHeight);
	const rules = figureRules(em);
	const metrics = figureText(em);
	const char = metrics.measure("0");
	const fg = sanitizeCssColor(options.palette.fg ?? "");
	if (!fg) throw new Error("Figure palette requires a concrete foreground color.");
	let next = 0;
	return {
		em, char, row: rules.row, gap: rules.gap, pad: rules.pad, columnGap: rules.columnGap,
		stroke: rules.stroke.base, hairline: rules.stroke.hairline, heavy: rules.stroke.heavy,
		marker: rules.marker, tick: rules.tick, bleed: rules.bleed, dot: rules.dot,
		pointRadius: rules.point.radius, pointMargin: rules.point.margin,
		statusLead: char * 1.5, font: rules.font,
		measure: metrics.measure, minimum: metrics.minimum, wrap: metrics.wrap, runs: metrics.runs,
		color: role => sanitizeCssColor(options.palette[role] ?? "") ?? fg,
		id: () => `figure-${++next}`,
	};
}
export function lines(text: string, width: number, d: Drawing): string[] {
	return d.wrap(text, width);
}
export function text(value: string, x: number, baseline: number, d: Drawing, role = "fg", anchor: "start" | "middle" | "end" = "start"): string {
	const width = d.measure(value);
	let cursor = x - (anchor === "middle" ? width / 2 : anchor === "end" ? width : 0);
	return d.runs(value).map(run => {
		const svg = `<text x="${num(cursor)}" y="${num(baseline)}" fill="${xml(d.color(role))}" font-family="${xml(run.font)}" xml:space="preserve">${xml(run.text)}</text>`;
		cursor += run.width;
		return svg;
	}).join("");
}
export function paragraph(value: string, width: number, d: Drawing, role = "fg", align: "start" | "middle" | "end" = "start"): Block {
	const wrapped = lines(value, width, d);
	const measured = Math.max(0, ...wrapped.map(line => contentWidth(line, d)));
	const usedWidth = align === "start" ? measured : Math.max(width, measured);
	return { width: usedWidth, height: wrapped.length * d.row, svg: wrapped.map((line, index) => text(line, align === "middle" ? usedWidth / 2 : align === "end" ? usedWidth : 0, index * d.row + d.em, d, role, align)).join("") };
}
export function translate(block: Block, x: number, y: number): string {
	return `<g transform="translate(${num(x)} ${num(y)})">${block.svg}</g>`;
}
export function rule(x1: number, y1: number, x2: number, y2: number, d: Drawing, role = "rule"): string {
	return `<line x1="${num(x1)}" y1="${num(y1)}" x2="${num(x2)}" y2="${num(y2)}" stroke="${xml(d.color(role))}" stroke-width="${num(role === "grid" ? d.hairline : d.stroke)}"/>`;
}
export function box(x: number, y: number, width: number, height: number, d: Drawing, role = "border"): string {
	return `<rect x="${num(x)}" y="${num(y)}" width="${num(Math.max(0, width))}" height="${num(Math.max(0, height))}" fill="none" stroke="${xml(d.color(role))}" stroke-width="${num(d.stroke)}"/>`;
}
export function toneColor(tone: Tone): string { return tone === "neutral" ? "muted" : tone === "info" ? "accent" : tone; }
export function status(label: string, tone: Tone, width: number, d: Drawing): Block {
	const lead = d.statusLead;
	const body = paragraph(label, Math.max(1, width - lead), d, toneColor(tone));
	return {
		width: body.width + lead, height: body.height,
		svg: `<rect x="0" y="${num(d.em * 0.5)}" width="${num(d.dot)}" height="${num(d.dot)}" fill="${xml(d.color(toneColor(tone)))}"/>` + translate(body, lead, 0),
	};
}
export function contentWidth(value: string, d: Drawing): number {
	return Math.max(0, ...value.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n").map(line => d.measure(line)));
}
export type CellValue = string | number | boolean | null;
export function own(row: Record<string, unknown>, key: string): CellValue {
	const value = Object.hasOwn(row, key) ? row[key] : null;
	return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null;
}
