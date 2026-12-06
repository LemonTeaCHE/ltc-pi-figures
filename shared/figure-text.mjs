import { openSync } from "fontkit";
import LineBreaker from "linebreak";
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
	const measure = value => shape(value).width;
	const fits = (value, width) => measure(value) <= width + 0.001;
	const wrap = (value, width) => value.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n").flatMap(line => {
		if (fits(line, width)) return [line];
		const output = [];
		const breaker = new LineBreaker(line);
		let start = 0, current = "", next;
		while ((next = breaker.nextBreak())) {
			const part = line.slice(start, next.position);
			start = next.position;
			if (fits(current + part, width)) { current += part; continue; }
			if (current) { output.push(current); current = ""; }
			for (const { segment } of graphemes.segment(part)) {
				if (current && !fits(current + segment, width)) { output.push(current); current = ""; }
				current += segment;
			}
		}
		if (current) output.push(current);
		return output;
	});
	const minimum = value => Math.max(0, ...value.replace(/\r\n?/g, "\n").split("\n").map(line => {
		const breaker = new LineBreaker(line);
		let start = 0, width = 0, next;
		while ((next = breaker.nextBreak())) {
			width = Math.max(width, measure(line.slice(start, next.position).trim()));
			start = next.position;
		}
		return width;
	}));
	return { measure, minimum, wrap, runs: value => shape(value).runs };
}
