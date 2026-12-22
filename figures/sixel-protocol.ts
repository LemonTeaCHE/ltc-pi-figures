import { getCapabilities } from "@earendil-works/pi-tui";

export type ImageProtocol = "kitty" | "iterm2" | "sixel" | null;

// Zero-width APC placeholder recognized by pi-tui's ansiCodeLength() so layout/slicing/width
// calculations never corrupt or truncate the Sixel DCS payload.
export const SIXEL_MARKER_PREFIX = "\x1b_ltc-sixel=";
// Match the APC placeholder plus any immediately following padding spaces (e.g. from scrollbar
// compositing or column padding). Spaces after DECRC (\x1b8) would overwrite and erase Sixel cells,
// so we convert them to CSI <n> C (cursor forward) to preserve alignment without clearing pixels.
const SIXEL_MARKER_REGEX = /\x1b_ltc-sixel=([A-Za-z0-9_:-]+);\x1b\\( +)?/g;

const REGISTRY_KEY = Symbol.for("ltc-figures.sixel-registry");
const WRITE_HOOK_KEY = Symbol.for("ltc-figures.sixel-write-hook");
const CELL_SIZE_QUERIED_KEY = Symbol.for("ltc-figures.sixel-cell-size-queried");

interface SixelRegistryState {
	seq: number;
	entries: Map<string, string>;
}

function registry(): SixelRegistryState {
	const root = globalThis as typeof globalThis & { [REGISTRY_KEY]?: SixelRegistryState };
	return (root[REGISTRY_KEY] ??= { seq: 0, entries: new Map() });
}

export function activeImageProtocol(): ImageProtocol {
	const override = process.env.PI_IMAGE_PROTOCOL?.trim().toLowerCase();
	if (override === "sixel" || override === "kitty" || override === "iterm2") return override;
	if (override === "none" || override === "0") return null;
	const native = getCapabilities().images;
	if (native === "kitty" || native === "iterm2") return native;
	// Windows Terminal 1.22+ supports Sixel natively even though pi-tui reports images: null.
	if (process.env.WT_SESSION) return "sixel";
	return null;
}

export function isSixelProtocol(): boolean {
	return activeImageProtocol() === "sixel";
}

export function registerSixelStrip(dcsSequence: string): string {
	const state = registry();
	const token = `s${++state.seq}`;
	// Use DEC DECSC/DECRC (matching DEC Sixel) so TUI row accounting stays exact after drawing the strip.
	state.entries.set(token, `\x1b7${dcsSequence}\x1b8`);
	return token;
}

export function sixelPlaceholder(token: string): string {
	return `${SIXEL_MARKER_PREFIX}${token};\x1b\\`;
}

export function extractSixelMarker(line: string): string | undefined {
	const start = line.indexOf(SIXEL_MARKER_PREFIX);
	if (start === -1) return undefined;
	const end = line.indexOf("\x1b\\", start + SIXEL_MARKER_PREFIX.length);
	return end === -1 ? undefined : line.slice(start, end + 2);
}

export function unregisterSixelToken(token: string): void {
	registry().entries.delete(token);
}

export function clearSixelRegistry(): void {
	registry().entries.clear();
}

export function expandSixelMarkers(data: string): string {
	if (!data.includes(SIXEL_MARKER_PREFIX)) return data;
	const { entries } = registry();
	return data.replace(SIXEL_MARKER_REGEX, (_match, token: string, trailingSpaces: string | undefined) => {
		const sixel = entries.get(token);
		if (sixel === undefined) return trailingSpaces ?? "";
		return trailingSpaces ? `${sixel}\x1b[${trailingSpaces.length}C` : sixel;
	});
}

interface HookedTerminal {
	write(data: string): void;
	[WRITE_HOOK_KEY]?: {
		original: (data: string) => void;
		wrapped: (data: string) => void;
		expand: (data: string) => string;
	};
	[CELL_SIZE_QUERIED_KEY]?: boolean;
}

export function installSixelWriteInterceptor(terminal: { write(data: string): void } | undefined): void {
	if (!terminal || typeof terminal.write !== "function") return;
	const target = terminal as HookedTerminal;
	const existing = target[WRITE_HOOK_KEY];
	if (existing && target.write === existing.wrapped && typeof existing.expand === "function") {
		existing.expand = expandSixelMarkers;
		return;
	}
	const original = existing && target.write === existing.wrapped ? existing.original : target.write;
	const record: NonNullable<HookedTerminal[typeof WRITE_HOOK_KEY]> = {
		original,
		wrapped: undefined as unknown as (data: string) => void,
		expand: expandSixelMarkers,
	};
	record.wrapped = function (this: unknown, data: string): void {
		original.call(this, typeof data === "string" ? record.expand(data) : data);
	};
	target[WRITE_HOOK_KEY] = record;
	target.write = record.wrapped;
}

export function querySixelCellSize(terminal: { write(data: string): void } | undefined): void {
	if (!terminal || typeof terminal.write !== "function") return;
	if (!isSixelProtocol() || getCapabilities().images) return;
	if (!process.stdin.isTTY || !process.stdout.isTTY) return;
	const target = terminal as HookedTerminal;
	if (target[CELL_SIZE_QUERIED_KEY]) return;
	target[CELL_SIZE_QUERIED_KEY] = true;
	try {
		terminal.write("\x1b[16t");
	} catch {
		return;
	}
}
