import type { Theme } from "@earendil-works/pi-coding-agent";
import { colorToHex, mixColors } from "@earendil-works/pi-tui";

export type ChartPalette = Readonly<Record<string, string>>;

const palettes = new WeakMap<Theme["colors"], ChartPalette>();

export function chartPalette(theme: Theme): ChartPalette {
	const colors = theme.colors;
	const cached = palettes.get(colors);
	if (cached) return cached;
	const frame = colorToHex(colors.borderMuted);
	const line = (amount: number): string => {
		const color = colorToHex(mixColors(colors.customMessageBg, colors.text, amount, "srgb"));
		return color === frame ? colorToHex(mixColors(colors.customMessageBg, colors.text, amount + 0.04, "srgb")) : color;
	};
	const palette: Record<string, string> = {
		bg: colorToHex(colors.customMessageBg),
		fg: colorToHex(colors.text), muted: colorToHex(colors.muted), dim: colorToHex(colors.dim),
		frame, border: line(0.4), rule: line(0.25), axis: line(0.55), grid: line(0.12),
		edge: colorToHex(colors.accent) === frame ? line(0.55) : colorToHex(colors.accent),
		surface: colorToHex(colors.userMessageBg), panel: colorToHex(colors.toolPendingBg),
		accent: colorToHex(colors.accent), success: colorToHex(colors.success),
		warning: colorToHex(colors.warning), error: colorToHex(colors.error),
	};
	const candidates = [colors.accent, colors.mdLink, colors.syntaxType, colors.success, colors.warning, colors.error,
		colors.toolTitle, colors.syntaxKeyword, colors.mdCode, colors.thinkingMedium, colors.syntaxNumber];
	const series = [...new Set(candidates.map(colorToHex))].filter(color => color !== frame).slice(0, 6);
	if (!series.length) series.push(palette.axis!);
	for (let index = 0; index < 6; index++) palette[`c${index + 1}`] = series[index % series.length]!;
	const frozen = Object.freeze(palette);
	palettes.set(colors, frozen);
	return frozen;
}
