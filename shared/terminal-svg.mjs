import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import * as css from "css-tree";
import { compile } from "css-select";
import { calculate } from "specificity";
import Color from "color";
import { FIGURE_FONT } from "./figure-font.mjs";
import { FIGURE_CORNERS, STROKE_BAND } from "./figure-rules.mjs";
import { FIGURE_BUDGET } from "./figure-sizing.mjs";
import { UNTITLED_FIGURE } from "./figure-presentation.mjs";

const NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const MAX_BYTES = FIGURE_BUDGET.svgBytes;

const TAGS = new Set(
	"svg g a defs symbol use title desc switch path rect line polyline polygon circle ellipse text tspan textPath clipPath mask linearGradient radialGradient stop pattern marker".split(" "),
);
const STRIPPED_TAGS = new Set(
	"filter metadata animate animateTransform animateMotion set script foreignObject image iframe object embed applet audio video link meta base form input button textarea select cursor font-face".split(" "),
);
const PROPERTIES = new Set(
	"fill stroke color fill-opacity stroke-opacity opacity stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit fill-rule clip-rule clip-path mask marker-start marker-mid marker-end display visibility font font-size font-family font-weight font-style text-anchor dominant-baseline alignment-baseline baseline-shift text-decoration letter-spacing word-spacing stop-color stop-opacity rx ry paint-order vector-effect transform transform-origin x y width height cx cy r d".split(" "),
);
const INHERITED = new Set(
	"fill stroke color fill-opacity stroke-opacity stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit fill-rule clip-rule marker-start marker-mid marker-end visibility font-size font-family font-weight font-style text-anchor dominant-baseline text-decoration letter-spacing word-spacing".split(" "),
);
const DEFAULTS = { fill: "black", stroke: "none", color: "black", "font-size": "16", "font-family": FIGURE_FONT };

const HTML_ENTITIES = {
	nbsp: "#160",
	mdash: "#8212",
	ndash: "#8211",
	rarr: "#8594",
	larr: "#8592",
	uarr: "#8593",
	darr: "#8595",
	harr: "#8596",
	times: "#215",
	divide: "#247",
	plusmn: "#177",
	deg: "#176",
	bull: "#8226",
	middot: "#183",
	hellip: "#8230",
	copy: "#169",
	reg: "#174",
	trade: "#8482",
	le: "#8804",
	ge: "#8805",
	ne: "#8800",
	approx: "#8776",
	infin: "#8734",
	mu: "#956",
	pi: "#960",
	Delta: "#916",
	Sigma: "#931",
	check: "#10003",
	cross: "#10007",
};

const children = node => Array.from(node.childNodes ?? []);
const descendants = (root, name) => Array.from(root.getElementsByTagName("*")).filter(element => element.localName === name);

const adapter = {
	isTag: node => node.nodeType === 1,
	getAttributeValue: (node, name) => (node.hasAttribute(name) ? node.getAttribute(name) : undefined),
	getChildren: children,
	getName: node => node.localName,
	getParent: node => node.parentNode,
	getSiblings: node => children(node.parentNode),
	getText: node => node.textContent ?? "",
	hasAttrib: (node, name) => node.hasAttribute(name),
	removeSubsets: nodes => nodes.filter((node, i) => nodes.indexOf(node) === i && !nodes.some(other => other !== node && contains(other, node))),
};

function contains(parent, node) {
	for (let at = node.parentNode; at; at = at.parentNode) if (at === parent) return true;
	return false;
}

