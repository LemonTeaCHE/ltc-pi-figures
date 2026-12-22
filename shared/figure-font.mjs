import { fontFiles } from "./figure-font-files.mjs";

export const FIGURE_FONT = "Menlo, Consolas, 'Hiragino Sans GB', 'Microsoft YaHei', monospace";

export { figureEmPx } from "./figure-sizing.mjs";

const WIN32_CONSOLAS_MISSING_BLOCKS = new Set([
	0x2581, 0x2582, 0x2583, 0x2585, 0x2586, 0x2587, 0x2589, 0x258a,
	0x258b, 0x258d, 0x258e, 0x258f, 0x2594, 0x2595, 0x2596, 0x2597,
	0x2598, 0x2599, 0x259a, 0x259b, 0x259c, 0x259d, 0x259e, 0x259f,
]);

function terminalMark(code) {
	if (process.platform === "win32" && WIN32_CONSOLAS_MISSING_BLOCKS.has(code)) return false;
	return (code >= 0x2500 && code <= 0x259f) || code === 0x25a1 || code === 0x25cf || code === 0x2022;
}

function needsWideFont(svg) {
	for (const char of svg) {
		const code = char.codePointAt(0);
		if (code > 0x7f && !terminalMark(code)) return true;
	}
	for (const match of svg.matchAll(/&#(x[\da-f]+|\d+);/gi)) {
		const value = match[1];
		const code = /^x/i.test(value) ? parseInt(value.slice(1), 16) : Number(value);
		if (code > 0x7f && !terminalMark(code)) return true;
	}
	return false;
}

export function figureFontOptions(svg) {
	if (!/<(?:[\w.-]+:)?text\b/i.test(svg)) return { loadSystemFonts: false };
	const installed = fontFiles();
	const needsWide = needsWideFont(svg);
	return {
		loadSystemFonts: false,
		fontFiles: [...installed.mono, ...(needsWide ? installed.wide : [])],
		defaultFontFamily: installed.family,
		monospaceFamily: installed.family,
		sansSerifFamily: installed.family,
		serifFamily: installed.family,
	};
}
