import { openSync } from "fontkit";
import { fontFiles } from "./figure-font-files.mjs";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const ignorable = /\p{Default_Ignorable_Code_Point}/u;
const faces = new Map();
let collections;

function fontFaces(style = 0) {
	const key = style & 3;
	if (!faces.has(key)) {
		const { mono, wide } = fontFiles();
		collections ??= [mono, wide].map(files => files.flatMap(file => {
			const collection = openSync(file);
			return collection.fonts ?? [collection];
		}));
		const desired = key === 3 ? /bold.*italic|bold.*oblique/i : key === 1 ? /^bold$/i : key === 2 ? /^(italic|oblique)$/i : /^regular$/i;
		faces.set(key, collections.filter(fonts => fonts.length).map(fonts =>
			fonts.find(font => desired.test(font.subfamilyName) && !font.familyName.startsWith("."))
			?? fonts.find(font => font.subfamilyName === "Regular" && !font.familyName.startsWith(".")) ?? fonts[0]));
	}
	return faces.get(key);
}

export function figureText(em, style = 0) {
	const fonts = fontFaces(style);
	const cache = new Map();
	const shape = value => {
		const cached = cache.get(value);
		if (cached) return cached;
		const runs = [];
		for (const { segment } of graphemes.segment(value)) {
			const codes = [...segment].filter(char => !ignorable.test(char)).map(char => char.codePointAt(0));
			const face = fonts.find(font => codes.every(code => font.hasGlyphForCodePoint(code))) ?? fonts[0];
			const previous = runs.at(-1);
			if (previous?.face === face) previous.text += segment;
			else runs.push({ face, text: segment });
		}
		const positioned = runs.map(run => ({
			font: run.face.familyName, text: run.text,
			width: run.face.layout(run.text).advanceWidth * em / run.face.unitsPerEm,
		}));
		const result = { width: positioned.reduce((sum, run) => sum + run.width, 0), runs: positioned };
		if (cache.size >= 4096) cache.delete(cache.keys().next().value);
		cache.set(value, result);
		return result;
	};
	return { measure: value => shape(value).width, runs: value => shape(value).runs };
}
