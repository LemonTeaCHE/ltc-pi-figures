/**
 * 部分实现改编自 pi-open-tui 0.3.10（MIT）；上游与许可见 third-party/README.md。
 * Terminal text: display width, padding, wrapping, path shortening and sanitization.
 *
 * Tool output and extension status text are data, not terminal instructions, so the
 * sanitizers here preserve only printable text plus the line breaks and tabs that
 * the renderers understand.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";

export { truncateToWidth, visibleWidth };

export const cleanLabel = (value: unknown): string => typeof value === "string"
	? sanitizeStatus(value).replace(/[\u202a-\u202e\u2066-\u2069]/gu, "").slice(0, 80) : "";

export interface Piece {
	plain: string;
	styled: string;
}

export function padRight(text: string, width: number, ellipsis = " "): string {
	const clipped = truncateToWidth(text, width, ellipsis);
	return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

export function center(text: string, width: number): string {
	if (width <= 0) return "";
	const w = visibleWidth(text);
	if (w >= width) return truncateToWidth(text, width, "");
	return " ".repeat(Math.floor((width - w) / 2)) + text;
}

export function shortenHome(path: string): string {
	const home = process.env.HOME;
	if (home && home.length > 1 && (path === home || path.startsWith(`${home}/`))) return `~${path.slice(home.length)}`;
	return path;
}

export function formatCwd(cwd: string): string {
	const home = process.env.HOME || process.env.USERPROFILE;
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const rel = relative(resolvedHome, resolvedCwd);
	const insideHome = rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
	if (!insideHome) return cwd;
	return rel === "" ? "~" : `~${sep}${rel}`;
}

export function basenamePath(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function truncateBranch(branch: string, maxLen: number): string {
	if (branch.length <= maxLen) return branch;
	if (maxLen <= 3) return "...".slice(0, maxLen);
	return `${branch.slice(0, maxLen - 3)}...`;
}

export interface GapEdges {
	left?: boolean;
	right?: boolean;
}

export type GapRenderer = (width: number, edges?: GapEdges) => string;

export function alignRight(left: string, right: string, width: number, theme: Theme, gap?: GapRenderer): string {
	let rightText = right;
	const rightW = visibleWidth(rightText);
	if (rightW > width) rightText = truncateToWidth(rightText, width, theme.fg("dim", "..."));
	const rightWidth = visibleWidth(rightText);
	const leftWidth = visibleWidth(left);
	if (leftWidth === 0 && rightWidth === 0) return "";
	const pad = width - leftWidth - rightWidth;
	if (pad >= 1) return left + (gap?.(pad, { left: leftWidth > 0, right: rightWidth > 0 }) ?? " ".repeat(pad)) + rightText;
	const availableForLeft = Math.max(0, width - rightWidth - 1);
	const truncatedLeft =
		availableForLeft > 0 ? truncateToWidth(left, availableForLeft, theme.fg("dim", "...")) : "";
	if (!truncatedLeft) {
		const padRight = width - rightWidth;
		return padRight >= 1 ? (gap?.(padRight, { left: false, right: rightWidth > 0 }) ?? " ".repeat(padRight)) + rightText : rightText;
	}
	const padAfterTrunc = Math.max(1, width - visibleWidth(truncatedLeft) - rightWidth);
	return truncatedLeft + (gap?.(padAfterTrunc, { left: true, right: rightWidth > 0 }) ?? " ".repeat(padAfterTrunc)) + rightText;
}

export type PrioritizedSegment = {
	text: string;
	priority: number;
	compactText?: string;
	truncate?: (text: string, maxWidth: number, ellipsis: string) => string;
};

export function fitSegmentLayout(
	segments: readonly PrioritizedSegment[], maxWidth: number, ellipsis = "...", gapWidth = 1,
): { text: string; index: number }[] {
	maxWidth = Math.max(0, maxWidth);
	gapWidth = Math.max(0, gapWidth);
	const items = segments.map((segment, index) => ({
		index,
		text: segment.text,
		compactText: segment.compactText,
		priority: segment.priority,
		truncate: segment.truncate,
		w: visibleWidth(segment.text),
	}));
	let textWidth = 0, activeCount = 0;
	for (const item of items) {
		if (item.text === "") continue;
		textWidth += item.w;
		activeCount++;
	}
	const totalWidth = (): number => textWidth + Math.max(0, activeCount - 1) * gapWidth;
	const replace = (item: typeof items[number], text: string, width = visibleWidth(text)): void => {
		textWidth += width - item.w;
		activeCount += Number(text !== "") - Number(item.text !== "");
		item.text = text;
		item.w = width;
	};
	if (totalWidth() > maxWidth) {
		for (const item of items) {
			if (!item.compactText) continue;
			const width = visibleWidth(item.compactText);
			if (width >= item.w) continue;
			replace(item, item.compactText, width);
			if (totalWidth() <= maxWidth) break;
		}
	}
	const ellipsisWidth = visibleWidth(ellipsis);
	let lastTotal = Number.POSITIVE_INFINITY;
	while (totalWidth() > maxWidth) {
		let target: typeof items[number] | undefined;
		for (const item of items) {
			if (item.text !== "" && (!target || item.priority < target.priority)) target = item;
		}
		if (!target) break;
		const nowTotal = totalWidth();
		if (nowTotal >= lastTotal) { replace(target, "", 0); continue; }
		lastTotal = nowTotal;
		const available = maxWidth - (textWidth - target.w) - (activeCount - 1) * gapWidth;
		if (available <= ellipsisWidth) { replace(target, "", 0); continue; }
		if (available >= target.w) break;
		replace(target, target.truncate
			? target.truncate(target.text, available, ellipsis)
			: truncateToWidth(target.text, available, ellipsis));
	}
	return items.filter((item) => item.text !== "").map((item) => ({ text: item.text, index: item.index }));
}

export function sanitizeStatus(text: string): string {
	return stripAnsi(text)
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

export function stripAnsi(text: string): string {
	return stripTerminalSequences(text);
}

export function sanitizeDisplayText(value: string): string { return sanitizeTerminalText(value, "display"); }

const TERMINAL_STRING_START = new RegExp("\\u001B[\\]PX^_]|[\\u0090\\u0098\\u009D\\u009E\\u009F]", "g");
const TERMINAL_STRING_END = new RegExp("\\u0007|\\u001B\\\\|\\u009C", "g");
const TERMINAL_CSI_SEQUENCE = new RegExp("(?:\\u001B\\[|\\u009B)[\\u0030-\\u003F]*[\\u0020-\\u002F]*[\\u0040-\\u007E]", "g");
const TERMINAL_ESCAPE_SEQUENCE = new RegExp("\\u001B[\\u0020-\\u002F]*[\\u0030-\\u007E]", "g");
const TERMINAL_CONTROL_CHARS = new RegExp("[\\x00-\\x08\\x0b-\\x1f\\x7f-\\x9f]", "gu");
const XML_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXmlEntities(text: string): string {
	return text.replace(/&(amp|lt|gt|quot|apos);/g, (_match, entity: string) => XML_ENTITIES[entity]!);
}

export function sanitizeTerminalText(value: string, profile: "display" | "preview"): string {
	let normalized = normalizeLineEndings(value);
	let plain: string;
	if (profile === "preview") {
		normalized = normalized.replaceAll("\t", "    ");
		plain = stripTerminalStrings(normalized).replace(TERMINAL_CSI_SEQUENCE, "").replace(TERMINAL_ESCAPE_SEQUENCE, "");
	} else {
		const introductions = normalized.replace(/\u009b/gu, "\x1b[").replace(/\u009d/gu, "\x1b]")
			.replace(/\u009f/gu, "\x1b_").replace(/\u0090/gu, "\x1bP").replace(/\u009c/gu, "\x1b\\");
		plain = stripTerminalSequences(introductions);
	}
	return plain.replace(TERMINAL_CONTROL_CHARS, "");
}

function stripTerminalStrings(text: string): string {
	const parts: string[] = [];
	let offset = 0;
	TERMINAL_STRING_START.lastIndex = 0;
	while (true) {
		const start = TERMINAL_STRING_START.exec(text);
		if (start === null) break;
		TERMINAL_STRING_END.lastIndex = TERMINAL_STRING_START.lastIndex;
		if (TERMINAL_STRING_END.exec(text) === null) break;
		parts.push(text.slice(offset, start.index));
		offset = TERMINAL_STRING_END.lastIndex;
		TERMINAL_STRING_START.lastIndex = offset;
	}
	parts.push(text.slice(offset));
	return parts.join("");
}

export function sanitizeDisplayValue<T>(value: T): T {
	if (typeof value === "string") return sanitizeDisplayText(value) as T;
	if (Array.isArray(value)) return value.map((item) => sanitizeDisplayValue(item)) as T;
	if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([key, item]) => [sanitizeDisplayText(key), sanitizeDisplayValue(item)])) as T;
	return value;
}

export function normalizeLineEndings(value: string): string {
	return value.replace(/\r\n?|\n/g, "\n");
}
