import type { Theme } from "@earendil-works/pi-coding-agent";
import { colorToRgb, mixColors, rgbColor } from "@earendil-works/pi-tui";

export type Rgb = { r: number; g: number; b: number };
type ThemeForeground = Parameters<Theme["getFgAnsi"]>[0];

export function themeColorRgb(theme: Theme, color: ThemeForeground): Rgb | undefined {
	try { return colorToRgb(theme.colors[color]); } catch { return undefined; }
}

export function gradientRgb(theme: Theme, amount: number): Rgb {
	const from = theme.colors.accent;
	let to = theme.colors.syntaxType;
	const first = colorToRgb(from);
	const last = colorToRgb(to);
	if (first.r === last.r && first.g === last.g && first.b === last.b) to = theme.colors.text;
	return colorToRgb(mixColors(from, to, Math.max(0, Math.min(1, amount)), "srgb"));
}

export function interpolateRgb(from: Rgb, to: Rgb, amount: number): Rgb {
	const bounded = Math.max(0, Math.min(1, amount));
	const channel = (start: number, end: number) => Math.round(start + (end - start) * bounded);
	return {
		r: channel(from.r, to.r),
		g: channel(from.g, to.g),
		b: channel(from.b, to.b),
	};
}

export function colorizeRgb(theme: Theme, color: Rgb, text: string): string {
	return theme.style(text, { fg: rgbColor(color.r, color.g, color.b) });
}

function luminanceRgb(rgb: Rgb): number {
	return rgb.r * 0.299 + rgb.g * 0.587 + rgb.b * 0.114;
}

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const WHITE: Rgb = { r: 255, g: 255, b: 255 };

function atBrightness(rgb: Rgb, target: number): Rgb {
	const brightness = luminanceRgb(rgb);
	if (brightness <= 0) return interpolateRgb(BLACK, WHITE, target / 255);
	const headroom = 255 / Math.max(rgb.r, rgb.g, rgb.b, 1);
	const scale = Math.min(target / brightness, headroom);
	const scaled: Rgb = { r: rgb.r * scale, g: rgb.g * scale, b: rgb.b * scale };
	const reached = luminanceRgb(scaled);
	const rounded: Rgb = { r: Math.round(scaled.r), g: Math.round(scaled.g), b: Math.round(scaled.b) };
	return reached >= target - 0.5 ? rounded : interpolateRgb(rounded, WHITE, (target - reached) / (255 - reached));
}

export function liftContrast(theme: Theme, rgb: Rgb, amount: number): Rgb {
	const dark = theme.appearance === "dark";
	const brightness = luminanceRgb(rgb) / 255;
	const level = dark ? brightness : 1 - brightness;
	const target = level + (1 - level) * amount;
	return atBrightness(rgb, (dark ? target : 1 - target) * 255);
}

export function withContrast(theme: Theme, rgb: Rgb, minimum: number, maximum: number): Rgb {
	const dark = theme.appearance === "dark";
	const brightness = luminanceRgb(rgb) / 255;
	const level = dark ? brightness : 1 - brightness;
	const target = level > maximum ? maximum : level < minimum ? minimum : level;
	if (target === level) return rgb;
	return atBrightness(rgb, (dark ? target : 1 - target) * 255);
}

export function diffTintRgb(theme: Theme, color: ThemeForeground, amount = 0.17): Rgb | undefined {
	const rgb = themeColorRgb(theme, color);
	if (!rgb) return undefined;
	return colorToRgb(mixColors(theme.colors.toolPendingBg, theme.colors[color], Math.max(0, Math.min(1, amount)), "srgb"));
}

export function fillRgb(theme: Theme, color: Rgb, text: string): string {
	return theme.style(text, { bg: rgbColor(color.r, color.g, color.b) });
}
