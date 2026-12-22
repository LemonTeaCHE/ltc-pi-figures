import type { Theme } from "@earendil-works/pi-coding-agent";
import { colorToHex, colorToOklch, mixColors, oklchColor, type Color } from "@earendil-works/pi-tui";

export type FigurePalette = Readonly<Record<string, string>>;

const palettes = new WeakMap<Theme["colors"], FigurePalette>();

function hexToRgb(hex: string): [number, number, number] {
	return [
		Number.parseInt(hex.slice(1, 3), 16),
		Number.parseInt(hex.slice(3, 5), 16),
		Number.parseInt(hex.slice(5, 7), 16),
	];
}

function hexLuminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map(c => c / 255);
	const linear = (channel: number) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
	return 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
}

function hexContrast(a: string, b: string): number {
	const la = hexLuminance(a);
	const lb = hexLuminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hexDistance(a: string, b: string): number {
	const [r1, g1, b1] = hexToRgb(a);
	const [r2, g2, b2] = hexToRgb(b);
	return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

function hexChroma(hex: string): number {
	const [r, g, b] = hexToRgb(hex);
	return Math.max(r, g, b) - Math.min(r, g, b);
}

function hexHue(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map(c => c / 255) as [number, number, number];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const delta = max - min;
	if (delta === 0) return 0;
	let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
	hue *= 60;
	return hue < 0 ? hue + 360 : hue;
}

function hexHueDistance(a: string, b: string): number {
	const diff = Math.abs(hexHue(a) - hexHue(b));
	return Math.min(diff, 360 - diff);
}

/**
 * Derive neutral figure canvas (`bg`), subtle container (`panel`), and card (`surface`)
 * from Pi's neutral `toolPendingBg` token.
 *
 * In Pi's theme schema (`system`, `dark`, `light`, and custom themes), `toolPendingBg`
 * is the dedicated neutral elevated box background, whereas `customMessageBg` is violet/magenta
 * and `userMessageBg` is blue. Stepping `toolPendingBg` one notch back toward the theme's
 * appearance (`dark` / `light`) in OKLCH reconstructs the calm neutral canvas behind Pi panels.
 */
function deriveNeutralSurfaces(toolPendingBg: Color, text: Color, isDark: boolean): { bgColor: Color; panelColor: Color; surfaceColor: Color } {
	const base = colorToOklch(toolPendingBg);
	const cappedC = Math.min(base.c, 0.055);
	if (isDark) {
		if (base.l > 0.16) {
			const bgL = Math.max(0.14, base.l - 0.075);
			const bgColor = oklchColor(bgL, cappedC * 0.85, base.h);
			const surfaceColor = oklchColor(base.l, cappedC, base.h);
			const panelColor = mixColors(bgColor, surfaceColor, 0.5, "oklch");
			return { bgColor, panelColor, surfaceColor };
		}
		const bgColor = oklchColor(base.l, cappedC, base.h);
		const panelColor = mixColors(bgColor, text, 0.045, "srgb");
		const surfaceColor = mixColors(bgColor, text, 0.09, "srgb");
		return { bgColor, panelColor, surfaceColor };
	}
	if (base.l < 0.96) {
		const bgL = Math.min(0.985, base.l + 0.055);
		const bgColor = oklchColor(bgL, cappedC * 0.5, base.h);
		const surfaceColor = oklchColor(base.l, cappedC, base.h);
		const panelColor = mixColors(bgColor, surfaceColor, 0.5, "oklch");
		return { bgColor, panelColor, surfaceColor };
	}
	const bgColor = oklchColor(base.l, cappedC, base.h);
	const panelColor = mixColors(bgColor, text, 0.03, "srgb");
	const surfaceColor = mixColors(bgColor, text, 0.06, "srgb");
	return { bgColor, panelColor, surfaceColor };
}

export function figurePalette(theme: Theme): FigurePalette {
	const colors = theme.colors;
	const cached = palettes.get(colors);
	if (cached) return cached;

	const isDark = theme.appearance ? theme.appearance === "dark" : hexLuminance(colorToHex(colors.toolPendingBg)) < 0.25;
	const { bgColor, panelColor, surfaceColor } = deriveNeutralSurfaces(colors.toolPendingBg, colors.text, isDark);

	const bg = colorToHex(bgColor);
	const panel = colorToHex(panelColor);
	const surface = colorToHex(surfaceColor);
	const fg = colorToHex(colors.text);
	const frame = colorToHex(colors.borderMuted);

	const line = (amount: number): string => {
		const color = colorToHex(mixColors(bgColor, colors.text, amount, "srgb"));
		return color === frame ? colorToHex(mixColors(bgColor, colors.text, amount + 0.04, "srgb")) : color;
	};

	const accent = colorToHex(colors.accent);
	const heading = colorToHex(colors.mdHeading);
	const borderAccentColor = colors.borderAccent ?? colors.accent;
	const structuralColor = colors.border ?? colors.accent;
	const edgeColor = colorToHex(mixColors(colors.text, structuralColor, 0.78, "srgb"));
	const edge = edgeColor === frame ? line(0.55) : edgeColor;
	const frameCorner = colorToHex(mixColors(colors.borderMuted, borderAccentColor, 0.72, "srgb"));
	const accentSurface = colorToHex(mixColors(bgColor, colors.accent, isDark ? 0.12 : 0.08, "oklch"));
	const accentBorder = colorToHex(mixColors(colors.borderMuted, borderAccentColor, 0.74, "srgb"));

	const palette: Record<string, string> = {
		bg,
		fg,
		muted: colorToHex(colors.muted),
		dim: colorToHex(colors.dim),
		frame,
		frameCorner,
		border: line(isDark ? 0.34 : 0.32),
		borderStrong: line(isDark ? 0.54 : 0.50),
		rule: line(isDark ? 0.22 : 0.20),
		axis: line(isDark ? 0.48 : 0.44),
		grid: line(isDark ? 0.13 : 0.11),
		edge,
		surface,
		panel,
		accentSurface,
		accentBorder,
		accent,
		heading,
		success: colorToHex(colors.success),
		warning: colorToHex(colors.warning),
		error: colorToHex(colors.error),
	};

	const candidates = [
		colors.mdLink,
		colors.syntaxVariable,
		colors.success,
		colors.warning,
		colors.syntaxString,
		colors.error,
		colors.accent,
		colors.border,
		colors.mdHeading,
		colors.syntaxType,
		colors.syntaxKeyword,
		colors.thinkingXhigh,
		colors.thinkingMedium,
		colors.syntaxNumber,
	].filter(Boolean).map(colorToHex).filter(color => color !== frame && color !== bg);

	const series: string[] = [];
	for (const color of candidates) {
		if (hexChroma(color) < 24 || hexContrast(color, bg) < 2.4) continue;
		if (series.every(existing => hexDistance(existing, color) >= 40 && hexHueDistance(existing, color) >= 20)) series.push(color);
		if (series.length >= 6) break;
	}
	if (series.length < 6) {
		for (const color of candidates) {
			if (series.includes(color) || hexChroma(color) < 18 || hexContrast(color, bg) < 2.0) continue;
			if (series.every(existing => hexDistance(existing, color) >= 32)) series.push(color);
			if (series.length >= 6) break;
		}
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
