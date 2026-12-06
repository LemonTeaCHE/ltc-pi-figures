import { createHash } from "node:crypto";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { themeColorRgb } from "../shared/color.ts";
import { CachedTasks } from "../shared/cache.ts";
import { FigureRasterizer, type MermaidText } from "./figure-raster.ts";

export interface MermaidRenderResult extends MermaidText { tooWide?: boolean }

export function buildMermaidTheme(theme?: Theme): Record<string, string> {
	const sgrOf = (color: Parameters<Theme["getFgAnsi"]>[0], fallback: string): string => {
		if (!theme) return fallback;
		const rgbFallback = (): string => {
			const rgb = themeColorRgb(theme, color);
			return rgb ? `38;2;${rgb.r};${rgb.g};${rgb.b}` : fallback;
		};
		try {
			const ansi = theme.getFgAnsi(color);
			const stripped = Array.from(ansi.matchAll(/\x1b\[([\d;]*)m/gu), match => match[1]).join(";");
			if (stripped) return stripped;
		} catch { return rgbFallback(); }
		return rgbFallback();
	};
	return { border: sgrOf("border", "2"), edge: sgrOf("accent", "39"), edgeLabel: sgrOf("muted", "2"), title: `1;${sgrOf("accent", "1")}` };
}

const tasks = new CachedTasks<MermaidRenderResult>(128, 4 * 1024 * 1024, 32,
	value => value.lines.reduce((bytes, line) => bytes + line.length * 2 + 32, 256));
const raster = new FigureRasterizer();
const failed = (): MermaidRenderResult => ({ success: false, lines: [], width: 0 });
const keyOf = (source: string, width: number, theme: Record<string, string>): string =>
	createHash("sha256").update(JSON.stringify([source, width, theme])).digest("hex");

export async function prepareMermaidText(source: string, width: number, theme?: Theme, signal?: AbortSignal): Promise<MermaidRenderResult> {
	if (!source.trim() || Buffer.byteLength(source) > 64 * 1024) return failed();
	const colors = buildMermaidTheme(theme), key = keyOf(source.trim(), width, colors);
	return await tasks.run(key, async current => await raster.mermaidText(key, source.trim(), width, colors, current) ?? failed(), signal) ?? failed();
}

export function renderMermaidWithWidth(source: string, maxWidth: number, theme?: Theme): MermaidRenderResult {
	if (Buffer.byteLength(source) > 64 * 1024) return failed();
	return tasks.get(keyOf(source.trim(), maxWidth, buildMermaidTheme(theme))) ?? failed();
}
export function clearMermaidCache(): void {
	tasks.clear(); raster.close();
}
