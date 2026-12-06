import type { Theme } from "@earendil-works/pi-coding-agent";
import { colorToRgb } from "@earendil-works/pi-tui";

export type Rgb = { r: number; g: number; b: number };
type ThemeForeground = Parameters<Theme["getFgAnsi"]>[0];

export function themeColorRgb(theme: Theme, color: ThemeForeground): Rgb | undefined {
	try { return colorToRgb(theme.colors[color]); } catch { return undefined; }
}
