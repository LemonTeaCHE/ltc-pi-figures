import type { Theme } from "@earendil-works/pi-coding-agent";
import { colorToHex, mixColors } from "@earendil-works/pi-tui";

export type FigurePalette = Readonly<Record<string, string>>;

const palettes = new WeakMap<Theme["colors"], FigurePalette>();

function hexLuminance(hex: string): number {
	const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
	const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
	const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
	const linear = (channel: number) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function hexDistance(a: string, b: string): number {
	const dr = Number.parseInt(a.slice(1, 3), 16) - Number.parseInt(b.slice(1, 3), 16);
	const dg = Number.parseInt(a.slice(3, 5), 16) - Number.parseInt(b.slice(3, 5), 16);
	const db = Number.parseInt(a.slice(5, 7), 16) - Number.parseInt(b.slice(5, 7), 16);
	return Math.hypot(dr, dg, db);
}

export function figurePalette(theme: Theme): FigurePalette {
	const colors = theme.colors;
	const cached = palettes.get(colors);
	if (cached) return cached;

	const bg = colorToHex(colors.customMessageBg);
	const fg = colorToHex(colors.text);
	const isDark = hexLuminance(bg) < 0.25;
	const frame = colorToHex(colors.borderMuted);

	const line = (amount: number): string => {
		const color = colorToHex(mixColors(colors.customMessageBg, colors.text, amount, "srgb"));
		return color === frame ? colorToHex(mixColors(colors.customMessageBg, colors.text, amount + 0.04, "srgb")) : color;
	};

	const rawSurface = colorToHex(colors.userMessageBg);
	const surface = hexDistance(rawSurface, bg) >= 14
		? rawSurface
		: colorToHex(mixColors(colors.customMessageBg, colors.text, isDark ? 0.07 : 0.045, "srgb"));

	const rawPanel = colorToHex(colors.toolPendingBg);
	const panel = hexDistance(rawPanel, bg) >= 10 && hexDistance(rawPanel, surface) >= 8
		? rawPanel
		: colorToHex(mixColors(colors.customMessageBg, colors.text, isDark ? 0.035 : 0.025, "srgb"));

	const accent = colorToHex(colors.accent);
	const edgeColor = colorToHex(mixColors(colors.text, colors.accent, 0.78, "srgb"));
	const edge = edgeColor === frame ? line(0.55) : edgeColor;
	const frameCorner = colorToHex(mixColors(colors.borderMuted, colors.accent, 0.58, "srgb"));
	const accentSurface = colorToHex(mixColors(colors.customMessageBg, colors.accent, isDark ? 0.13 : 0.09, "srgb"));
	const accentBorder = colorToHex(mixColors(colors.borderMuted, colors.accent, 0.72, "srgb"));

	const palette: Record<string, string> = {
		bg,
		fg,
		muted: colorToHex(colors.muted),
		dim: colorToHex(colors.dim),
		frame,
		frameCorner,
		border: line(isDark ? 0.34 : 0.32),
		borderStrong: line(isDark ? 0.52 : 0.48),
		rule: line(isDark ? 0.22 : 0.20),
		axis: line(isDark ? 0.48 : 0.44),
		grid: line(isDark ? 0.11 : 0.10),
		edge,
		surface,
		panel,
		accentSurface,
		accentBorder,
		accent,
		success: colorToHex(colors.success),
		warning: colorToHex(colors.warning),
		error: colorToHex(colors.error),
	};

	const candidates = [
		colors.accent, colors.mdLink, colors.syntaxType, colors.success, colors.warning, colors.error,
		colors.toolTitle, colors.syntaxKeyword, colors.mdCode, colors.thinkingMedium, colors.syntaxNumber,
	].map(colorToHex).filter(color => color !== frame && color !== bg);

	const series: string[] = [];
	for (const color of candidates) {
		if (series.every(existing => hexDistance(existing, color) >= 34)) series.push(color);
		if (series.length >= 6) break;
	}
	if (series.length < 6) {
		for (const color of candidates) {
			if (!series.includes(color)) series.push(color);
			if (series.length >= 6) break;
		}
	}
	if (!series.length) series.push(palette.axis!);
	for (let index = 0; index < 6; index++) palette[`c${index + 1}`] = series[index % series.length]!;

	const frozen = Object.freeze(palette);
	palettes.set(colors, frozen);
	return frozen;
}