function preprocessSvgSource(raw) {
	if (typeof raw !== "string") throw new Error("Invalid SVG document.");
	if (Buffer.byteLength(raw) > MAX_BYTES || raw.includes("\0") || /<!ENTITY/i.test(raw)) {
		throw new Error("Invalid SVG document.");
	}
	let text = raw.trim();
	// Strip XML declaration and simple DOCTYPE (reject internal subset)
	text = text.replace(/^\uFEFF/, "");
	text = text.replace(/<\?xml\b[\s\S]*?\?>/gi, "").trim();
	if (/<!DOCTYPE\b[^>]*\[/i.test(text)) throw new Error("Invalid SVG document.");
	text = text.replace(/<!DOCTYPE\b[^>]*>/gi, "").trim();

	// Extract <svg ...>...</svg> if wrapped in harmless leading/trailing comments or text
	const startIdx = text.search(/<svg(?:\s|>|\/)/i);
	if (startIdx < 0) throw new Error("Expected an SVG root element.");
	const endMatch = text.match(/<\/svg\s*>/gi);
	if (endMatch) {
		const lastClose = text.toLowerCase().lastIndexOf("</svg");
		const closeGt = text.indexOf(">", lastClose);
		if (closeGt > startIdx) text = text.slice(startIdx, closeGt + 1);
	} else {
		text = text.slice(startIdx);
	}

	// Replace common HTML named entities and escape bare '&' outside CDATA
	text = text.replace(/(<!\[CDATA\[[\s\S]*?\]\]>)|&([a-zA-Z]+);|&(?!(?:amp|lt|gt|quot|apos);|#\d+;|#x[\da-fA-F]+;)/g, (match, cdata, entity) => {
		if (cdata) return cdata;
		if (entity) {
			if (/^(?:amp|lt|gt|quot|apos)$/.test(entity)) return match;
			const mapped = HTML_ENTITIES[entity];
			return mapped ? `&${mapped};` : `&amp;${entity};`;
		}
		return "&amp;";
	});

	// Auto-inject missing xmlns or xmlns:xlink on opening <svg> tag
	text = text.replace(/^<svg\b([^>]*)>/i, (full, attrs) => {
		let next = attrs;
		if (!/\bxmlns\s*=/i.test(next)) next += ` xmlns="${NS}"`;
		if (/\bxlink:/i.test(text) && !/\bxmlns:xlink\s*=/i.test(next)) next += ` xmlns:xlink="${XLINK_NS}"`;
		return `<svg${next}>`;
	});

	return text;
}

function declarations(source) {
	try {
		const ast = css.parse(source, { context: "declarationList", parseCustomProperty: true });
		const result = [];
		ast.children.forEach(node => {
			if (node.type === "Declaration") {
				result.push({
					name: node.property.startsWith("--") ? node.property : node.property.toLowerCase(),
					value: css.generate(node.value),
					important: Number(node.important),
				});
			}
		});
		return result;
	} catch {
		return [];
	}
}

function resolve(value, variables, active = new Set()) {
	if (!/var\(/i.test(value)) return value;
	if (active.size >= 32) return "";
	try {
		const ast = css.parse(value, { context: "value" });
		css.walk(ast, {
			visit: "Function",
			enter(node, item, list) {
				if (node.name.toLowerCase() !== "var") return;
				const parts = node.children.toArray();
				const comma = parts.findIndex(part => part.type === "Operator" && part.value === ",");
				const name = parts[0]?.type === "Identifier" ? parts[0].name : "";
				const fallback = comma < 0 ? "" : parts.slice(comma + 1).map(part => css.generate(part)).join(" ");
				let replacement = "";
				if (variables.has(name) && !active.has(name)) {
					const next = new Set(active);
					next.add(name);
					replacement = resolve(variables.get(name), variables, next);
				}
				if (!replacement) replacement = resolve(fallback, variables, active);
				if (!list || !item) return css.walk.skip;
				list.replace(item, css.parse(replacement, { context: "value" }).children);
				return css.walk.skip;
			},
		});
		return css.generate(ast);
	} catch {
		return value;
	}
}

function mediaMatches(prelude, themeIsDark) {
	const text = prelude.toLowerCase();
	if (/prefers-color-scheme\s*:\s*dark/.test(text)) return themeIsDark;
	if (/prefers-color-scheme\s*:\s*light/.test(text)) return !themeIsDark;
	if (/\bprint\b/.test(text)) return false;
	return true;
}

function collectCssRules(nodeList, rules, themeIsDark) {
	nodeList.forEach(rule => {
		if (rules.length >= 2048) return;
		if (rule.type === "Atrule") {
			const name = rule.name?.toLowerCase();
			if (name === "media" && rule.block?.children && mediaMatches(rule.prelude ? css.generate(rule.prelude) : "", themeIsDark)) {
				collectCssRules(rule.block.children, rules, themeIsDark);
			}
			return;
		}
		if (rule.type !== "Rule" || rule.prelude?.type !== "SelectorList" || !rule.block) return;
		const entries = declarations(css.generate(rule.block).slice(1, -1));
		if (!entries.length) return;
		rule.prelude.children.forEach(selector => {
			if (rules.length >= 2048) return;
			const source = css.generate(selector).trim();
			if (!source || /:(?:hover|focus|active|visited|before|after)\b/i.test(source)) return;
			try {
				const { A, B, C } = calculate(source);
				rules.push({
					matches: compile(source, { adapter, xmlMode: true, relativeSelector: false }),
					weight: [0, A, B, C],
					entries,
				});
			} catch {
				// Skip unsupported CSS selectors gracefully
			}
		});
	});
}

function rulesFor(root, themeIsDark) {
	const rules = [];
	for (const element of descendants(root, "style")) {
		try {
			const ast = css.parse(element.textContent ?? "", { parseCustomProperty: true });
			if (ast.children) collectCssRules(ast.children, rules, themeIsDark);
		} catch {
			// Skip malformed style blocks rather than failing the diagram
		}
	}
	return rules;
}

const higher = (a, b) => {
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
	return true;
};

function cascade(element, rules) {
	const values = new Map();
	const put = (entry, weight) => {
		const rank = [entry.important, ...weight];
		if (!values.has(entry.name) || higher(rank, values.get(entry.name).rank)) values.set(entry.name, { value: entry.value, rank });
	};
	for (const attr of Array.from(element.attributes)) {
		if (PROPERTIES.has(attr.name)) put({ name: attr.name, value: attr.value, important: 0 }, [0, 0, 0, 0]);
	}
	for (const rule of rules) {
		try {
			if (rule.matches(element)) for (const entry of rule.entries) put(entry, rule.weight);
		} catch {
			// Skip selector evaluation error
		}
	}
	if (element.hasAttribute("style")) {
		for (const entry of declarations(element.getAttribute("style"))) put(entry, [1, 0, 0, 0]);
	}
	return new Map([...values].map(([name, entry]) => [name, entry.value]));
}

function pixels(value, parent = 16) {
	if (typeof value !== "string") return undefined;
	const match = /^([+\-]?(?:\d*\.)?\d+)(px|pt|em|rem|%)?$/i.exec(value.trim());
	if (!match) return undefined;
	const n = Number(match[1]);
	const unit = match[2]?.toLowerCase();
	return n * (unit === "pt" ? 4 / 3 : unit === "em" ? parent : unit === "rem" ? 16 : unit === "%" ? parent / 100 : 1);
}

function transform(value, fontSize = 16) {
	const trimmed = value.trim();
	if (!trimmed || trimmed === "none") return "matrix(1 0 0 1 0 0)";
	try {
		const ast = css.parse(trimmed, { context: "value" });
		const ops = [];
		for (const node of ast.children.toArray()) {
			if (node.type !== "Function") continue;
			const name = node.name.toLowerCase();
			const args = node.children
				.toArray()
				.filter(part => part.type !== "Operator" || part.value !== ",")
				.map(part => {
					if (part.type === "Number") return Number(part.value);
					if (part.type !== "Dimension") return NaN;
					const unit = part.unit.toLowerCase();
					const n = Number(part.value);
					if (unit === "px") return n;
					if (unit === "pt") return (n * 4) / 3;
					if (unit === "em") return n * fontSize;
					if (unit === "rem") return n * 16;
					if (name === "rotate" || name.startsWith("skew")) {
						if (unit === "deg") return n;
						if (unit === "rad") return (n * 180) / Math.PI;
						if (unit === "turn") return n * 360;
						if (unit === "grad") return n * 0.9;
					}
					return NaN;
				});
			if (!args.length || !args.every(Number.isFinite)) continue;
			if (name === "translatex" && args.length === 1) { ops.push(`translate(${args[0]} 0)`); continue; }
			if (name === "translatey" && args.length === 1) { ops.push(`translate(0 ${args[0]})`); continue; }
			if (name === "scalex" && args.length === 1) { ops.push(`scale(${args[0]} 1)`); continue; }
			if (name === "scaley" && args.length === 1) { ops.push(`scale(1 ${args[0]})`); continue; }
			const counts = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewx: [1], skewy: [1] };
			if (!counts[name]?.includes(args.length)) continue;
			const canonical = name === "skewx" ? "skewX" : name === "skewy" ? "skewY" : name;
			ops.push(`${canonical}(${args.join(" ")})`);
		}
		return ops.length ? ops.join(" ") : "matrix(1 0 0 1 0 0)";
	} catch {
		return "matrix(1 0 0 1 0 0)";
	}
}

function normalizeCssColorString(value) {
	const text = value.trim();
	// CSS Color 4 space-separated hsl(h s l / a) or hsla(...)
	const hslSpace = /^hsla?\(\s*([+\-]?(?:\d*\.)?\d+)(?:deg)?\s+([+\-]?(?:\d*\.)?\d+%)\s+([+\-]?(?:\d*\.)?\d+%)(?:\s*\/\s*([+\-]?(?:\d*\.)?\d+%?))?\s*\)$/i.exec(text);
	if (hslSpace) {
		const alpha = hslSpace[4]
			? hslSpace[4].endsWith("%") ? Number.parseFloat(hslSpace[4]) / 100 : Number(hslSpace[4])
			: 1;
		return `hsla(${hslSpace[1]}, ${hslSpace[2]}, ${hslSpace[3]}, ${Math.max(0, Math.min(1, alpha))})`;
	}
	// CSS Color 4 space-separated rgb(r g b / a) with percentage alpha
	const rgbSpace = /^rgba?\(\s*([+\-]?(?:\d*\.)?\d+%?)\s+([+\-]?(?:\d*\.)?\d+%?)\s+([+\-]?(?:\d*\.)?\d+%?)\s*\/\s*([+\-]?(?:\d*\.)?\d+%?)\s*\)$/i.exec(text);
	if (rgbSpace) {
		const alpha = rgbSpace[4].endsWith("%") ? Number.parseFloat(rgbSpace[4]) / 100 : Number(rgbSpace[4]);
		return `rgba(${rgbSpace[1]}, ${rgbSpace[2]}, ${rgbSpace[3]}, ${Math.max(0, Math.min(1, alpha))})`;
	}
	return text;
}

function concreteColor(value) {
	if (typeof value !== "string" || !value.trim()) return undefined;
	try {
		return Color(normalizeCssColorString(value));
	} catch {
		return undefined;
	}
}

function isNeutralColor(color) {
	const [r, g, b] = color.rgb().array();
	const chroma = Math.max(r, g, b) - Math.min(r, g, b);
	const sat = color.saturationl();
	const lum = color.lightness();
	if (chroma < 8 || sat < 18) return true;
	if (lum >= 84 && sat >= 55 && chroma >= 10) return false;
	if (lum <= 24 && sat >= 45 && chroma >= 36) return false;
	if (chroma < 30 || sat < 34) return true;
	if (lum < 22 && sat < 45) return true;
	if (lum > 90 && sat < 55) return true;
	return false;
}

function isTintedFill(color, sourceIsDark) {
	const alpha = color.alpha();
	if (alpha < 0.35) return true;
	const lum = color.lightness();
	return sourceIsDark ? lum <= 28 : lum >= 78;
}

function relativeLuminance(color) {
	const [r, g, b] = color.rgb().array().map(channel => {
		const v = channel / 255;
		return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
	const la = relativeLuminance(a);
	const lb = relativeLuminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mixHex(baseHex, tintHex, weight) {
	return Color(baseHex).mix(Color(tintHex), Math.max(0, Math.min(1, weight))).hex();
}

function ensureReadableTextColor(color, background, themeFg, themeBg, minContrast = 4.5) {
	if (contrastRatio(color, background) >= minContrast) return color;
	const bgIsDark = relativeLuminance(background) < 0.25;
	if (color.saturationl() >= 18) {
		const [h, s, l] = color.hsl().array();
		for (const delta of [8, 16, 24, 34, 44]) {
			const nextL = bgIsDark ? Math.min(92, l + delta) : Math.max(14, l - delta);
			const adjusted = Color.hsl(h, Math.min(100, s), nextL);
			if (contrastRatio(adjusted, background) >= minContrast) return adjusted;
		}
	}
	const candidates = [themeFg, themeBg, Color("#ffffff"), Color("#111111")];
	let best = candidates[0];
	let bestRatio = contrastRatio(best, background);
	for (const candidate of candidates.slice(1)) {
		const ratio = contrastRatio(candidate, background);
		if (ratio > bestRatio && (bestRatio < minContrast || candidate === themeBg)) {
			best = candidate;
			bestRatio = ratio;
		}
	}
	return best;
}

function hueFamily(hue) {
	const normalized = ((hue % 360) + 360) % 360;
	if (normalized >= 335 || normalized <= 18) return "red";
	if (normalized <= 68) return "amber";
	if (normalized <= 165) return "green";
	if (normalized <= 205) return "cyan";
	if (normalized <= 255) return "blue";
	return "violet";
}

function themeVariables(palette) {
	const values = new Map(Object.entries({
		bg: palette.bg, fg: palette.fg, muted: palette.muted, line: palette.edge ?? palette.accent,
		surface: palette.surface, "surface-alt": palette.panel, border: palette.border,
		accent: palette.accent, critical: palette.error, error: palette.error,
		font: FIGURE_FONT, "font-mono": FIGURE_FONT, radius: `${FIGURE_CORNERS.radius}px`,
		"title-weight": "bold", "heading-weight": "bold", "bold-weight": "bold",
	}).map(([key, value]) => [`--pele-${key}`, value]));
	for (let i = 1; i <= 8; i++) values.set(`--pele-series-${i}`, palette[`c${(i - 1) % 6 + 1}`]);
	return values;
}

function parseSimpleTranslate(element) {
	let tx = 0;
	let ty = 0;
	for (let at = element; at?.nodeType === 1; at = at.parentNode) {
		const tr = at.getAttribute("transform");
		if (!tr) continue;
		const match = /^\s*translate\(\s*([+\-]?(?:\d*\.)?\d+)(?:[\s,]+([+\-]?(?:\d*\.)?\d+))?\s*\)\s*$/.exec(tr);
		if (!match) return undefined;
		tx += Number(match[1]);
		ty += Number(match[2] ?? 0);
	}
	return { tx, ty };
}

function estimateGeometryBounds(root) {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	const include = (x, y) => {
		if (Number.isFinite(x) && Number.isFinite(y)) {
			if (x < minX) minX = x;
			if (y < minY) minY = y;
			if (x > maxX) maxX = x;
			if (y > maxY) maxY = y;
		}
	};
	const numAttr = (el, name, fallback = 0) => {
		const v = Number.parseFloat(el.getAttribute(name) ?? "");
		return Number.isFinite(v) ? v : fallback;
	};
	for (const el of Array.from(root.getElementsByTagName("*"))) {
		const tag = el.localName;
		if (tag === "rect") {
			const x = numAttr(el, "x"), y = numAttr(el, "y"), w = numAttr(el, "width"), h = numAttr(el, "height");
			if (w > 0 && h > 0) { include(x, y); include(x + w, y + h); }
		} else if (tag === "circle") {
			const cx = numAttr(el, "cx"), cy = numAttr(el, "cy"), r = numAttr(el, "r");
			if (r > 0) { include(cx - r, cy - r); include(cx + r, cy + r); }
		} else if (tag === "ellipse") {
			const cx = numAttr(el, "cx"), cy = numAttr(el, "cy"), rx = numAttr(el, "rx"), ry = numAttr(el, "ry");
			if (rx > 0 && ry > 0) { include(cx - rx, cy - ry); include(cx + rx, cy + ry); }
		} else if (tag === "line") {
			include(numAttr(el, "x1"), numAttr(el, "y1"));
			include(numAttr(el, "x2"), numAttr(el, "y2"));
		} else if (tag === "polyline" || tag === "polygon") {
			const nums = (el.getAttribute("points") ?? "").trim().split(/[\s,]+/).map(Number);
			for (let i = 0; i + 1 < nums.length; i += 2) include(nums[i], nums[i + 1]);
		} else if (tag === "text") {
			const x = numAttr(el, "x"), y = numAttr(el, "y");
			include(x, y - 16);
			include(x + Math.max(20, (el.textContent?.trim().length ?? 0) * 9), y + 4);
		}
	}
	if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return undefined;
	const pad = 16;
	return [Math.floor(minX - pad), Math.floor(minY - pad), Math.ceil(maxX - minX + pad * 2), Math.ceil(maxY - minY + pad * 2)];
}

function inferBodyTextEm(records) {
	const samples = [];
	for (const record of records) {
		if (record.tag !== "text") continue;
		const len = (record.element.textContent ?? "").trim().length;
		if (!len) continue;
		samples.push({ size: record.size, weight: Math.min(len, 40) });
	}
	if (!samples.length) return undefined;
	samples.sort((a, b) => a.size - b.size);
	const total = samples.reduce((sum, item) => sum + item.weight, 0);
	let acc = 0;
	for (const item of samples) {
		acc += item.weight;
		if (acc >= total / 2) return Math.max(8, Math.min(48, item.size));
	}
	return Math.max(8, Math.min(48, samples[0].size));
}

function polishPeleDiagram(doc, root, palette, em) {
	const classList = element => (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
	const isClass = (element, name) => classList(element).includes(name);
	const makeEl = (tag, attrs) => {
		const node = doc.createElementNS(NS, tag);
		for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
		return node;
	};
	const numAttr = (element, name) => {
		const value = Number.parseFloat(element.getAttribute(name) ?? "");
		return Number.isFinite(value) ? value : undefined;
	};

	const baseStroke = Math.max(1, Number((em / 14).toFixed(2)));
	const hairline = Number((baseStroke * 0.85).toFixed(2));
	const accentStroke = Number((baseStroke * 1.15).toFixed(2));
	const accentSurface = palette.accentSurface ?? mixHex(palette.bg, palette.accent, 0.12);
	const accentBorder = palette.accentBorder ?? palette.accent;
	const borderStrong = palette.borderStrong ?? palette.border;
	const replyStroke = palette.borderStrong ?? palette.muted;

	const dashedMessageIds = new Set();
	for (const element of Array.from(root.getElementsByTagName("*"))) {
		if (element.localName === "g" && isClass(element, "pele-message")) {
			const paths = children(element).filter(child => child.nodeType === 1 && child.localName === "path");
			const dashed = paths.some(path => !isClass(path, "pele-marker") && path.hasAttribute("stroke-dasharray") && path.getAttribute("stroke-dasharray") !== "none");
			if (dashed) {
				const id = element.getAttribute("data-id");
				if (id) dashedMessageIds.add(id);
				for (const path of paths) {
					if (isClass(path, "pele-marker")) path.setAttribute("fill", replyStroke);
					else path.setAttribute("stroke", replyStroke);
				}
			}
		}
	}

	for (const element of Array.from(root.getElementsByTagName("*"))) {
		const tag = element.localName;

		if (tag === "path" && isClass(element, "pele-lifeline")) {
			element.setAttribute("stroke", palette.rule);
			element.setAttribute("stroke-dasharray", "4 4");
			element.setAttribute("stroke-width", String(hairline));
			continue;
		}

		if (tag === "rect" && isClass(element, "pele-activation")) {
			element.setAttribute("fill", accentSurface);
			element.setAttribute("stroke", accentBorder);
			element.setAttribute("stroke-width", String(baseStroke));
			continue;
		}

		if (tag !== "g") continue;

		if (isClass(element, "pele-cluster")) {
			const rect = children(element).find(child => child.nodeType === 1 && child.localName === "rect");
			if (rect) {
				rect.setAttribute("fill", palette.panel);
				rect.setAttribute("fill-opacity", "0.75");
				rect.setAttribute("stroke", palette.rule);
				rect.setAttribute("stroke-dasharray", "4 3");
				rect.setAttribute("stroke-width", String(baseStroke));
			}
			for (const text of children(element).filter(child => child.nodeType === 1 && child.localName === "text")) {
				text.setAttribute("fill", palette.muted);
				text.setAttribute("font-weight", "bold");
			}
		} else if (isClass(element, "pele-shape-diam")) {
			const poly = children(element).find(child => child.nodeType === 1 && child.localName === "polygon");
			if (poly) {
				poly.setAttribute("fill", accentSurface);
				poly.setAttribute("stroke", accentBorder);
				poly.setAttribute("stroke-width", String(accentStroke));
			}
		} else if (isClass(element, "pele-shape-stadium")) {
			const rect = children(element).find(child => child.nodeType === 1 && child.localName === "rect");
			if (rect) {
				rect.setAttribute("fill", accentSurface);
				rect.setAttribute("stroke", accentBorder);
				rect.setAttribute("stroke-width", String(accentStroke));
				const x = numAttr(rect, "x");
				const y = numAttr(rect, "y");
				const w = numAttr(rect, "width");
				const h = numAttr(rect, "height");
				if (x !== undefined && y !== undefined && w && h && w >= 16) {
					const capW = Math.max(2, Number((em * 0.16).toFixed(2)));
					const leftCap = makeEl("rect", { x, y, width: capW, height: h, fill: palette.accent, stroke: "none" });
					const rightCap = makeEl("rect", { x: x + w - capW, y, width: capW, height: h, fill: palette.accent, stroke: "none" });
					const nextSibling = rect.nextSibling;
					element.insertBefore(leftCap, nextSibling);
					element.insertBefore(rightCap, nextSibling);
				}
			}
		} else if (isClass(element, "pele-shape-cyl")) {
			const paths = children(element).filter(child => child.nodeType === 1 && child.localName === "path");
			if (paths[0]) {
				paths[0].setAttribute("fill", palette.surface);
				paths[0].setAttribute("stroke", borderStrong);
				paths[0].setAttribute("stroke-width", String(baseStroke));
			}
			if (paths[1]) {
				paths[1].setAttribute("stroke", accentBorder);
				paths[1].setAttribute("stroke-width", String(baseStroke));
			}
		} else if (isClass(element, "pele-actor")) {
			const isFooter = isClass(element, "pele-actor-footer");
			const rect = children(element).find(child => child.nodeType === 1 && child.localName === "rect");
			const texts = children(element).filter(child => child.nodeType === 1 && child.localName === "text");
			if (rect) {
				rect.setAttribute("fill", isFooter ? palette.panel : palette.surface);
				rect.setAttribute("stroke", isFooter ? palette.rule : borderStrong);
				rect.setAttribute("stroke-width", String(baseStroke));
				if (!isFooter) {
					const x = numAttr(rect, "x");
					const y = numAttr(rect, "y");
					const w = numAttr(rect, "width");
					const h = numAttr(rect, "height");
					if (x !== undefined && y !== undefined && w && h && h >= 12) {
						const barH = Math.max(2, Number((em * 0.16).toFixed(2)));
						const topBar = makeEl("rect", { x, y, width: w, height: barH, fill: palette.accent, stroke: "none" });
						element.insertBefore(topBar, rect.nextSibling);
					}
				}
			}
			for (const text of texts) {
				text.setAttribute("fill", isFooter ? palette.muted : palette.fg);
				if (!isFooter) text.setAttribute("font-weight", "bold");
			}
		} else if (isClass(element, "pele-class") || isClass(element, "pele-entity")) {
			const rect = children(element).find(child => child.nodeType === 1 && child.localName === "rect");
			const dividers = children(element).filter(child => child.nodeType === 1 && (child.localName === "line" || child.localName === "path") && isClass(child, "pele-divider"));
			if (rect) {
				rect.setAttribute("fill", palette.surface);
				rect.setAttribute("stroke", borderStrong);
				rect.setAttribute("stroke-width", String(baseStroke));
				const x = numAttr(rect, "x");
				const y = numAttr(rect, "y");
				const w = numAttr(rect, "width");
				const firstDivider = dividers[0];
				let dividerY = firstDivider ? numAttr(firstDivider, "y1") : undefined;
				if (dividerY === undefined && firstDivider) {
					const match = /^M\s*[+\-]?(?:\d*\.)?\d+[\s,]+([+\-]?(?:\d*\.)?\d+)/i.exec(firstDivider.getAttribute("d") ?? "");
					if (match) dividerY = Number(match[1]);
				}
				if (x !== undefined && y !== undefined && w && dividerY !== undefined && dividerY > y) {
					const headerBg = makeEl("rect", {
						x: x + baseStroke / 2,
						y: y + baseStroke / 2,
						width: Math.max(0, w - baseStroke),
						height: Math.max(0, dividerY - y - baseStroke / 2),
						fill: accentSurface,
						stroke: "none",
					});
					element.insertBefore(headerBg, rect.nextSibling);
					const barH = Math.max(2, Number((em * 0.14).toFixed(2)));
					const topBar = makeEl("rect", { x, y, width: w, height: barH, fill: palette.accent, stroke: "none" });
					element.insertBefore(topBar, headerBg.nextSibling);
				}
			}
			for (const divider of dividers) {
				divider.setAttribute("stroke", palette.rule);
				divider.setAttribute("stroke-width", String(hairline));
			}
			const label = children(element).find(child => child.nodeType === 1 && child.localName === "text" && isClass(child, "pele-label"));
			if (label) {
				label.setAttribute("fill", palette.fg);
				label.setAttribute("font-weight", "bold");
			}
			for (const member of descendants(element, "text").filter(t => isClass(t, "pele-member"))) {
				member.setAttribute("fill", palette.muted);
			}
		} else if (isClass(element, "pele-state-start") || isClass(element, "pele-state-end")) {
			const circles = children(element).filter(child => child.nodeType === 1 && child.localName === "circle");
			if (isClass(element, "pele-state-start") && circles[0]) {
				circles[0].setAttribute("fill", palette.accent);
			} else if (isClass(element, "pele-state-end")) {
				if (circles[0]) {
					circles[0].setAttribute("fill", palette.bg);
					circles[0].setAttribute("stroke", palette.accent);
					circles[0].setAttribute("stroke-width", String(accentStroke));
				}
				if (circles[1]) circles[1].setAttribute("fill", palette.accent);
			}
		} else if (isClass(element, "pele-edge-label")) {
			const id = element.getAttribute("data-id");
			const isReply = id ? dashedMessageIds.has(id) : false;
			const rect = children(element).find(child => child.nodeType === 1 && child.localName === "rect");
			if (rect) {
				const x = numAttr(rect, "x");
				const y = numAttr(rect, "y");
				const w = numAttr(rect, "width");
				const h = numAttr(rect, "height");
				if (x !== undefined && y !== undefined && w && h) {
					const padX = 4;
					const padY = 1.5;
					rect.setAttribute("x", String(x - padX));
					rect.setAttribute("y", String(y - padY));
					rect.setAttribute("width", String(w + padX * 2));
					rect.setAttribute("height", String(h + padY * 2));
				}
				rect.setAttribute("fill", palette.bg);
				rect.setAttribute("stroke", palette.rule);
				rect.setAttribute("stroke-width", String(hairline));
			}
			for (const text of children(element).filter(child => child.nodeType === 1 && child.localName === "text")) {
				text.setAttribute("fill", isReply ? palette.muted : palette.fg);
			}
		}
	}
}

export function terminalSvg(source, palette, options = {}) {
	const cleanedSource = preprocessSvgSource(source);
	const doc = new DOMParser({
		onError: (level, message) => {
			if (level === "fatalError") throw new Error(`Malformed SVG XML: ${message}`);
		},
	}).parseFromString(cleanedSource, "image/svg+xml");
	const root = doc.documentElement;
	if (root?.localName !== "svg" || (root.namespaceURI && root.namespaceURI !== NS)) {
		throw new Error("Expected an SVG root element.");
	}
	if (!root.namespaceURI) root.setAttribute("xmlns", NS);
	if (children(doc).some(node => node.nodeType === 1 && node !== root)) {
		throw new Error("SVG must have one root element.");
	}

	const themeBg = concreteColor(palette.bg) ?? Color("#111111");
	const themeFg = concreteColor(palette.fg) ?? Color("#e5e7eb");
	const themeIsDark = themeBg.isDark();

	const rules = rulesFor(root, themeIsDark);
	const locked = themeVariables(palette);
	const records = [];
	const decorations = [];

	const visit = (element, parent, depth) => {
		if (depth > 64 || records.length >= 8192) throw new Error("SVG exceeds the element budget.");
		const tag = element.localName;
		if (element.namespaceURI && element.namespaceURI !== NS) {
			decorations.push(element);
			return;
		}
		if (STRIPPED_TAGS.has(tag)) {
			decorations.push(element);
			return;
		}
		if (tag === "style") return;
		if (!TAGS.has(tag)) {
			decorations.push(element);
			return;
		}
		for (const attr of Array.from(element.attributes)) {
			if (/^on/i.test(attr.localName) || attr.name === "xml:base") {
				element.removeAttribute(attr.name);
				continue;
			}
			if (attr.name.startsWith("xmlns:") && attr.name !== "xmlns:xlink") {
				element.removeAttribute(attr.name);
				continue;
			}
			if (/^(href|src)$/i.test(attr.localName) && !/^#[\p{L}\p{N}_.:-]+$/u.test(attr.value.trim())) {
				element.removeAttribute(attr.name);
			}
		}

		const own = cascade(element, rules);
		const variables = new Map(parent?.variables ?? []);
		for (const [name, value] of own) if (name.startsWith("--")) variables.set(name, value);
		for (const [name, value] of locked) variables.set(name, value);
		for (const [name] of own) if (name.startsWith("--") && !locked.has(name)) variables.set(name, resolve(variables.get(name), variables));

		const computed = new Map(Object.entries(DEFAULTS));
		if (parent) for (const name of INHERITED) if (parent.computed.has(name)) computed.set(name, parent.computed.get(name));
		for (const [name, value] of own) {
			if (!PROPERTIES.has(name)) continue;
			const resolved = resolve(value, variables).trim();
			const keyword = resolved.toLowerCase();
			if (keyword === "inherit" || (keyword === "unset" && INHERITED.has(name))) {
				if (parent?.computed.has(name)) computed.set(name, parent.computed.get(name));
			} else if (keyword === "initial" || keyword === "unset") {
				computed.delete(name);
				if (Object.hasOwn(DEFAULTS, name)) computed.set(name, DEFAULTS[name]);
			} else if (resolved) {
				computed.set(name, resolved);
			}
		}

		if (own.has("font")) {
			const shorthand = computed.get("font");
			const match = /(?:^|\s)(\d+(?:\.\d+)?(?:px|pt|em|rem|%))(?:\/[^\s]+)?\s/.exec(shorthand ?? "");
			if (match && !own.has("font-size")) computed.set("font-size", match[1]);
			if (!own.has("font-weight")) computed.set("font-weight", /\bbold\b|[6-9]00/.test(shorthand ?? "") ? "bold" : "normal");
			if (!own.has("font-style")) computed.set("font-style", /\bitalic\b/.test(shorthand ?? "") ? "italic" : "normal");
		}

		const fontSize = (computed.get("font-size") ?? "16").toLowerCase();
		const parentSize = parent?.size ?? 16;
		const namedSizes = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 };
		const rawSize = fontSize === "smaller" ? parentSize / 1.2 : fontSize === "larger" ? parentSize * 1.2
			: namedSizes[fontSize] ?? pixels(fontSize, parentSize);
		const size = rawSize && Number.isFinite(rawSize) && rawSize > 0 ? Math.min(4096, rawSize) : parentSize;
		computed.set("font-size", String(size));
		if (/^currentcolor$/i.test(computed.get("color") ?? "")) computed.set("color", parent?.computed.get("color") ?? "black");

		const record = { element, tag, computed, variables, size, own };
		records.push(record);
		for (const child of children(element)) if (child.nodeType === 1) visit(child, record, depth + 1);
	};
	visit(root, undefined, 0);

	// Resolve root dimensions early so we can detect canvas background rects
	const viewBoxAttr = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
	let box = viewBoxAttr?.length === 4 && viewBoxAttr.every(Number.isFinite) && viewBoxAttr[2] > 0 && viewBoxAttr[3] > 0 ? viewBoxAttr : undefined;
	const widthValue = root.getAttribute("width") ?? "";
	const heightValue = root.getAttribute("height") ?? "";
	const explicitWidth = widthValue.trim().endsWith("%") ? undefined : pixels(widthValue, records[0].size);
	const explicitHeight = heightValue.trim().endsWith("%") ? undefined : pixels(heightValue, records[0].size);
	if (!box && !(explicitWidth > 0 && explicitHeight > 0)) {
		box = estimateGeometryBounds(root);
	}
	const width = explicitWidth ?? (explicitHeight && box ? (explicitHeight * box[2]) / box[3] : box?.[2]);
	const height = explicitHeight ?? (explicitWidth && box ? (explicitWidth * box[3]) / box[2] : box?.[3]);
	if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
		throw new Error("SVG requires a positive viewBox or explicit dimensions.");
	}
	const vbX = box ? box[0] : 0;
	const vbY = box ? box[1] : 0;
	const vbW = box ? box[2] : width;
	const vbH = box ? box[3] : height;

	const byElement = new Map(records.map(record => [record.element, record]));
	const ancestor = (element, predicate) => {
		for (let at = element; at?.nodeType === 1; at = at.parentNode) if (predicate(at)) return true;
		return false;
	};
	const isInside = (element, name) => ancestor(element, at => at.localName === name);
	const hasClass = (element, name) => (element.getAttribute("class") ?? "").split(/\s+/).includes(name);
	const isMarker = element => ancestor(element, at => at.localName === "marker" || hasClass(at, "pele-marker"));

	// Detect full-canvas background rects
	const canvasRects = new Set();
	let canvasBgColor;
	for (const record of records) {
		if (record.tag !== "rect") continue;
		if (isInside(record.element, "defs") || isInside(record.element, "clipPath") || isInside(record.element, "mask") || isInside(record.element, "pattern") || isInside(record.element, "marker")) continue;
		const parent = record.element.parentNode;
		if (parent !== root && parent?.parentNode !== root) continue;
		const rwRaw = record.computed.get("width") ?? record.element.getAttribute("width") ?? "";
		const rhRaw = record.computed.get("height") ?? record.element.getAttribute("height") ?? "";
		const rw = rwRaw.trim().endsWith("%") ? (Number.parseFloat(rwRaw) / 100) * vbW : pixels(rwRaw, record.size);
		const rh = rhRaw.trim().endsWith("%") ? (Number.parseFloat(rhRaw) / 100) * vbH : pixels(rhRaw, record.size);
		const rx = pixels(record.computed.get("x") ?? record.element.getAttribute("x") ?? "0", record.size) ?? 0;
		const ry = pixels(record.computed.get("y") ?? record.element.getAttribute("y") ?? "0", record.size) ?? 0;
		if (rw >= vbW * 0.85 && rh >= vbH * 0.85 && rx <= vbX + vbW * 0.1 && ry <= vbY + vbH * 0.1) {
			const fillVal = record.computed.get("fill") ?? "black";
			if (!/^(none|transparent)$/i.test(fillVal) && !/^url\(/i.test(fillVal)) {
				const parsed = concreteColor(fillVal);
				if (parsed && isNeutralColor(parsed)) {
					canvasRects.add(record.element);
					canvasBgColor ??= parsed;
				}
			}
		}
	}

	// Infer source SVG polarity (dark vs light)
	let sourceIsDark = false;
	if (canvasBgColor) {
		sourceIsDark = canvasBgColor.lightness() < 45;
	} else {
		const textLightnesses = [];
		for (const record of records) {
			if (record.tag !== "text" || !record.element.textContent?.trim()) continue;
			const parsed = concreteColor(record.computed.get("fill"));
			if (parsed && isNeutralColor(parsed)) textLightnesses.push(parsed.lightness());
		}
		if (textLightnesses.length) {
			const avg = textLightnesses.reduce((a, b) => a + b, 0) / textLightnesses.length;
			sourceIsDark = avg > 55;
		}
	}

	// Determine effective body em size for smart typography and stroke normalization
	const inferredEm = inferBodyTextEm(records);
	const effectiveEm = options.textEmPx ?? inferredEm ?? records[0].size ?? 16;

	// Heading detection
	const shapeTop = records
		.filter(record => ["rect", "circle", "ellipse", "polygon"].includes(record.tag) && !canvasRects.has(record.element) && record.element.parentNode === root)
		.map(record => Number.parseFloat(record.computed.get("y") ?? record.element.getAttribute("y") ?? "NaN"))
		.filter(Number.isFinite);
	const maxTextSize = Math.max(0, ...records.filter(r => r.tag === "text" && r.element.textContent?.trim()).map(r => r.size));
	const heading = records.find(record => {
		if (record.tag !== "text" || !record.element.textContent?.trim()) return false;
		if (ancestor(record.element, at => hasClass(at, "pele-title"))) return true;
		if (record.element.parentNode === root && shapeTop.length) {
			const y = Number.parseFloat(record.computed.get("y") ?? record.element.getAttribute("y") ?? "NaN");
			if (Number.isFinite(y) && y <= Math.min(...shapeTop)) return true;
		}
		return maxTextSize >= effectiveEm * 1.25 && record.size >= maxTextSize * 0.98
			&& (Number.parseFloat(record.computed.get("y") ?? record.element.getAttribute("y") ?? "NaN") <= vbY + vbH * 0.18);
	});

	// Detect small solid arrowhead/pointer polygons so they inherit edge color instead of surface fill
	const pointerShapes = new Set();
	const pointerBoxes = [];
	for (const record of records) {
		if (record.tag !== "polygon" || isInside(record.element, "defs") || isMarker(record.element)) continue;
		const fillVal = record.computed.get("fill") ?? "black";
		if (/^(none|transparent|url\()/i.test(fillVal)) continue;
		const nums = (record.element.getAttribute("points") ?? "").trim().split(/[\s,]+/).map(Number);
		if (nums.length < 6 || nums.length > 10 || nums.length % 2 !== 0 || !nums.every(Number.isFinite)) continue;
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (let i = 0; i < nums.length; i += 2) {
			if (nums[i] < minX) minX = nums[i];
			if (nums[i] > maxX) maxX = nums[i];
			if (nums[i + 1] < minY) minY = nums[i + 1];
			if (nums[i + 1] > maxY) maxY = nums[i + 1];
		}
		const spanW = maxX - minX;
		const spanH = maxY - minY;
		if (spanW > 0 && spanH > 0 && Math.max(spanW, spanH) <= effectiveEm * 1.8) {
			const offset = parseSimpleTranslate(record.element) ?? { tx: 0, ty: 0 };
			pointerShapes.add(record.element);
			pointerBoxes.push({ x1: minX + offset.tx, y1: minY + offset.ty, x2: maxX + offset.tx, y2: maxY + offset.ty });
		}
	}

	const nearPointer = (x, y) => {
		const margin = effectiveEm * 0.85;
		return pointerBoxes.some(box => x >= box.x1 - margin && x <= box.x2 + margin && y >= box.y1 - margin && y <= box.y2 + margin);
	};

	const textRole = record => {
		let label = record;
		for (let at = record.element.parentNode; at?.nodeType === 1; at = at.parentNode) {
			if (at.localName === "text") { label = byElement.get(at) ?? record; break; }
		}
		if (label === heading || ancestor(record.element, at => hasClass(at, "pele-title"))) return "title";
		if (ancestor(record.element, at => hasClass(at, "pele-cluster-label"))) return "muted";
		if (ancestor(record.element, at => hasClass(at, "pele-edge-label"))) return "text";
		if (record.size < effectiveEm * 0.78) return "muted";
		if (record.size < effectiveEm * 0.92) {
			const content = (label.element.textContent ?? "").trim();
			const original = concreteColor(record.computed.get("fill"));
			const primaryInSource = original && isNeutralColor(original)
				&& (sourceIsDark ? original.lightness() >= 70 : original.lightness() <= 32);
			if (primaryInSource && content.length <= 12) return "text";
			return "muted";
		}
		return "text";
	};

	const strokeRole = record => {
		if (isMarker(record.element) || ["marker-start", "marker-mid", "marker-end"].some(name => /^url\(/.test(record.computed.get(name) ?? ""))) return "edge";
		if (ancestor(record.element, at => hasClass(at, "pele-edge"))) return "edge";
		if (ancestor(record.element, at => hasClass(at, "pele-lifeline") || hasClass(at, "pele-divider"))) return "rule";
		const dash = record.computed.get("stroke-dasharray");
		if (dash && dash !== "none" && ["line", "path"].includes(record.tag)) return "grid";
		if (record.tag === "line") {
			const x1 = pixels(record.computed.get("x1") ?? record.element.getAttribute("x1") ?? "0", record.size) ?? 0;
			const y1 = pixels(record.computed.get("y1") ?? record.element.getAttribute("y1") ?? "0", record.size) ?? 0;
			const x2 = pixels(record.computed.get("x2") ?? record.element.getAttribute("x2") ?? "0", record.size) ?? 0;
			const y2 = pixels(record.computed.get("y2") ?? record.element.getAttribute("y2") ?? "0", record.size) ?? 0;
			const offset = parseSimpleTranslate(record.element) ?? { tx: 0, ty: 0 };
			if (nearPointer(x1 + offset.tx, y1 + offset.ty) || nearPointer(x2 + offset.tx, y2 + offset.ty)) return "edge";
			const len = Math.hypot(x2 - x1, y2 - y1);
			const orthogonal = Math.abs(x1 - x2) < 0.5 || Math.abs(y1 - y2) < 0.5;
			if (orthogonal && len >= effectiveEm * 5) return "axis";
			return "edge";
		}
		if (record.tag === "path" && !/[zZ]\s*$/.test(record.computed.get("d") ?? record.element.getAttribute("d") ?? "")) return "edge";
		return record.tag === "polyline" ? "edge" : "border";
	};

	const visibleText = records.some(record => record.tag === "text" && record.element.textContent?.trim());
	const contextualColors = new Set(
		records
			.map(record => concreteColor(record.computed.get("color")))
			.filter(color => color && !isNeutralColor(color))
			.map(color => color.hex()),
	);
	const paletteColors = new Set(Object.values(palette).map(value => concreteColor(value)?.hex().toLowerCase()).filter(Boolean));

	const familyCategories = new Map();
	const series = Array.from({ length: 6 }, (_, index) => palette[`c${index + 1}`]).filter(Boolean);
	const semanticPool = [...new Set([...series, palette.accent, palette.success, palette.warning, palette.error].filter(Boolean))];

	const hueDistance = (a, b) => {
		const diff = Math.abs(Color(a).hue() - b);
		return Math.min(diff, 360 - diff);
	};

	const categoryColor = original => {
		const hue = original.hue();
		const family = hueFamily(hue);
		const existing = familyCategories.get(family);
		if (existing) return existing;
		const used = new Set(familyCategories.values());
		const semanticTarget =
			family === "red" ? palette.error
				: family === "amber" ? palette.warning
					: family === "green" ? palette.success
						: undefined;
		let chosen;
		if (semanticTarget && !used.has(semanticTarget) && hueDistance(semanticTarget, hue) <= 65) {
			chosen = semanticTarget;
		} else {
			const available = semanticPool.filter(color => !used.has(color));
			const pool = available.length ? available : series;
			chosen = pool.reduce((best, color) => (hueDistance(color, hue) < hueDistance(best, hue) ? color : best));
		}
		familyCategories.set(family, chosen);
		return chosen;
	};

	const paint = (value, role, preserveMask, contextColor = "black", contextual = false, isShapeFill = false) => {
		if (/^(none|transparent)$/i.test(value)) return value.toLowerCase();
		if (/^context-(?:fill|stroke)$/i.test(value)) return role === "edge" ? (palette.edge ?? palette.accent) : palette.fg;
		const symbolic = /^currentcolor$/i.test(value);
		if (symbolic) {
			if (contextual && !preserveMask) return "currentColor";
			value = contextColor;
		}
		// Paint server url(#id) with optional fallback color
		const urlMatch = /^url\(\s*['"]?(#[\p{L}\p{N}_.:-]+)['"]?\s*\)(?:\s+(.+))?$/u.exec(value);
		if (urlMatch) return `url(${urlMatch[1]})`;

		const original = concreteColor(value);
		if (!original) return role === "fill" ? palette.surface : (palette.fg ?? "currentColor");
		if (preserveMask) return original.rgb().string();

		const key = original.hex().toLowerCase();
		const matches = values => values.some(candidate => concreteColor(candidate)?.hex().toLowerCase() === key);
		const roles = {
			title: palette.accent,
			text: palette.fg,
			muted: palette.muted,
			border: palette.border,
			rule: palette.rule,
			axis: palette.axis ?? palette.border,
			grid: palette.grid ?? palette.rule,
			edge: palette.edge ?? palette.accent,
		};

		let target;
		if (Object.hasOwn(roles, role) && matches([palette.frame])) {
			target = roles[role];
		} else if (isNeutralColor(original) || (symbolic && contextualColors.size <= 1)) {
			const lum = original.lightness();
			if (role === "text" || role === "muted" || role === "title") {
				if (role === "title") target = palette.accent;
				else if (role === "muted") target = palette.muted;
				else if (matches([palette.muted, palette.dim])) target = original;
				else {
					// Distinguish muted gray text from primary body text based on source polarity
					const isMutedInSource = sourceIsDark ? (lum < 68 && lum > 22) : (lum > 34 && lum < 78);
					const isDimInSource = sourceIsDark ? lum <= 22 : lum >= 78;
					target = isDimInSource ? palette.dim : isMutedInSource ? palette.muted : palette.fg;
				}
			} else if (role === "grid") {
				target = palette.grid ?? palette.rule;
			} else if (role === "axis") {
				target = palette.axis ?? palette.border;
			} else if (role === "border" || role === "rule" || role === "edge") {
				const themeStroke = !symbolic && matches([palette.border, palette.borderStrong, palette.rule, palette.grid, palette.axis]);
				if (themeStroke) target = original;
				else {
					const isSubtleLine = sourceIsDark ? lum < 28 : lum > 78;
					target = isSubtleLine ? (palette.grid ?? palette.rule) : roles[role];
				}
			} else {
				// Neutral shape fill
				if (matches([palette.bg, palette.surface, palette.panel, palette.accentSurface])) target = original;
				else if (sourceIsDark) {
					target = lum < 12 ? palette.bg : lum < 22 ? palette.surface : palette.panel;
				} else {
					target = lum > 96 ? palette.bg : lum > 88 ? palette.surface : palette.panel;
				}
			}
		} else if (paletteColors.has(key)) {
			target = original;
		} else {
			// Chromatic color: preserve hue family consistently across the figure
			const baseMapped = categoryColor(original);
			if (isShapeFill && isTintedFill(original, sourceIsDark)) {
				target = mixHex(palette.bg, baseMapped, themeIsDark ? 0.16 : 0.11);
				return Color(target).alpha(Math.max(original.alpha(), 0.92)).rgb().string();
			}
			target = baseMapped;
		}

		return Color(target).alpha(original.alpha()).rgb().string();
	};

	const references = new Set(
		records
			.filter(record => record.tag === "use")
			.map(record => record.element.getAttribute("href") || record.element.getAttribute("xlink:href")),
	);
	const reusable = element => {
		for (let at = element; at?.nodeType === 1; at = at.parentNode) {
			if (at.localName === "defs" || (at.hasAttribute("id") && references.has(`#${at.getAttribute("id")}`))) return true;
		}
		return false;
	};

	// Track remapped filled shape boxes for text-on-fill contrast guard
	const filledBoxes = [];

	for (const record of records) {
		const { element, tag, computed, size, own } = record;
		const marker = isMarker(element);
		const mask = isInside(element, "mask");
		const contextual = reusable(element) && !marker;
		const isCanvas = canvasRects.has(element);

		for (const attr of Array.from(element.attributes)) {
			if (PROPERTIES.has(attr.name) || attr.name === "style" || attr.name === "filter") {
				element.removeAttribute(attr.name);
			}
		}

		let remappedFill;
		for (const [name, value] of computed) {
			if (name === "font" || name === "font-family") continue;
			if (contextual && INHERITED.has(name) && !own.has(name) && !(own.has("font") && name.startsWith("font-"))) continue;
			if (/url\s*\(/i.test(value) && !/^url\(\s*['"]?#[\p{L}\p{N}_.:-]+['"]?\s*\)/u.test(value)) continue;

			let output = name === "transform" ? transform(value, size) : value;
			if (name === "d" && /^path\(/i.test(value)) {
				try {
					const path = css.parse(value, { context: "value" }).children.first;
					if (path?.type === "Function" && path.children.first?.type === "String") output = path.children.first.value;
				} catch {
					continue;
				}
			}

			if (isCanvas && (name === "fill" || name === "stroke")) {
				output = "none";
			} else if (["fill", "stroke", "stop-color", "color"].includes(name)) {
				const isPointer = pointerShapes.has(element);
				const isShapeFill = (name === "fill" || name === "stop-color") && !["text", "tspan", "textPath"].includes(tag) && !marker && !isPointer;
				const role = marker || isPointer
					? "edge"
					: name === "stroke"
						? strokeRole(record)
						: ["text", "tspan", "textPath"].includes(tag)
							? textRole(record)
							: name === "color" || (tag === "path" && !visibleText)
								? "text"
								: "fill";
				output = paint(value, role, mask, computed.get("color"), contextual, isShapeFill);
				if (name === "fill") remappedFill = output;
			}

			if (name === "stroke-width" && !mask) {
				const stroke = pixels(value, size);
				if (stroke !== undefined && stroke > 0) {
					// Preserve intentionally thick data strokes (donut rings, gauges, progress arcs)
					if (stroke <= effectiveEm * 0.35) {
						output = String(Math.max(effectiveEm * STROKE_BAND.min, Math.min(effectiveEm * STROKE_BAND.max, stroke)));
					} else {
						output = String(stroke);
					}
				}
			}
			if (name === "stroke-linejoin") output = FIGURE_CORNERS.join;
			if (name === "stroke-linecap") output = FIGURE_CORNERS.cap;
			element.setAttribute(name, output);
		}

		// Ensure crisp terminal right-angle stroke joins and sharp rect corners
		if (computed.get("stroke") && !/^(none|transparent)$/i.test(computed.get("stroke"))) {
			element.setAttribute("stroke-linejoin", FIGURE_CORNERS.join);
			element.setAttribute("stroke-linecap", FIGURE_CORNERS.cap);
			if (!element.hasAttribute("stroke-miterlimit")) element.setAttribute("stroke-miterlimit", "4");
		}

		element.setAttribute("font-family", FIGURE_FONT);
		if (tag === "rect") {
			if (element.hasAttribute("rx")) element.setAttribute("rx", String(FIGURE_CORNERS.radius));
			if (element.hasAttribute("ry")) element.setAttribute("ry", String(FIGURE_CORNERS.radius));
		}

		// Record simple shape bounding box for text contrast guard
		if (!isCanvas && !mask && !isInside(element, "defs") && remappedFill && !/^(none|transparent|url\()/i.test(remappedFill)) {
			const fillColor = concreteColor(remappedFill);
			if (fillColor && fillColor.alpha() >= 0.65 && fillColor.hex().toLowerCase() !== themeBg.hex().toLowerCase()) {
				const offset = parseSimpleTranslate(element);
				if (offset) {
					if (tag === "rect") {
						const x = (pixels(element.getAttribute("x") ?? "0", size) ?? 0) + offset.tx;
						const y = (pixels(element.getAttribute("y") ?? "0", size) ?? 0) + offset.ty;
						const w = pixels(element.getAttribute("width") ?? "0", size) ?? 0;
						const h = pixels(element.getAttribute("height") ?? "0", size) ?? 0;
						if (w > 0 && h > 0) filledBoxes.push({ x1: x, y1: y, x2: x + w, y2: y + h, color: fillColor });
					} else if (tag === "circle") {
						const cx = (pixels(element.getAttribute("cx") ?? "0", size) ?? 0) + offset.tx;
						const cy = (pixels(element.getAttribute("cy") ?? "0", size) ?? 0) + offset.ty;
						const r = pixels(element.getAttribute("r") ?? "0", size) ?? 0;
						if (r > 0) filledBoxes.push({ x1: cx - r, y1: cy - r, x2: cx + r, y2: cy + r, color: fillColor });
					}
				}
			}
		}

		// Contrast guard for text sitting over a filled shape or directly on the canvas
		if (tag === "text" && !mask && element.textContent?.trim()) {
			if (record === heading && !own.has("font-weight")) {
				element.setAttribute("font-weight", "bold");
			}
			const currentTextColor = concreteColor(element.getAttribute("fill"));
			if (currentTextColor) {
				let backdrop = themeBg;
				const offset = filledBoxes.length ? parseSimpleTranslate(element) : undefined;
				if (offset) {
					const tx = (pixels(element.getAttribute("x") ?? "0", size) ?? 0) + offset.tx;
					const ty = (pixels(element.getAttribute("y") ?? "0", size) ?? 0) + offset.ty - size * 0.3;
					for (let i = filledBoxes.length - 1; i >= 0; i--) {
						const b = filledBoxes[i];
						if (tx >= b.x1 && tx <= b.x2 && ty >= b.y1 && ty <= b.y2) {
							backdrop = b.color;
							break;
						}
					}
				}
				const minContrast = textRole(record) === "muted" ? 3.4 : 4.5;
				const readable = ensureReadableTextColor(currentTextColor, backdrop, themeFg, themeBg, minContrast);
				if (readable !== currentTextColor) {
					element.setAttribute("fill", readable.rgb().string());
				}
			}
		}
	}

	// Architectural terminal polish for Mermaid diagrams rendered by pele
	if (hasClass(root, "pele")) {
		polishPeleDiagram(doc, root, palette, effectiveEm);
	}

	for (const decoration of decorations) decoration.parentNode?.removeChild(decoration);
	for (const style of descendants(root, "style")) style.parentNode?.removeChild(style);

	if (!box) root.setAttribute("viewBox", `0 0 ${width} ${height}`);
	else root.setAttribute("viewBox", box.join(" "));
	root.setAttribute("width", String(width));
	root.setAttribute("height", String(height));

	const explicitTitle = descendants(root, "title")[0]?.textContent?.trim();
	const inferredTitle = heading?.element.textContent?.trim().slice(0, 80);
	const title = explicitTitle || inferredTitle || UNTITLED_FIGURE;

	const svg = new XMLSerializer().serializeToString(root);
	if (Buffer.byteLength(svg) > MAX_BYTES) throw new Error("Styled SVG exceeds the 2 MiB limit.");

	const resolvedTextEmPx = options.textEmPx ?? inferredEm;
	if (resolvedTextEmPx !== undefined && !(Number.isFinite(resolvedTextEmPx) && resolvedTextEmPx > 0)) {
		throw new Error("Invalid SVG text scale.");
	}
	const aspect = root.getAttribute("preserveAspectRatio") ?? "";
	const rootScale = !box
		? 1
		: aspect.includes("none")
			? height / box[3]
			: (aspect.includes("slice") ? Math.max : Math.min)(width / box[2], height / box[3]);

	return {
		svg,
		width,
		height,
		textEmPx: resolvedTextEmPx === undefined ? undefined : resolvedTextEmPx * rootScale,
		title,
	};
}
