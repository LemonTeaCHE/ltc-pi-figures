import { createHash } from "node:crypto";
import { tr } from "../shared/labels.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { getCellDimensions, truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import type { Config } from "../config.ts";
import type { SessionEpoch } from "../util/epoch.ts";
import { assistantViews, registerAssistantTransform, type AssistantView as FigureAssistant } from "../host/assistant.ts";
import { installFigureRenderHook } from "../host/transcript.ts";
import { markdownViews, observeMarkdown, type MarkdownToken, type MarkdownView as MarkdownLike } from "../host/markdown.ts";
import { captureViewport } from "../host/viewport.ts";
import { clearMermaidCache, prepareMermaidText, renderMermaidWithWidth } from "./mermaid.ts";
import { figureEmPx, figureViewport } from "../shared/figure-sizing.mjs";
import { figureFrame } from "../shared/figure-rules.mjs";
import { UNTITLED_FIGURE } from "../shared/figure-presentation.mjs";
import { FigureRasterizer, type FigureLayout, type PreparedSvg } from "./figure-raster.ts";
import { figurePalette, type FigurePalette } from "./figure-theme.ts";
import { sanitizeSvg } from "./svg-sanitizer.ts";
import { figureSize } from "./figure-image.ts";
import { FigureResources, type FigureImageSlot, type FigureRecord } from "./figure-resources.ts";
import { clickImageCell, figureClickAvailable, figureGeneration } from "./figure-bridge.ts";
import { activeImageProtocol, installSixelWriteInterceptor, querySixelCellSize, type ImageProtocol } from "./sixel-protocol.ts";
import { sanitizeStatus } from "../shared/text.ts";

const OWNER = Symbol.for("ltc-figures.controller");
const MAX_MESSAGES = 128;
const MAX_SOURCE_BYTES = 256 * 1024;
const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
const fenceLanguage = (token: MarkdownToken): string => (token.lang ?? "").trim().toLowerCase().split(/[ \t]/, 1)[0]!;

interface NativeRecord extends FigureRecord {
	id: number;
	native: MarkdownLike;
	source?: string;
	rootTokens: MarkdownToken[];
	width: number;
	geometry: string;
	preparedGeometry?: string;
	errors: Map<string, string>;
	theme?: Theme;
	generation: number;
	dispose(preserveImages?: boolean): void;
}

interface MessageState {
	owner: FigureAssistant;
	order: number;
	records: NativeRecord[];
	revision: number;
	readyRevision: number;
	wasStreaming?: boolean;
	abort?: AbortController;
}

export interface FigureController {
	normalize(component: FigureAssistant, enabled: boolean): void;
	apply(enabled: boolean): void;
	reset(): void;
	shutdown(): void;
}

interface Options {
	config(): Config;
	theme(): Theme | undefined;
	tui(): TUI | undefined;
	epochs: SessionEpoch;
	epoch(): number;
	requestRender(): void;
	onLoadError?(error: unknown): void;
}

