import { Markdown, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { isKind } from "./transcript.ts";
import { extractSixelMarker } from "../figures/sixel-protocol.ts";
import { Marked } from "marked";

const MARK = Symbol.for("ltc-figures.markdown");
const fenceParser = new Marked();
let fenceSequence = 0;

function shieldFences(source: string, languages: readonly string[]): { text: string; restore(text: string): string } {
	if (!languages.length) return { text: source, restore: text => text };
	let prefix: string;
	do { prefix = `ltc-figures-owned-${++fenceSequence}-`; } while (source.includes(prefix));
	const restored = new Map<string, string>();
	const text = fenceParser.lexer(source).map(token => {
		if (token.type !== "code" || !languages.includes((token.lang ?? "").trim().split(/\s+/, 1)[0]!.toLowerCase())) return token.raw;
		return token.raw.replace(/^([ \t]{0,3}(?:`{3,}|~{3,})[ \t]*)([^\s`~]+)/, (_match, opening: string, language: string) => {
			const marker = `${prefix}${restored.size}-`;
			restored.set(marker, language);
			return opening + marker;
		});
	}).join("");
	if (!restored.size) return { text: source, restore: text => text };
	const pattern = new RegExp(`${prefix}\\d+-`, "g");
	return { text, restore: value => value.replace(pattern, marker => restored.get(marker) ?? marker) };
}

export interface MarkdownToken {
	type?: string;
	raw?: string;
	text?: string;
	lang?: string;
	depth?: number;
	pending?: boolean;
}

export interface MarkdownView extends Component {
	text: string;
	paddingX: number;
	options?: { transform?: (text: string, width: number) => string };
	cachedTokens?: WeakRef<{ source: string; tokens: MarkdownToken[] }>;
	renderToken(token: MarkdownToken, width: number, ...args: unknown[]): string[];
	renderBlock?(block: { width: number; lines?: string[] }, token: MarkdownToken, ...args: unknown[]): void;
	[MARK]?: { dispose(): void };
}

export function markdownViews(children: readonly unknown[]): MarkdownView[] {
	return children.filter((child): child is MarkdownView => isKind(child, Markdown)
		&& typeof (child as MarkdownView).renderToken === "function" && typeof (child as MarkdownView).text === "string"
		&& Number.isFinite((child as MarkdownView).paddingX));
}

interface Observer {
	beforeRender(width: number): void;
	source(text: string): void;
	codeLanguages?(): readonly string[];
	renderCode?(token: MarkdownToken, width: number, ...args: unknown[]): string[] | undefined;
	handleClick?(lines: readonly string[], event: TuiMouseEvent): boolean;
	rootTokens?(tokens: MarkdownToken[]): void;
	invalidate(): void;
	dispose(): void;
}

export function observeMarkdown(native: MarkdownView, observer: Observer) {
	native[MARK]?.dispose();
	const ownRenderToken = Object.hasOwn(native, "renderToken");
	const attachedRenderToken = native.renderToken;
	const upstreamRenderToken = (): MarkdownView["renderToken"] => {
		if (ownRenderToken) return attachedRenderToken;
		const inherited = (Object.getPrototypeOf(native) as { renderToken?: MarkdownView["renderToken"] } | null)?.renderToken;
		return inherited ?? attachedRenderToken;
	};
	const invalidate = native.invalidate;
	const ownRender = Object.hasOwn(native, "render");
	const attachedRender = native.render;
	const upstreamRender = (): ((width: number) => string[]) => {
		if (ownRender) return attachedRender;
		const inherited = (Object.getPrototypeOf(native) as { render?: (width: number) => string[] } | null)?.render;
		return inherited ?? attachedRender;
	};
	const renderBlock = native.renderBlock;
	let customBlock = false;
	const handleMouse = native.handleMouse;
	const transform = native.options?.transform;
	let shield: { source: string; languages: string; value: ReturnType<typeof shieldFences> } | undefined;
	let depth = 0, rendered = false;
	let rootTokens: MarkdownToken[] = [];
	let parsedTokens: MarkdownToken[] | undefined;
	let occurrences = new WeakMap<MarkdownToken, number>();
	const syncTokens = () => {
		const tokens = native.cachedTokens?.deref()?.tokens;
		if (tokens && tokens !== parsedTokens) {
			parsedTokens = tokens;
			occurrences = new WeakMap();
			const counts = new Map<string, number>();
			for (const token of tokens) {
				const key = (token.raw ?? token.text ?? "").trim(), count = counts.get(key) ?? 0;
				occurrences.set(token, count); counts.set(key, count + 1);
			}
		}
		return tokens;
	};
	let renderedLines: string[] | undefined, renderedWidth = -1;
	let textOutput: string[] | undefined, imageOutput: string[] | undefined;
	const imageBlocks = new Map<string, string[]>();
	const rawSixelLines = new Map<string, string>();
	const restoreSixelLines = (lines: string[]): string[] => {
		if (!rawSixelLines.size) return lines;
		let changed = false;
		const restored = lines.map(line => {
			const marker = extractSixelMarker(line);
			const raw = marker ? rawSixelLines.get(marker) : undefined;
			if (raw !== undefined && raw !== line) {
				changed = true;
				return raw;
			}
			return line;
		});
		return changed ? restored : lines;
	};
	const reservedRows = (line: string): number => {
		const controls = /\x1b_G([^;]*);/.exec(line)?.[1];
		if (controls === undefined) return -1;
		return Number(/(?:^|,)r=(\d+)(?:,|$)/.exec(controls)?.[1] ?? 1) - 1;
	};
	const deferImageRows = (lines: string[]): string[] => {
		const result: string[] = [];
		for (let index = 0; index < lines.length; index++) {
			const line = lines[index]!;
			result.push(line);
			const reserved = line.includes("\x1b_G") ? reservedRows(line) : -1;
			if (reserved === 0) continue;
			const block = [line];
			if (reserved > 0) {
				for (let taken = 0; taken < reserved && lines[index + 1] === ""; taken++) block.push(lines[++index]!);
			} else {
				while (lines[index + 1] === "") block.push(lines[++index]!);
			}
			if (block.length > 1) imageBlocks.set(line, block);
		}
		return result;
	};
	const wrappedTransform = (text: string, width: number): string => {
		const languages = observer.codeLanguages?.() ?? [];
		const signature = JSON.stringify(languages);
		if (!shield || shield.source !== text || shield.languages !== signature) {
			shield = { source: text, languages: signature, value: shieldFences(text, languages) };
		}
		const value = shield.value.restore(transform!.call(native.options, shield.value.text, width) ?? shield.value.text);
		observer.source(value); return value;
	};
	const wrappedToken = (token: MarkdownToken, width: number, ...args: unknown[]): string[] => {
		const root = depth === 0; depth++;
		if (root) {
			syncTokens();
			rootTokens.push(token);
		}
		if (root && token.type === "code" && typeof observer.renderCode === "function") {
			const custom = observer.renderCode(token, width, ...args);
			if (custom !== undefined) {
				for (const line of custom) {
					const marker = extractSixelMarker(line);
					if (marker) rawSixelLines.set(marker, line);
				}
				customBlock = true;
				depth--;
				rendered = true;
				return deferImageRows(custom);
			}
		}
		let lines: string[];
		try { lines = upstreamRenderToken().call(native, token, width, ...args); } finally { depth--; }
		if (root) rendered = true;
		return lines;
	};
	const wrappedBlock: NonNullable<MarkdownView["renderBlock"]> = (block, token, ...args) => {
		customBlock = false;
		rawSixelLines.clear();
		try {
			renderBlock!.call(native, block, token, ...args);
			if (customBlock) {
				if (rawSixelLines.size && Array.isArray(block.lines)) {
					block.lines = restoreSixelLines(block.lines);
				}
				block.width = -1;
			}
		} finally {
			rawSixelLines.clear();
		}
	};
	const wrappedInvalidate = () => {
		invalidate.call(native);
		renderedLines = undefined; renderedWidth = -1;
		textOutput = imageOutput = undefined;
		observer.invalidate();
	};
	const wrappedMouse = (event: TuiMouseEvent) => {
		const previous = handleMouse?.call(native, event);
		if (previous && (previous.handled || previous.capture || previous.focus)) return previous;
		if (renderedLines === undefined || renderedWidth !== event.width) return previous;
		return observer.handleClick?.(renderedLines, event) ? { handled: true } : previous;
	};
	const wrappedRender = (width: number): string[] => {
		observer.beforeRender(width);
		if (!transform) observer.source(native.text);
		rendered = false; rootTokens = [];
		rawSixelLines.clear();
		let textLines: string[];
		try {
			textLines = upstreamRender().call(native, width);
			if (rawSixelLines.size) textLines = restoreSixelLines(textLines);
		} finally {
			rawSixelLines.clear();
		}
		if (textOutput !== textLines || rendered) {
			const present = new Set(textLines.filter(line => imageBlocks.has(line)));
			for (const line of imageBlocks.keys()) if (!present.has(line)) imageBlocks.delete(line);
			observer.rootTokens?.(native.text.trim() ? syncTokens() ?? rootTokens : []);
		}
		if (imageBlocks.size && (textOutput !== textLines || rendered || !imageOutput)) {
			imageOutput = textLines.flatMap(line => imageBlocks.get(line) ?? [line]);
		}
		textOutput = textLines;
		const lines = imageBlocks.size ? imageOutput! : textLines;
		renderedLines = lines; renderedWidth = width;
		return lines;
	};
	let disposed = false;
	const bridge = {
		tokenOccurrence: (token: MarkdownToken): number => occurrences.get(token) ?? 0,
		renderNativeToken: (token: MarkdownToken, width: number, ...args: unknown[]): string[] => upstreamRenderToken().call(native, token, width, ...args),
		invalidateNative: () => invalidate.call(native),
		dispose() {
			if (disposed) return;
			disposed = true;
			if (native.render === wrappedRender) {
				if (ownRender) native.render = attachedRender;
				else delete (native as { render?: (width: number) => string[] }).render;
			}
			if (native.renderToken === wrappedToken) {
				if (ownRenderToken) native.renderToken = attachedRenderToken;
				else delete (native as { renderToken?: MarkdownView["renderToken"] }).renderToken;
			}
			if (native.renderBlock === wrappedBlock) native.renderBlock = renderBlock;
			if (native.invalidate === wrappedInvalidate) native.invalidate = invalidate;
			if (native.options?.transform === wrappedTransform) native.options.transform = transform;
			if (native.handleMouse === wrappedMouse) {
				if (handleMouse) native.handleMouse = handleMouse;
				else delete native.handleMouse;
			}
			renderedLines = undefined; renderedWidth = -1;
			imageBlocks.clear();
			rawSixelLines.clear();
			parsedTokens = undefined;
			occurrences = new WeakMap();
			shield = undefined;
			textOutput = imageOutput = undefined;
			if (native[MARK] === bridge) delete native[MARK];
			observer.dispose();
		},
	};
	native.render = wrappedRender; native.renderToken = wrappedToken; native.invalidate = wrappedInvalidate;
	if (renderBlock) native.renderBlock = wrappedBlock;
	native.handleMouse = wrappedMouse;
	if (transform && native.options) native.options.transform = wrappedTransform;
	native[MARK] = bridge;
	return bridge;
}
