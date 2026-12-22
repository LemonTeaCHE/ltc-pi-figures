import { getCapabilities } from "@earendil-works/pi-tui";

export type ImageProtocol = "kitty" | "iterm2" | "sixel" | null;

// Zero-width APC placeholder recognized by pi-tui's ansiCodeLength() so layout/slicing/width
// calculations never corrupt or truncate the Sixel DCS payload.
export const SIXEL_MARKER_PREFIX = "\x1b_ltc-sixel=";
const SIXEL_MARKER_REGEX = /\x1b_ltc-sixel=([A-Za-z0-9_:-]+);\x1b\\/g;

const REGISTRY_KEY = Symbol.for("ltc-figures.sixel-registry");
const WRITE_HOOK_KEY = Symbol.for("ltc-figures.sixel-write-hook");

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

export function unregisterSixelToken(token: string): void {
	registry().entries.delete(token);
}

export function clearSixelRegistry(): void {
	registry().entries.clear();
}

export function expandSixelMarkers(data: string): string {
	if (!data.includes(SIXEL_MARKER_PREFIX)) return data;
	const { entries } = registry();
	return data.replace(SIXEL_MARKER_REGEX, (_match, token: string) => entries.get(token) ?? "");
}

interface HookedTerminal {
	write(data: string): void;
	[WRITE_HOOK_KEY]?: {
		original: (data: string) => void;
		wrapped: (data: string) => void;
	};
}

export function installSixelWriteInterceptor(terminal: { write(data: string): void } | undefined): void {
	if (!terminal || typeof terminal.write !== "function") return;
	const target = terminal as HookedTerminal;
	if (target[WRITE_HOOK_KEY] && target.write === target[WRITE_HOOK_KEY]!.wrapped) return;
	const original = target.write;
	const wrapped = function (this: unknown, data: string): void {
		original.call(this, typeof data === "string" ? expandSixelMarkers(data) : data);
	};
	target[WRITE_HOOK_KEY] = { original, wrapped };
	target.write = wrapped;
}
