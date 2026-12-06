import { FIGURE_BUDGET } from "../shared/figure-sizing.mjs";

const MAX_SVG_BYTES = FIGURE_BUDGET.svgBytes;
const LOCAL_REFERENCE = /^#[\p{L}\p{N}_.:-]+$/u;

const BLOCKED_TAGS = new Set([
	"script",
	"foreignobject",
	"iframe",
	"object",
	"embed",
	"applet",
	"meta",
	"link",
	"base",
	"form",
	"input",
	"button",
	"textarea",
	"select",
	"audio",
	"video",
]);

function decodeCodePoint(code: number, fallback: string): string {
	if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return fallback;
	return String.fromCodePoint(code);
}

function decodeEntities(value: string): string {
	return value
		.replace(/&#x([\da-f]+);?/gi, (match, hex) => decodeCodePoint(parseInt(hex, 16), match))
		.replace(/&#(\d+);?/g, (match, dec) => decodeCodePoint(parseInt(dec, 10), match))
		.replace(/&quot;/gi, '"')
		.replace(/&apos;/gi, "'")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&amp;/gi, "&");
}

function escapeText(value: string): string {
	return value
		.replace(/&nbsp;/g, "\u00a0")
		.replace(/&(?!(?:amp|lt|gt|quot|apos);|#\d+;|#x[\da-fA-F]+;)/g, "&amp;");
}

function escapeXmlAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\t/g, "&#9;")
		.replace(/\n/g, "&#10;")
		.replace(/\r/g, "&#13;");
}

function sanitizeCss(css: string): string | null {
	if (/\\/.test(css)) return null;
	if (/[<>]/.test(css)) return null;
	if (/@import\b/i.test(css) || /expression\s*\(/i.test(css) || /behavior\s*:/i.test(css) || /-moz-binding\s*:/i.test(css)) return null;
	let safe = true;
	const sanitized = css.replace(/url\s*\(\s*(['"]?)([\s\S]*?)\1\s*\)/gis, (_match, _quote, url: string) => {
		const cleanUrl = decodeEntities(url).trim();
		if (LOCAL_REFERENCE.test(cleanUrl)) return `url(#${cleanUrl.slice(1)})`;
		safe = false;
		return "none";
	});
	return safe ? sanitized : null;
}

export function sanitizeSvg(raw: string): string | null {
	if (typeof raw !== "string" || !raw.trim()) return null;
	if (Buffer.byteLength(raw) > MAX_SVG_BYTES) return null;
	if (raw.includes("\0")) return null;

	if (/<!ENTITY/i.test(raw)) return null;

	let pos = 0;
	const len = raw.length;
	let output = "";
	let rootSvgFound = false;

	while (pos < len) {
		const nextLt = raw.indexOf("<", pos);
		if (nextLt === -1) {
			output += escapeText(raw.slice(pos));
			break;
		}

		output += escapeText(raw.slice(pos, nextLt));
		pos = nextLt;

		if (raw.startsWith("<!--", pos)) {
			const end = raw.indexOf("-->", pos + 4);
			if (end === -1) return null;
			pos = end + 3;
			continue;
		}

		if (raw.startsWith("<![CDATA[", pos)) {
			const end = raw.indexOf("]]>", pos + 9);
			if (end === -1) return null;
			output += raw.slice(pos, end + 3);
			pos = end + 3;
			continue;
		}

		if (raw.startsWith("<?", pos)) {
			const end = raw.indexOf("?>", pos + 2);
			if (end === -1) return null;
			pos = end + 2;
			continue;
		}

		if (raw.startsWith("<!DOCTYPE", pos)) {
			let end = pos + 9;
			let depth = 0;
			while (end < len) {
				if (raw[end] === "[") return null;
				if (raw[end] === ">" && depth === 0) break;
				end++;
			}
			if (end >= len) return null;
			pos = end + 1;
			continue;
		}

		if (raw.startsWith("</", pos)) {
			const end = raw.indexOf(">", pos + 2);
			if (end === -1) return null;
			const tagContent = raw.slice(pos + 2, end).trim();
			const lowerTag = tagContent.toLowerCase();
			const baseTag = lowerTag.includes(":") ? lowerTag.split(":").pop()! : lowerTag;
			if (BLOCKED_TAGS.has(baseTag)) return null;
			output += `</${tagContent}>`;
			pos = end + 1;
			continue;
		}

		let endPos = pos + 1;
		let quote: string | null = null;
		while (endPos < len) {
			const char = raw[endPos];
			if (quote !== null) {
				if (char === quote) quote = null;
			} else if (char === '"' || char === "'") {
				quote = char;
			} else if (char === ">") break;
			endPos++;
		}
		if (endPos >= len || quote !== null) return null;

		const tagSlice = raw.slice(pos + 1, endPos);
		const isSelfClosing = tagSlice.endsWith("/");
		const innerContent = (isSelfClosing ? tagSlice.slice(0, -1) : tagSlice).trim();

		const nameMatch = innerContent.match(/^([a-zA-Z_:][\w.:-]*)/);
		if (!nameMatch) return null;

		const tagName = nameMatch[1]!;
		const lowerTagName = tagName.toLowerCase();
		const baseTagName = lowerTagName.includes(":") ? lowerTagName.split(":").pop()! : lowerTagName;

		if (BLOCKED_TAGS.has(baseTagName)) return null;
		if (baseTagName === "svg") rootSvgFound = true;

		if (baseTagName === "style") {
			const closeStyleRegex = /<\/(?:[\w.:-]+:)?style\s*>/i;
			const rest = raw.slice(endPos + 1);
			const closeMatch = rest.match(closeStyleRegex);
			if (!closeMatch || closeMatch.index === undefined) return null;

			const styleBody = rest.slice(0, closeMatch.index);
			const cleanedCss = sanitizeCss(decodeEntities(styleBody));
			if (cleanedCss === null) return null;

			output += `<${tagName}>${cleanedCss}</${tagName}>`;
			pos = endPos + 1 + closeMatch.index + closeMatch[0].length;
			continue;
		}

		const attrString = innerContent.slice(tagName.length);
		let attrPos = 0;
		const attrLen = attrString.length;
		let serializedAttrs = "";

		while (attrPos < attrLen) {
			while (attrPos < attrLen && /\s/.test(attrString[attrPos]!)) attrPos++;
			if (attrPos >= attrLen) break;

			const nameStart = attrPos;
			while (attrPos < attrLen && !/[\s=>/]/.test(attrString[attrPos]!)) attrPos++;
			const attrName = attrString.slice(nameStart, attrPos);
			if (!attrName || !/^[a-zA-Z_:][\w.:-]*$/.test(attrName)) return null;

			while (attrPos < attrLen && /\s/.test(attrString[attrPos]!)) attrPos++;
			if (attrPos >= attrLen || attrString[attrPos] !== "=") return null;
			attrPos++;

			while (attrPos < attrLen && /\s/.test(attrString[attrPos]!)) attrPos++;
			if (attrPos >= attrLen) return null;

			const valQuote = attrString[attrPos];
			if (valQuote !== '"' && valQuote !== "'") return null;
			attrPos++;

			const valStart = attrPos;
			while (attrPos < attrLen && attrString[attrPos] !== valQuote) attrPos++;
			if (attrPos >= attrLen) return null;
			const rawVal = attrString.slice(valStart, attrPos);
			attrPos++;

			const lowerAttrName = attrName.toLowerCase();
			const baseAttrName = lowerAttrName.includes(":") ? lowerAttrName.split(":").pop()! : lowerAttrName;

			if (baseAttrName.startsWith("on") || lowerAttrName.startsWith("on")) return null;

			if (lowerAttrName === "xml:base" || baseAttrName === "base") return null;

			if (baseAttrName === "href" || baseAttrName === "src") {
				const decodedHref = decodeEntities(rawVal).trim();
				if (!LOCAL_REFERENCE.test(decodedHref)) return null;
				serializedAttrs += ` ${attrName}="#${decodedHref.slice(1)}"`;
				continue;
			}

			if (baseAttrName === "style") {
				const cleanedStyle = sanitizeCss(decodeEntities(rawVal));
				if (cleanedStyle === null) return null;
				serializedAttrs += ` style="${escapeXmlAttr(cleanedStyle)}"`;
				continue;
			}

			const decodedVal = decodeEntities(rawVal);
			if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(decodedVal)) return null;
			serializedAttrs += ` ${attrName}="${escapeXmlAttr(decodedVal)}"`;
		}

		output += `<${tagName}${serializedAttrs}${isSelfClosing ? " />" : ">"}`;
		pos = endPos + 1;
	}

	if (!rootSvgFound) return null;
	return output;
}
