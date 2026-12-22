import { stripTerminalSequences, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { SIXEL_MARKER_PREFIX } from "./sixel-protocol.ts";

export type FigureKind = "image" | "figure";

export interface FigureAsset {
	id: string;
	kind: FigureKind;
	title: string;
	mimeType: string;
	data: string;
	width: number;
	height: number;
	source?: string;
	sourceMime?: string;
	textEmPx?: number;
}

export interface FigureClickTarget {
	assetId: string;
	generation?: number;
	asset?: () => FigureAsset | undefined;
}

interface FigureClickRouter {
	canOpen(): boolean;
	open(target: FigureClickTarget): boolean;
}

interface SharedFigureStore {
	register(asset: FigureAsset): FigureAsset | null;
	remove(id: string): boolean;
}

interface GenerationState { value: number }
interface RouterState { current?: FigureClickRouter }

const GENERATION_KEY = Symbol.for("ltc-tui.figure-generation");
const ROUTER_KEY = Symbol.for("ltc-tui.figure-click.router");
const STORE_KEY = Symbol.for("ltc-tui.figure-store");
const CROP_CLEAR_KEY = Symbol.for("ltc-tui.figure-crop.clear");

export function figureGeneration(): number {
	const root = globalThis as typeof globalThis & { [GENERATION_KEY]?: GenerationState };
	return (root[GENERATION_KEY] ??= { value: 1 }).value;
}

function sharedStore(): SharedFigureStore | undefined {
	return (globalThis as typeof globalThis & { [STORE_KEY]?: SharedFigureStore })[STORE_KEY];
}

export function registerSharedFigure(asset: FigureAsset): void {
	sharedStore()?.register(asset);
}

export function removeSharedFigure(id: string): void {
	sharedStore()?.remove(id);
}

export function clearSharedCropCache(): void {
	const clear = (globalThis as typeof globalThis & { [CROP_CLEAR_KEY]?: () => void })[CROP_CLEAR_KEY];
	clear?.();
}

export function isGraphicsProtocolLine(line: string): boolean {
	return line.includes("\x1b_G") || line.includes("\x1b]1337;File=") || line.includes(SIXEL_MARKER_PREFIX);
}

export function figureClickAvailable(): boolean {
	const root = globalThis as typeof globalThis & { [ROUTER_KEY]?: RouterState };
	return root[ROUTER_KEY]?.current?.canOpen() === true;
}

function isFigureClick(event: Pick<TuiMouseEvent, "type" | "button" | "shift" | "alt" | "ctrl">): boolean {
	return event.type === "click" && event.button === "left" && !event.shift && !event.alt && !event.ctrl;
}

function imagePlacementAt(lines: readonly string[], y: number): { imageId?: number; rows: number; columns: number; left: number } | undefined {
	if (y < 0 || y >= lines.length) return undefined;
	for (let row = y; row >= 0; row--) {
		const line = lines[row] ?? "";
		const command = /\x1b_G([^;]*);/.exec(line);
		if (!command) continue;
		const params = command[1] ?? "";
		const rows = Number(/(?:^|,)r=(\d+)(?:,|$)/.exec(params)?.[1] ?? 1);
		if (!(row + rows > y)) return undefined;
		const columns = Number(/(?:^|,)c=(\d+)(?:,|$)/.exec(params)?.[1] ?? 0);
		if (!(columns > 0)) return undefined;
		const imageId = /(?:^|,)i=(\d+)(?:,|$)/.exec(params)?.[1];
		return {
			rows,
			columns,
			left: visibleWidth(stripTerminalSequences(line.slice(0, command.index))),
			imageId: imageId === undefined ? undefined : Number(imageId),
		};
	}
	return undefined;
}

export function clickImageCell(
	lines: readonly string[],
	event: TuiMouseEvent,
	target: (imageId?: number) => FigureClickTarget | undefined,
): boolean {
	if (!isFigureClick(event)) return false;
	const placement = imagePlacementAt(lines, event.y);
	if (!placement || event.x < placement.left || event.x >= placement.left + placement.columns) return false;
	const root = globalThis as typeof globalThis & { [ROUTER_KEY]?: RouterState };
	const router = root[ROUTER_KEY]?.current;
	const found = target(placement.imageId);
	return !!(router && found && router.open(found));
}
