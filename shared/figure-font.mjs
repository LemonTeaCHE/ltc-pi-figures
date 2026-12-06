import { fontFiles } from "./figure-font-files.mjs";

export const FIGURE_FONT = "Menlo, Consolas, 'Hiragino Sans GB', 'Microsoft YaHei', monospace";

export { figureEmPx } from "./figure-sizing.mjs";

function terminalMark(code) {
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