export function createFigureController(options: Options): FigureController {
	const holder = globalThis as typeof globalThis & { [OWNER]?: FigureController };
	holder[OWNER]?.shutdown();
	let active = false;
	let generation = 0;
	let signature = "";
	let timer: ReturnType<typeof setTimeout> | undefined;
	let processing = false;
	let parser: Promise<typeof import("marked").Marked | undefined> | undefined;
	let lastStreamDrain = 0;
	let recordSequence = 0;
	let messageOrder = 0;
	let orders = new WeakMap<FigureAssistant, number>();
	const states = new Map<FigureAssistant, MessageState>();
	const queued = new Set<MessageState>();
	const diagrams = new FigureRasterizer();
	const images = new FigureResources({
		messages: () => states.values(),
		write: data => options.tui()?.terminal.write(data),
		requestRender: () => { if (active) options.requestRender(); },
	});

	const loadParser = (): Promise<typeof import("marked").Marked | undefined> => {
		const run = generation;
		parser ??= import("marked").then(module => module.Marked).catch(error => {
			if (active && generation === run) options.onLoadError?.(error);
			return undefined;
		});
		return parser;
	};

	const syncVisibility = (tui: TUI): void => {
		const current = options.tui();
		if (current?.terminal === tui.terminal && current.mode === tui.mode) {
			if (activeImageProtocol() === "sixel") installSixelWriteInterceptor(tui.terminal);
			images.setHidden(tui.hasOverlay());
		}
	};

	const release = (owner: FigureAssistant): void => {
		const state = states.get(owner);
		if (!state) return;
		captureViewport();
		state.revision++;
		state.abort?.abort();
		queued.delete(state);
		for (const record of state.records) record.dispose();
		states.delete(owner);
	};

	const defer = (delay = 0): void => {
		if (!timer && !processing && active) timer = setTimeout(() => {
			timer = undefined;
			lastStreamDrain = performance.now();
			void drain();
		}, delay);
	};

	const changed = (state: MessageState): void => {
		state.abort?.abort();
		state.revision++;
		queued.add(state);
		const elapsed = performance.now() - lastStreamDrain;
		defer(state.owner.isStreaming === true ? Math.max(0, 150 - elapsed) : 0);
	};

	let geometryCache: {
		widthPx: number | undefined;
		cellWidthPx: number;
		cellHeightPx: number;
		paddingX: number;
		images: ImageProtocol;
		palette: FigurePalette | null;
		geometry: string;
	} | undefined;

	const attach = (state: MessageState, native: MarkdownLike, previous?: NativeRecord): NativeRecord => {
		let preserveImages = false;
		const samePadding = previous?.native.paddingX === native.paddingX;
		const renderPreview = (slot: FigureImageSlot, width: number): string[] => {
			const lines = slot.image.render(width);
			if (!lines.length || slot.image.size.mode !== "overview") return lines;
			const lang = options.config().language;
			const overview = tr(lang, "概览", "Overview");
			const scale = `${overview} ${Math.max(1, Math.round(slot.image.size.previewScale * 100))}%`;
			const fullSize = tr(lang, "/ltc-tui figures 查看原尺寸", "/ltc-tui figures: full size");
			const notice = figureClickAvailable() ? `└ ${scale} · ${fullSize}` : `└ ${scale}`;
			const line = truncateToWidth(" ".repeat(native.paddingX) + notice, width);
			return [...lines, options.theme()?.fg("dim", line) ?? line];
		};
		const record: NativeRecord = {
			id: previous?.id ?? ++recordSequence, generation: figureGeneration(),
			native, width: previous?.width ?? 0, geometry: samePadding ? previous!.geometry : "",
			preparedGeometry: samePadding ? previous?.preparedGeometry : undefined, theme: previous?.theme,
			rootTokens: [], images: previous?.images ?? new Map(), errors: new Map(),
			invalidate: () => bridge.invalidateNative(),
			dispose: (preserve = false) => { preserveImages = preserve; bridge.dispose(); },
		};
		const bridge = observeMarkdown(native, {
			codeLanguages: () => [
				...(options.config().mermaid.enabled ? ["mermaid"] : []),
				...(options.config().svg.enabled ? ["svg", "image/svg+xml"] : []),
			],
			dispose() { state.revision++; if (!preserveImages) images.clear(record); },
			invalidate() { changed(state); },
			source(text) { if (text !== record.source) { record.source = text; changed(state); } },
			renderCode(token, width, ...args) {
				const cfg = options.config();
				const candidate = active ? getFigureCandidate(token) : undefined;
				if (!candidate) return undefined;
				const count = bridge.tokenOccurrence(token);
				const id = `${candidate.kind}:${candidate.tokenKey}#${count}`;
				const ready = options.theme() && record.theme === options.theme() && record.width >= 1
					&& record.preparedGeometry === record.geometry
					&& (state.owner.isStreaming === true || state.readyRevision === state.revision);
				if (ready) {
					const slot = record.images.get(id);
					if (slot?.source === candidate.source) {
						const lines = renderPreview(slot, width);
						if (lines.length) return lines;
					}
				}
				if (candidate.kind === "mermaid") {
					if ((activeImageProtocol() && !ready) || state.owner.isStreaming === true) return undefined;
					const res = renderMermaidWithWidth(candidate.source, width, options.theme());
					return res.success && res.width <= width ? res.lines : undefined;
				}
				const error = ready ? record.errors.get(id) : undefined;
				if (error && state.owner.isStreaming !== true) {
					const prefix = tr(cfg.language, "图形错误：", "Figure error: ");
					return [...bridge.renderNativeToken(token, width, ...args), options.theme()!.fg("warning", truncateToWidth(prefix + sanitizeStatus(error), width))];
				}
				return undefined;
			},
			handleClick(lines, event) {
				return clickImageCell(lines, event, imageId => {
					if (imageId === undefined) return undefined;
					for (const slot of record.images.values()) {
						if (slot.image.imageId === imageId) return { assetId: slot.assetId, generation: record.generation, asset: () => slot.asset };
					}
					return undefined;
				});
			},
			beforeRender(width) {
				const cells = getCellDimensions();
				const theme = options.theme();
				record.width = Math.max(1, width - native.paddingX * 2);
				const viewport = figureViewport({ columns: record.width, cells });
				const images = activeImageProtocol();
				const palette = theme ? figurePalette(theme) : null;
				if (
					!geometryCache || geometryCache.widthPx !== viewport?.widthPx ||
					geometryCache.cellWidthPx !== cells.widthPx ||
					geometryCache.cellHeightPx !== cells.heightPx ||
					geometryCache.paddingX !== native.paddingX ||
					geometryCache.images !== images ||
					geometryCache.palette !== palette
				) {
					geometryCache = {
						widthPx: viewport?.widthPx,
						cellWidthPx: cells.widthPx,
						cellHeightPx: cells.heightPx,
						paddingX: native.paddingX,
						images,
						palette,
						geometry: JSON.stringify([viewport?.widthPx, cells.widthPx, cells.heightPx, native.paddingX, images, palette]),
					};
				}
				const geometry = geometryCache.geometry;
				if (record.geometry !== geometry || record.theme !== theme) {
					record.geometry = geometry; record.theme = theme;
					changed(state); record.invalidate();
				}
			},
		});
		return record;
	};

	interface FigureCandidate {
		kind: "mermaid" | "svg";
		tokenKey: string;
		source: string;
		raw: string;
	}

	const looksLikeSvg = (source: string): boolean =>
		/^(?:\uFEFF)?\s*(?:<!--[\s\S]*?-->\s*)*(?:<\?xml\b[\s\S]*?\?>\s*)*(?:<!DOCTYPE\b[^>]*>\s*)*(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>|\/)/i.test(source);

	const getFigureCandidate = (token: MarkdownToken): FigureCandidate | undefined => {
		if (token.type !== "code") return undefined;
		const lang = fenceLanguage(token), cfg = options.config();
		const source = token.text ?? "";
		let kind: FigureCandidate["kind"] | undefined;
		if (lang === "mermaid" && cfg.mermaid.enabled) kind = "mermaid";
		else if (cfg.svg.enabled && (lang === "svg" || lang === "image/svg+xml" || ((lang === "xml" || lang === "html" || lang === "") && looksLikeSvg(source)))) kind = "svg";
		if (!kind) return undefined;
		const raw = token.raw ?? source;
		return {
			kind,
			tokenKey: hash(raw.trim() || source.trim()),
			source,
			raw,
		};
	};

	const sourceReady = (record: NativeRecord): record is NativeRecord & { source: string } =>
		!!record.source && record.width >= 1 && Buffer.byteLength(record.source) <= MAX_SOURCE_BYTES;

	const candidatesOf = (tokens: MarkdownToken[]): FigureCandidate[] => tokens.flatMap<FigureCandidate>(token => {
		const figure = getFigureCandidate(token);
		return figure ? [figure] : [];
	});

	const prepareFigures = async (state: MessageState, palette: FigurePalette, valid: () => boolean, signal: AbortSignal): Promise<void> => {
		for (const record of state.records) {
			if (!valid()) return;
			record.errors.clear();
			const retained = { figure: new Set<string>() };
			if (sourceReady(record)) {
				const environment = JSON.stringify([record.geometry, palette, record.native.paddingX]);
				const streaming = state.owner.isStreaming === true;
				let candidates = candidatesOf(record.rootTokens);
				if (!candidates.length && /mermaid|<svg/im.test(record.source)) {
					const Marked = await loadParser();
					if (!valid()) return;
					if (Marked) candidates = candidatesOf(new Marked().lexer(record.source));
				}
				const occurrences = new Map<string, number>();
				for (const candidate of candidates) {
					if (!valid()) return;
					const occurrence = `${candidate.kind}:${candidate.tokenKey}`;
					const count = occurrences.get(occurrence) ?? 0;
					occurrences.set(occurrence, count + 1);
					const id = `${occurrence}#${count}`;
					const preparation = hash(JSON.stringify([environment, candidate.kind, candidate.source]));
					if (images.reuse(record, id, preparation)) { retained.figure.add(id); continue; }
					const fallback = async () => {
						if (candidate.kind === "mermaid" && !streaming && valid()) await prepareMermaidText(candidate.source, record.width, options.theme(), signal);
					};
					try {
						if (streaming) continue;
						if (!activeImageProtocol()) { await fallback(); continue; }
						if (activeImageProtocol() === "sixel") installSixelWriteInterceptor(options.tui()?.terminal);
						const cells = getCellDimensions(), viewport = figureViewport({ columns: record.width, cells });
						if (!viewport) continue;
						const em = figureEmPx(cells.heightPx);
						let presented: PreparedSvg | null;
						let title: string = candidate.kind === "mermaid" ? "Mermaid" : "SVG";
						let description = title;
						let layout: FigureLayout;
						let failure: string;
						if (candidate.kind === "svg") {
							layout = { kind: "svg", input: { source: candidate.source, em, palette } };
							failure = "SVG could not be styled within the process limits.";
						} else {
							layout = { kind: "diagram", input: { kind: candidate.kind, source: candidate.source,
								width: Math.max(1, viewport.widthPx - figureFrame(em).padding * 2), em, palette } };
							failure = "Diagram could not be rendered within the process limits.";
						}
						const composed = await diagrams.compose(preparation, layout, { palette, em, textEm: em, frame: true }, signal);
						if (!valid()) return;
						if (!composed?.prepared) throw new Error(composed?.failure === "presentation"
							? "Figure presentation could not be prepared within the process limits." : failure);
						presented = composed.prepared;
						if (presented.title !== UNTITLED_FIGURE) title = presented.title;
						description = title;
						if (!valid()) return;
						if (!presented) throw new Error("Figure presentation could not be prepared within the process limits.");
						const svg = sanitizeSvg(presented.svg);
						if (!svg) throw new Error("Generated SVG is invalid or exceeds the 2 MiB limit.");
						const size = figureSize({ columns: record.width, cells, natural: presented });
						if (!size) throw new Error("Figure exceeds the readable raster budget; split the content into smaller figures.");
						const mounted = await images.mount(record, id, state.order, {
							preparation, key: hash(JSON.stringify(["figure", svg, size.rasterWidthPx, size.rasterHeightPx])),
							svg, size, padding: record.native.paddingX, alt: description,
							asset: { id: `${id}:${state.order}:${record.id}`, kind: "figure", title: sanitizeStatus(title), source: candidate.source,
								sourceMime: { mermaid: "text/vnd.mermaid", svg: "image/svg+xml" }[candidate.kind], textEmPx: size.textEmPx },
						}, valid, signal);
						if (mounted) retained.figure.add(id); else await fallback();
					} catch (error) {
						if (valid()) { record.errors.set(id, error instanceof Error ? error.message : String(error)); await fallback(); }
					}
				}
			}
			if (valid()) images.retain(record, "figure", retained.figure);
		}
	};

	const prepare = async (state: MessageState): Promise<void> => {
		const version = state.revision;
		const controller = new AbortController();
		state.abort = controller;
		const token = options.epoch();
		const run = generation;
		const valid = (): boolean => !controller.signal.aborted && active && generation === run && options.epochs.isCurrent(token)
			&& states.get(state.owner) === state && state.revision === version;
		const theme = options.theme();
		if (!theme) return;
		const cfg = options.config();
		if (!cfg.mermaid.enabled && !cfg.svg.enabled) return;
		const palette = figurePalette(theme);
		await prepareFigures(state, palette, valid, controller.signal);
		if (!valid()) return;
		for (const record of state.records) record.preparedGeometry = record.geometry;
		state.readyRevision = version;
		captureViewport(true);
		for (const record of state.records) record.invalidate();
		options.requestRender();
	};

	async function drain(): Promise<void> {
		if (processing) return;
		processing = true;
		try {
			while (active && queued.size) {
				const state = [...queued].at(-1)!;
				queued.delete(state);
				if (states.get(state.owner) === state) {
					try { await prepare(state); }
					catch { continue; }
				}
			}
		} finally { processing = false; if (queued.size) defer(); }
	}

	const reset = (): void => {
		generation++;
		clearTimeout(timer);
		timer = undefined;
		queued.clear();
		parser = undefined;
		orders = new WeakMap();
		messageOrder = 0;
		for (const owner of states.keys()) release(owner);
		images.reset();
		diagrams.close();
		clearMermaidCache();
	};

	const controller: FigureController = {
		normalize(owner, enabled) {
			const cfg = options.config();
			const anyOn = cfg.mermaid.enabled || cfg.svg.enabled;
			if (!active || !enabled || !anyOn || owner.lastMessage?.role !== "assistant" || owner.isStreaming === true) return release(owner);
			const children = owner.contentContainer?.children;
			if (!Array.isArray(children)) return release(owner);
			const natives = markdownViews(children);
			const existing = states.get(owner);
			if (existing && natives.length && existing.records.every(record => record.generation === figureGeneration())) {
				if (natives.length !== existing.records.length || natives.some((native, index) => native !== existing.records[index]?.native)) {
					captureViewport(true);
					const previous = existing.records;
					existing.records = natives.map((native, index) => {
						const record = previous[index];
						if (record?.native === native) return record;
						record?.dispose(true);
						return attach(existing, native, record);
					});
					for (const record of previous.slice(natives.length)) record.dispose();
					changed(existing);
				}
				if (existing.wasStreaming && !owner.isStreaming) {
					existing.wasStreaming = false;
					changed(existing);
				}
				return;
			}
			release(owner);
			if (!natives.length) return;
			if (states.size >= MAX_MESSAGES) release(states.keys().next().value!);
			const order = orders.get(owner) ?? ++messageOrder;
			orders.set(owner, order);
			const state: MessageState = { owner, order, records: [], revision: 0, readyRevision: -1, wasStreaming: owner.isStreaming === true };
			states.set(owner, state);
			state.records = natives.map(native => attach(state, native));
		},
		apply(enabled) {
			const cfg = options.config();
			const next = JSON.stringify([cfg.mermaid.enabled, cfg.svg.enabled]);
			if (!enabled) return controller.shutdown();
			if (!active || next !== signature) reset();
			signature = next;
			holder[OWNER] = controller;
			active = true;
			if (activeImageProtocol() === "sixel") installSixelWriteInterceptor(options.tui()?.terminal);
			for (const view of assistantViews(options.tui())) controller.normalize(view, true);
			for (const state of states.values()) for (const record of state.records) record.invalidate();
			installFigureRenderHook((self: TUI, args, original) => {
				try {
					if (active) {
						if (activeImageProtocol() === "sixel") {
							installSixelWriteInterceptor(self.terminal);
							querySixelCellSize(self.terminal);
						}
						syncVisibility(self);
					}
				}
				catch { return original.apply(self, args); }
				return original.apply(self, args);
			});
		},
		reset,
		shutdown() {
			active = false;
			reset();
			signature = "";
			if (holder[OWNER] === controller) {
				delete holder[OWNER];
				installFigureRenderHook((self, args, original) => original.apply(self, args));
			}
		},
	};
	registerAssistantTransform(view => controller.normalize(view, active));
	holder[OWNER] = controller;
	return controller;
}
