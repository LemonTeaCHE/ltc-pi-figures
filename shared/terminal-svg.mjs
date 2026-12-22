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

function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value));
}

function circularHueDistance(h1, h2) {
	const diff = Math.abs((((h1 - h2) % 360) + 360) % 360);
	return Math.min(diff, 360 - diff);
}

function shiftHueToward(fromHue, toHue, maxDelta) {
	let delta = (((toHue - fromHue) % 360) + 540) % 360 - 180;
	if (Math.abs(delta) > maxDelta) delta = Math.sign(delta) * maxDelta;
	return (fromHue + delta + 360) % 360;
}

function isNeutralColor(color) {
	const [r, g, b] = color.rgb().array();
	const chroma = Math.max(r, g, b) - Math.min(r, g, b);
	const sat = color.saturationl();
	const lum = color.lightness();
	const hue = color.hue();
	if (chroma < 10 || sat < 16) return true;
	if (hue >= 200 && hue <= 238 && sat < 35 && chroma < 38) return true;
	if ((lum > 92 || lum < 12) && sat < 50 && chroma < 28) return true;
	return false;
}

function isCanvasBackgroundColor(color) {
	if (isNeutralColor(color)) return true;
	const [r, g, b] = color.rgb().array();
	const chroma = Math.max(r, g, b) - Math.min(r, g, b);
	const lum = color.lightness();
	return (lum >= 90 || lum <= 18) && chroma <= 36;
}

function relativeLuminance(color) {
	const [r, g, b] = color.rgb().array().map(channel => {
		const v = channel / 255;
		return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function cieLightness(color) {
	const y = relativeLuminance(color);
	return y <= 0.008856 ? y * 903.3 : 116 * Math.cbrt(y) - 16;
}

function lightnessMetric(color) {
	return 0.65 * color.lightness() + 0.35 * cieLightness(color);
}

function contrastRatio(a, b) {
	const la = relativeLuminance(a);
	const lb = relativeLuminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mixHex(baseHex, tintHex, weight) {
	return Color(baseHex).mix(Color(tintHex), clamp(weight, 0, 1)).hex();
}

function ensureContrastAgainst(color, background, minContrast = 3.2) {
	if (contrastRatio(color, background) >= minContrast) return color;
	const bgIsDark = relativeLuminance(background) < 0.25;
	const [h, s, l] = color.hsl().array();
	for (let step = 4; step <= 64; step += 4) {
		const nextL = bgIsDark ? Math.min(90, l + step) : Math.max(16, l - step);
		const candidate = Color.hsl(h, s, nextL);
		if (contrastRatio(candidate, background) >= minContrast) return candidate;
	}
	return color;
}

function ensureReadableTextColor(color, background, themeFg, themeBg, minContrast = 4.5) {
	if (contrastRatio(color, background) >= minContrast) return color;
	const bgIsDark = relativeLuminance(background) < 0.25;
	if (color.saturationl() >= 18) {
		const [h, s, l] = color.hsl().array();
		for (const delta of [6, 12, 18, 26, 34, 42, 52, 62, 72]) {
			const nextL = bgIsDark ? Math.min(93, l + delta) : Math.max(12, l - delta);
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

function median(values, fallback) {
	if (!values.length) return fallback;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function parseOpacity(value, fallback = 1) {
	if (typeof value !== "string") return fallback;
	const text = value.trim();
	if (!text) return fallback;
	const num = text.endsWith("%") ? Number.parseFloat(text) / 100 : Number(text);
	return Number.isFinite(num) ? clamp(num, 0, 1) : fallback;
}

function parseClosedPathBounds(d) {
	if (typeof d !== "string" || !/[zZ]\s*$/.test(d)) return undefined;
	const commands = d.match(/[a-zA-Z][^a-zA-Z]*/g);
	if (!commands?.length) return undefined;
	let cx = 0, cy = 0;
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	const include = (x, y) => {
		if (Number.isFinite(x) && Number.isFinite(y)) {
			if (x < minX) minX = x;
			if (y < minY) minY = y;
			if (x > maxX) maxX = x;
			if (y > maxY) maxY = y;
		}
	};
	for (const part of commands) {
		const cmd = part[0];
		const nums = part.slice(1).match(/[+\-]?(?:\d*\.\d+|\d+)(?:e[+\-]?\d+)?/gi)?.map(Number) ?? [];
		if (cmd === "M" || cmd === "L" || cmd === "T") {
			for (let i = 0; i + 1 < nums.length; i += 2) { cx = nums[i]; cy = nums[i + 1]; include(cx, cy); }
		} else if (cmd === "m" || cmd === "l" || cmd === "t") {
			for (let i = 0; i + 1 < nums.length; i += 2) { cx += nums[i]; cy += nums[i + 1]; include(cx, cy); }
		} else if (cmd === "H") {
			for (const x of nums) { cx = x; include(cx, cy); }
		} else if (cmd === "h") {
			for (const dx of nums) { cx += dx; include(cx, cy); }
		} else if (cmd === "V") {
			for (const y of nums) { cy = y; include(cx, cy); }
		} else if (cmd === "v") {
			for (const dy of nums) { cy += dy; include(cx, cy); }
		} else if (cmd === "C") {
			for (let i = 0; i + 5 < nums.length; i += 6) { cx = nums[i + 4]; cy = nums[i + 5]; include(cx, cy); }
		} else if (cmd === "c") {
			for (let i = 0; i + 5 < nums.length; i += 6) { cx += nums[i + 4]; cy += nums[i + 5]; include(cx, cy); }
		} else if (cmd === "Q" || cmd === "S") {
			for (let i = 0; i + 3 < nums.length; i += 4) { cx = nums[i + 2]; cy = nums[i + 3]; include(cx, cy); }
		} else if (cmd === "q" || cmd === "s") {
			for (let i = 0; i + 3 < nums.length; i += 4) { cx += nums[i + 2]; cy += nums[i + 3]; include(cx, cy); }
		} else if (cmd === "A") {
			for (let i = 0; i + 6 < nums.length; i += 7) { cx = nums[i + 5]; cy = nums[i + 6]; include(cx, cy); }
		} else if (cmd === "a") {
			for (let i = 0; i + 6 < nums.length; i += 7) { cx += nums[i + 5]; cy += nums[i + 6]; include(cx, cy); }
		}
	}
	if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return undefined;
	return { x1: minX, y1: minY, x2: maxX, y2: maxY };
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

function orthogonalizeEdgePath(d) {
	if (typeof d !== "string" || !/[CQAScqas]/.test(d)) return d;
	const tokens = d.match(/[a-zA-Z]|[+\-]?(?:\d*\.\d+|\d+)(?:e[+\-]?\d+)?/gi);
	if (!tokens?.length) return d;
	const out = [];
	let i = 0;
	let cmd = "";
	let cx = 0, cy = 0;
	let sx = 0, sy = 0;
	let prevDir = "";
	const fmt = n => Number(n.toFixed(2));
	const nextNum = () => Number(tokens[i++]);
	const emitLine = (x, y) => {
		const dx = Math.abs(x - cx);
		const dy = Math.abs(y - cy);
		if (dx < 0.05 && dy < 0.05) return;
		if (dx < 0.05) prevDir = "v";
		else if (dy < 0.05) prevDir = "h";
		out.push(`L${fmt(x)},${fmt(y)}`);
		cx = x;
		cy = y;
	};
	while (i < tokens.length) {
		if (/^[a-zA-Z]$/.test(tokens[i])) {
			cmd = tokens[i++];
			if (cmd === "Z" || cmd === "z") {
				out.push("Z");
				cx = sx;
				cy = sy;
				continue;
			}
		}
		if (cmd === "M" || cmd === "m") {
			let x = nextNum(), y = nextNum();
			if (!Number.isFinite(x) || !Number.isFinite(y)) return d;
			if (cmd === "m") { x += cx; y += cy; }
			out.push(`M${fmt(x)},${fmt(y)}`);
			cx = sx = x;
			cy = sy = y;
			prevDir = "";
			cmd = cmd === "M" ? "L" : "l";
		} else if (cmd === "L" || cmd === "l") {
			let x = nextNum(), y = nextNum();
			if (!Number.isFinite(x) || !Number.isFinite(y)) return d;
			if (cmd === "l") { x += cx; y += cy; }
			emitLine(x, y);
		} else if (cmd === "H" || cmd === "h") {
			let x = nextNum();
			if (!Number.isFinite(x)) return d;
			if (cmd === "h") x += cx;
			emitLine(x, cy);
		} else if (cmd === "V" || cmd === "v") {
			let y = nextNum();
			if (!Number.isFinite(y)) return d;
			if (cmd === "v") y += cy;
			emitLine(cx, y);
		} else if (cmd === "Q" || cmd === "q") {
			let qx = nextNum(), qy = nextNum(), x = nextNum(), y = nextNum();
			if (![qx, qy, x, y].every(Number.isFinite)) return d;
			if (cmd === "q") { qx += cx; qy += cy; x += cx; y += cy; }
			emitLine(qx, qy);
			emitLine(x, y);
		} else if (cmd === "C" || cmd === "c") {
			let c1x = nextNum(), c1y = nextNum(), c2x = nextNum(), c2y = nextNum(), x = nextNum(), y = nextNum();
			if (![c1x, c1y, c2x, c2y, x, y].every(Number.isFinite)) return d;
			if (cmd === "c") {
				c1x += cx; c1y += cy; c2x += cx; c2y += cy; x += cx; y += cy;
			}
			const verticalEnds = Math.abs(c1x - cx) <= 1.5 && Math.abs(c2x - x) <= 1.5;
			const horizontalEnds = Math.abs(c1y - cy) <= 1.5 && Math.abs(c2y - y) <= 1.5;
			if (verticalEnds && !horizontalEnds) {
				const midY = (c1y + c2y) / 2;
				emitLine(cx, midY);
				emitLine(x, midY);
				emitLine(x, y);
			} else if (horizontalEnds && !verticalEnds) {
				const midX = (c1x + c2x) / 2;
				emitLine(midX, cy);
				emitLine(midX, y);
				emitLine(x, y);
			} else if (Math.abs(x - cx) >= Math.abs(y - cy)) {
				const midX = (cx + x) / 2;
				emitLine(midX, cy);
				emitLine(midX, y);
				emitLine(x, y);
			} else {
				const midY = (cy + y) / 2;
				emitLine(cx, midY);
				emitLine(x, midY);
				emitLine(x, y);
			}
		} else if (cmd === "A" || cmd === "a") {
			const rx = nextNum(), ry = nextNum(), rot = nextNum(), large = nextNum(), sweep = nextNum();
			let x = nextNum(), y = nextNum();
			if (![rx, ry, rot, large, sweep, x, y].every(Number.isFinite)) return d;
			if (cmd === "a") { x += cx; y += cy; }
			if (prevDir === "v") {
				emitLine(cx, y);
				emitLine(x, y);
			} else {
				emitLine(x, cy);
				emitLine(x, y);
			}
		} else {
			return d;
		}
	}
	return out.join("");
}

function isOrthogonalPath(d) {
	if (typeof d !== "string" || /[CQASTcqast]/.test(d)) return false;
	const tokens = d.match(/[a-zA-Z]|[+\-]?(?:\d*\.\d+|\d+)(?:e[+\-]?\d+)?/gi);
	if (!tokens?.length) return false;
	let i = 0, cmd = "", cx = 0, cy = 0;
	while (i < tokens.length) {
		if (/^[a-zA-Z]$/.test(tokens[i])) {
			cmd = tokens[i++];
			if (cmd === "Z" || cmd === "z") continue;
		}
		if (cmd === "M" || cmd === "m") {
			let x = Number(tokens[i++]), y = Number(tokens[i++]);
			if (cmd === "m") { x += cx; y += cy; }
			cx = x; cy = y;
			cmd = cmd === "M" ? "L" : "l";
		} else if (cmd === "L" || cmd === "l") {
			let x = Number(tokens[i++]), y = Number(tokens[i++]);
			if (cmd === "l") { x += cx; y += cy; }
			if (Math.abs(x - cx) > 0.5 && Math.abs(y - cy) > 0.5) return false;
			cx = x; cy = y;
		} else if (cmd === "H" || cmd === "h") {
			const x = Number(tokens[i++]);
			cx = cmd === "h" ? cx + x : x;
		} else if (cmd === "V" || cmd === "v") {
			const y = Number(tokens[i++]);
			cy = cmd === "v" ? cy + y : y;
		} else {
			return false;
		}
	}
	return true;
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

	const baseStroke = Math.max(1, Math.round(em / 14));
	const hairline = Math.max(1, baseStroke);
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

		// Orthogonalize all curved Mermaid connector paths (class, ER, state, mindmap, flowchart, sequence self-calls)
		if (tag === "path" && !isClass(element, "pele-marker")) {
			const isEdgePath = isClass(element, "pele-edge")
				|| (element.parentNode?.nodeType === 1 && (isClass(element.parentNode, "pele-edge") || isClass(element.parentNode, "pele-edges")));
			if (isEdgePath) {
				const rawD = element.getAttribute("d");
				if (rawD) {
					const sharpD = FIGURE_CORNERS.edgeBends === "sharp" ? orthogonalizeEdgePath(rawD) : rawD;
					if (sharpD !== rawD) element.setAttribute("d", sharpD);
					if (isOrthogonalPath(sharpD)) element.setAttribute("shape-rendering", "crispEdges");
				}
			}
		}

		if (tag === "path" && isClass(element, "pele-lifeline")) {
			element.setAttribute("stroke", palette.rule);
			element.setAttribute("stroke-dasharray", "4 4");
			element.setAttribute("stroke-width", String(hairline));
			element.setAttribute("shape-rendering", "crispEdges");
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
				const x = numAttr(rect, "x");
				const y = numAttr(rect, "y");
				const h = numAttr(rect, "height");
				if (x !== undefined && y !== undefined && h && h >= 20) {
					const tickW = Math.max(2, Number((em * 0.16).toFixed(2)));
					const tickH = Math.min(Math.round(em * 1.15), Math.floor(h * 0.35));
					const cornerBar = makeEl("rect", {
						x, y, width: tickW, height: tickH,
						fill: accentBorder, stroke: "none", "shape-rendering": "crispEdges",
					});
					element.insertBefore(cornerBar, rect.nextSibling);
				}
			}
			for (const text of children(element).filter(child => child.nodeType === 1 && child.localName === "text")) {
				text.setAttribute("fill", palette.muted);
				text.setAttribute("font-weight", "bold");
			}
		} else if (isClass(element, "pele-shape-rect") || isClass(element, "pele-state")) {
			const rect = children(element).find(child => child.nodeType === 1 && child.localName === "rect");
			if (rect) {
				rect.setAttribute("fill", palette.surface);
				rect.setAttribute("stroke", borderStrong);
				rect.setAttribute("stroke-width", String(baseStroke));
				if (isClass(element, "pele-state")) {
					const x = numAttr(rect, "x");
					const y = numAttr(rect, "y");
					const h = numAttr(rect, "height");
					if (x !== undefined && y !== undefined && h && h >= 12) {
						const railW = Math.max(2, Number((em * 0.16).toFixed(2)));
						const rail = makeEl("rect", {
							x, y, width: railW, height: h,
							fill: accentBorder, stroke: "none", "shape-rendering": "crispEdges",
						});
						element.insertBefore(rail, rect.nextSibling);
					}
				}
			}
		} else if (isClass(element, "pele-frame")) {
			const rects = children(element).filter(child => child.nodeType === 1 && child.localName === "rect");
			const paths = children(element).filter(child => child.nodeType === 1 && child.localName === "path");
			const outer = rects[0];
			if (outer) {
				outer.setAttribute("fill", "none");
				outer.setAttribute("stroke", palette.rule);
				outer.setAttribute("stroke-dasharray", "4 3");
				outer.setAttribute("stroke-width", String(baseStroke));
			}
			for (const path of paths) {
				path.setAttribute("stroke", palette.rule);
				path.setAttribute("stroke-dasharray", "3 3");
				path.setAttribute("stroke-width", String(hairline));
			}
			const kindBadge = rects.find((r, idx) => idx > 0 && r.getAttribute("fill") !== palette.bg && r.getAttribute("stroke") !== "none");
			if (kindBadge) {
				kindBadge.setAttribute("fill", accentSurface);
				kindBadge.setAttribute("stroke", accentBorder);
				kindBadge.setAttribute("stroke-width", String(hairline));
			}
			for (const text of children(element).filter(child => child.nodeType === 1 && child.localName === "text")) {
				if (isClass(text, "pele-frame-kind")) {
					text.setAttribute("fill", palette.accent);
					text.setAttribute("font-weight", "bold");
				} else if (isClass(text, "pele-frame-label")) {
					text.setAttribute("fill", palette.muted);
				}
			}
		} else if (isClass(element, "pele-note")) {
			const rect = children(element).find(child => child.nodeType === 1 && child.localName === "rect");
			if (rect) {
				rect.setAttribute("fill", palette.panel);
				rect.setAttribute("stroke", palette.border);
				rect.setAttribute("stroke-width", String(hairline));
				const x = numAttr(rect, "x");
				const y = numAttr(rect, "y");
				const h = numAttr(rect, "height");
				if (x !== undefined && y !== undefined && h && h >= 10) {
					const barW = Math.max(2, Number((em * 0.16).toFixed(2)));
					const bar = makeEl("rect", {
						x, y, width: barW, height: h,
						fill: palette.warning ?? palette.accent, stroke: "none", "shape-rendering": "crispEdges",
					});
					element.insertBefore(bar, rect.nextSibling);
				}
			}
		} else if (isClass(element, "pele-root")) {
			const shape = children(element).find(child => child.nodeType === 1 && ["rect", "circle", "ellipse", "polygon"].includes(child.localName));
			if (shape) {
				if (shape.localName === "circle") {
					const r = numAttr(shape, "r");
					const cx = numAttr(shape, "cx") ?? 0;
					const cy = numAttr(shape, "cy") ?? 0;
					if (r && r > 0) {
						const halfH = Math.min(r, Math.max(Math.round(em * 1.45), Math.round(r * 0.56)));
						const box = makeEl("rect", {
							x: Number((cx - r).toFixed(2)),
							y: Number((cy - halfH).toFixed(2)),
							width: Number((r * 2).toFixed(2)),
							height: Number((halfH * 2).toFixed(2)),
							fill: accentSurface,
							stroke: accentBorder,
							"stroke-width": String(accentStroke),
							"shape-rendering": "crispEdges",
						});
						const capW = Math.max(2, Number((em * 0.16).toFixed(2)));
						const leftCap = makeEl("rect", {
							x: Number((cx - r).toFixed(2)),
							y: Number((cy - halfH).toFixed(2)),
							width: capW,
							height: Number((halfH * 2).toFixed(2)),
							fill: palette.accent,
							stroke: "none",
							"shape-rendering": "crispEdges",
						});
						const rightCap = makeEl("rect", {
							x: Number((cx + r - capW).toFixed(2)),
							y: Number((cy - halfH).toFixed(2)),
							width: capW,
							height: Number((halfH * 2).toFixed(2)),
							fill: palette.accent,
							stroke: "none",
							"shape-rendering": "crispEdges",
						});
						element.replaceChild(box, shape);
						element.insertBefore(leftCap, box.nextSibling);
						element.insertBefore(rightCap, leftCap.nextSibling);
					}
				} else {
					shape.setAttribute("fill", accentSurface);
					shape.setAttribute("stroke", palette.accent);
					shape.setAttribute("stroke-width", String(accentStroke));
				}
			}
			for (const text of children(element).filter(child => child.nodeType === 1 && child.localName === "text")) {
				text.setAttribute("fill", palette.fg);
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
					const padX = Math.max(3, Number((em * 0.28).toFixed(1)));
					const padY = Math.max(1.5, Number((em * 0.12).toFixed(1)));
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
		const ownOpacity = parseOpacity(computed.get("opacity"), 1);
		const effectiveOpacity = (parent?.effectiveOpacity ?? 1) * ownOpacity;

		const record = { element, tag, computed, variables, size, own, effectiveOpacity };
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
				if (parsed && isCanvasBackgroundColor(parsed)) {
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
		const y = Number.parseFloat(record.computed.get("y") ?? record.element.getAttribute("y") ?? "NaN");
		if (record.element.parentNode === root && shapeTop.length) {
			if (Number.isFinite(y) && y <= Math.min(...shapeTop)) return true;
		}
		const isBold = /^(?:bold|[6-9]00)$/i.test((record.computed.get("font-weight") ?? "").trim());
		if (record.element.parentNode === root && Number.isFinite(y) && y <= vbY + vbH * 0.16 && (isBold || (maxTextSize >= effectiveEm * 1.05 && record.size >= maxTextSize * 0.98))) {
			return true;
		}
		return maxTextSize >= effectiveEm * 1.25 && record.size >= maxTextSize * 0.98
			&& (Number.isFinite(y) && y <= vbY + vbH * 0.18);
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

	const sourceBgLum = canvasBgColor ? canvasBgColor.lightness() : (sourceIsDark ? 10 : 98);
	const sourceBgMetric = canvasBgColor ? lightnessMetric(canvasBgColor) : (sourceIsDark ? 10 : 98);

	const visibleText = records.some(record => record.tag === "text" && record.element.textContent?.trim());
	const contextualColors = new Set(
		records
			.map(record => concreteColor(record.computed.get("color")))
			.filter(color => color && !isNeutralColor(color))
			.map(color => color.hex()),
	);
	const paletteColors = new Set(Object.values(palette).map(value => concreteColor(value)?.hex().toLowerCase()).filter(Boolean));

	// Build theme chromatic anchors and saturation/lightness envelope
	const themeAnchors = [];
	const seenAnchorHex = new Set();
	for (const candidate of [
		palette.accent, palette.error, palette.warning, palette.success,
		palette.c1, palette.c2, palette.c3, palette.c4, palette.c5, palette.c6,
	]) {
		const parsed = concreteColor(candidate);
		if (!parsed || isNeutralColor(parsed)) continue;
		const hex = parsed.hex().toLowerCase();
		if (seenAnchorHex.has(hex)) continue;
		seenAnchorHex.add(hex);
		themeAnchors.push({ color: parsed, hue: parsed.hue(), sat: parsed.saturationl(), light: parsed.lightness() });
	}
	const themeMedianSat = median(themeAnchors.map(a => a.sat), 70);
	const themeMedianLight = median(themeAnchors.map(a => a.light), themeIsDark ? 64 : 44);

	// Pre-scan all chromatic colors in the SVG so distinct hues never collapse and multi-shade ramps stay intact
	const sourceChromaticHues = [];
	const fillShadeSamples = [];
	for (const record of records) {
		if (canvasRects.has(record.element) || isInside(record.element, "mask")) continue;
		const tag = record.tag;
		const marker = isMarker(record.element);
		const isPointer = pointerShapes.has(record.element);
		for (const prop of ["fill", "stroke", "stop-color", "color"]) {
			const raw = record.computed.get(prop);
			if (!raw || /^(none|transparent|currentcolor|context-|url\()/i.test(raw)) continue;
			const parsed = concreteColor(raw);
			if (!parsed || isNeutralColor(parsed)) continue;
			const key = parsed.hex().toLowerCase();
			if (paletteColors.has(key)) continue;
			const h = parsed.hue();
			if (!sourceChromaticHues.some(existing => circularHueDistance(existing, h) < 12)) {
				sourceChromaticHues.push(h);
			}
			const isShapeFill = (prop === "fill" || prop === "stop-color") && !["text", "tspan", "textPath"].includes(tag) && !marker && !isPointer;
			if (isShapeFill) {
				const metric = lightnessMetric(parsed);
				const dist = sourceIsDark ? clamp(metric - sourceBgMetric, 0, 92) : clamp(sourceBgMetric - metric, 0, 92);
				fillShadeSamples.push({ hue: h, dist });
			}
		}
	}

	const isMultiShadeHue = hue => {
		const levels = [];
		for (const sample of fillShadeSamples) {
			if (circularHueDistance(sample.hue, hue) <= 18) {
				if (levels.every(existing => Math.abs(existing - sample.dist) >= 5)) {
					levels.push(sample.dist);
					if (levels.length >= 2) return true;
				}
			}
		}
		return false;
	};

	const anchorCache = new Map();
	const anchorForColor = original => {
		const cacheKey = original.hex().toLowerCase();
		const cached = anchorCache.get(cacheKey);
		if (cached) return cached;

		const h = original.hue();
		let nearest;
		let nearestDist = Infinity;
		for (const anchor of themeAnchors) {
			const d = circularHueDistance(anchor.hue, h);
			if (d < nearestDist) {
				nearestDist = d;
				nearest = anchor;
			}
		}

		// Check if another distinct source hue in this SVG also competes for the same theme anchor
		const hasCompetitor = nearest
			? sourceChromaticHues.some(otherH =>
				circularHueDistance(otherH, h) >= 13 && circularHueDistance(otherH, nearest.hue) <= 26)
			: false;

		let chosen;
		if (nearest && nearestDist <= 22 && !hasCompetitor) {
			chosen = nearest.color;
		} else {
			let targetHue = h;
			if (nearest && nearestDist <= 32) {
				const pulled = shiftHueToward(h, nearest.hue, Math.min(7, nearestDist * 0.25));
				const crowdsOther = sourceChromaticHues.some(otherH =>
					circularHueDistance(otherH, h) >= 13 && circularHueDistance(otherH, pulled) < Math.min(12, circularHueDistance(otherH, h)));
				if (!crowdsOther) targetHue = pulled;
			}
			const targetSat = clamp(
				themeMedianSat * 0.65 + original.saturationl() * 0.35,
				Math.max(28, themeMedianSat - 26),
				Math.min(94, themeMedianSat + 14),
			);
			const candidate = Color.hsl(targetHue, targetSat, themeMedianLight);
			chosen = ensureContrastAgainst(candidate, themeBg, 3.3);
		}
		anchorCache.set(cacheKey, chosen);
		return chosen;
	};

	const modulateFillColor = (original, anchorColor, isGradientStop) => {
		const metric = lightnessMetric(original);
		const dist = sourceIsDark ? clamp(metric - sourceBgMetric, 0, 92) : clamp(sourceBgMetric - metric, 0, 92);
		const multiShade = isGradientStop || isMultiShadeHue(original.hue());
		const [anchorH, anchorS, anchorL] = anchorColor.hsl().array();

		if (dist < 22) {
			const weight = 0.10 + (dist / 22) * 0.34;
			return themeBg.mix(anchorColor, weight);
		}
		if (multiShade) {
			const pivot = themeIsDark && anchorL >= 68 ? 60 : 52;
			if (dist <= pivot) {
				const weight = 0.10 + (dist / pivot) * 0.90;
				return themeBg.mix(anchorColor, weight);
			}
			const boost = clamp((dist - pivot) / (86 - pivot), 0, 1);
			const nextL = themeIsDark ? Math.min(89, anchorL + boost * 22) : Math.max(18, anchorL - boost * 22);
			const nextS = themeIsDark ? Math.max(anchorS, Math.min(94, anchorS + boost * 8)) : Math.min(95, anchorS + boost * 6);
			return Color.hsl(anchorH, nextS, nextL);
		}
		if (dist < 34) {
			const weight = 0.44 + ((dist - 22) / 12) * 0.56;
			return themeBg.mix(anchorColor, weight);
		}
		if (dist <= 64) return anchorColor;
		const boost = clamp((dist - 64) / 28, 0, 0.45);
		const nextL = themeIsDark ? Math.min(86, anchorL + boost * 16) : Math.max(20, anchorL - boost * 16);
		return Color.hsl(anchorH, anchorS, nextL);
	};

	const paint = (value, role, preserveMask, contextColor = "black", contextual = false, isShapeFill = false, isGradientStop = false) => {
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
			title: palette.heading ?? palette.accent,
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
			const dist = sourceIsDark ? clamp(lum - sourceBgLum, 0, 95) : clamp(sourceBgLum - lum, 0, 95);
			if (role === "text" || role === "muted" || role === "title") {
				if (role === "title") target = palette.heading ?? palette.accent;
				else if (role === "muted") target = palette.muted;
				else if (matches([palette.muted, palette.dim])) target = original;
				else {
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
				else if (dist <= 18) target = palette.grid ?? palette.rule;
				else if (role === "border" && dist >= 68) target = palette.borderStrong ?? palette.border;
				else target = roles[role];
			} else {
				// Neutral shape fill: preserve grayscale hierarchy (heatmaps, badges, monochrome bars, icons)
				if (matches([palette.bg, palette.surface, palette.panel, palette.accentSurface])) target = original;
				else if (dist <= 2) target = palette.bg;
				else if (dist <= 6.5) target = palette.panel;
				else if (dist <= 13) target = palette.surface;
				else {
					const t = clamp((dist - 13) / 82, 0, 1);
					target = mixHex(palette.surface, palette.fg, 0.12 + t * 0.74);
				}
			}
		} else if (paletteColors.has(key)) {
			target = original;
		} else {
			// Chromatic color: harmonize with theme envelope while preserving hue separation and shade steps
			const anchorColor = anchorForColor(original);
			if (isShapeFill) {
				target = modulateFillColor(original, anchorColor, isGradientStop);
			} else {
				const metric = lightnessMetric(original);
				const dist = sourceIsDark ? clamp(metric - sourceBgMetric, 0, 92) : clamp(sourceBgMetric - metric, 0, 92);
				if (dist < 18 && role !== "text" && role !== "title" && role !== "muted") {
					target = themeBg.mix(anchorColor, 0.38 + (dist / 18) * 0.36);
				} else {
					target = ensureContrastAgainst(anchorColor, themeBg, 3.0);
				}
			}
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

	// Track remapped filled shape boxes (with composited opacity) for text-on-fill contrast guard
	const filledBoxes = [];
	const backdropAt = (x, y) => {
		for (let i = filledBoxes.length - 1; i >= 0; i--) {
			const b = filledBoxes[i];
			if (x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2) return b.color;
		}
		return themeBg;
	};
	const shouldClampStroke = inferredEm !== undefined || options.textEmPx !== undefined || (vbW >= 64 && vbH >= 64);

	for (const record of records) {
		const { element, tag, computed, size, own, effectiveOpacity } = record;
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
		let subtleOrthogonalGridLine = false;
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
				const isGradientStop = name === "stop-color" || tag === "stop";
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
				if (name === "stroke" && tag === "line" && !mask && !computed.get("stroke-dasharray")) {
					const origStroke = concreteColor(value);
					if (origStroke && isNeutralColor(origStroke)) {
						const dist = sourceIsDark ? clamp(origStroke.lightness() - sourceBgLum, 0, 95) : clamp(sourceBgLum - origStroke.lightness(), 0, 95);
						if (dist <= 18) subtleOrthogonalGridLine = true;
					}
				}
				output = paint(value, role, mask, computed.get("color"), contextual, isShapeFill, isGradientStop);
				if (name === "fill") remappedFill = output;
			}

			if (name === "stroke-width" && !mask && shouldClampStroke) {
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

		const simpleOffset = parseSimpleTranslate(element);
		element.setAttribute("font-family", FIGURE_FONT);
		if (tag === "rect") {
			if (element.hasAttribute("rx")) element.setAttribute("rx", String(FIGURE_CORNERS.radius));
			if (element.hasAttribute("ry")) element.setAttribute("ry", String(FIGURE_CORNERS.radius));
			if (!mask && !isCanvas && simpleOffset) {
				element.setAttribute("shape-rendering", "crispEdges");
				const sw = pixels(element.getAttribute("stroke-width") ?? "", size);
				if (sw !== undefined && sw > 0 && sw < 1) element.setAttribute("stroke-width", "1");
			}
		} else if (tag === "line" && !mask && simpleOffset) {
			const x1 = pixels(element.getAttribute("x1") ?? "0", size) ?? 0;
			const y1 = pixels(element.getAttribute("y1") ?? "0", size) ?? 0;
			const x2 = pixels(element.getAttribute("x2") ?? "0", size) ?? 0;
			const y2 = pixels(element.getAttribute("y2") ?? "0", size) ?? 0;
			const orthogonal = Math.abs(x1 - x2) < 0.5 || Math.abs(y1 - y2) < 0.5;
			if (orthogonal) {
				element.setAttribute("shape-rendering", "crispEdges");
				const sw = pixels(element.getAttribute("stroke-width") ?? "", size);
				if (sw !== undefined && sw > 0 && sw < 1) element.setAttribute("stroke-width", "1");
				const len = Math.hypot(x2 - x1, y2 - y1);
				if (subtleOrthogonalGridLine && len >= effectiveEm * 6
					&& !nearPointer(x1 + simpleOffset.tx, y1 + simpleOffset.ty)
					&& !nearPointer(x2 + simpleOffset.tx, y2 + simpleOffset.ty)) {
					element.setAttribute("stroke-dasharray", "2 3");
				}
			}
		}

		// Record filled shape bounding box (compositing fill-opacity and inherited opacity) for text contrast guard
		if (!isCanvas && !mask && !isInside(element, "defs") && remappedFill && !/^(none|transparent|url\()/i.test(remappedFill)) {
			const fillColor = concreteColor(remappedFill);
			const fillOpacity = parseOpacity(computed.get("fill-opacity"), 1);
			const effectiveAlpha = fillColor ? clamp(fillColor.alpha() * fillOpacity * effectiveOpacity, 0, 1) : 0;
			if (fillColor && effectiveAlpha >= 0.08 && simpleOffset) {
				let bounds;
				if (tag === "rect") {
					const x = (pixels(element.getAttribute("x") ?? "0", size) ?? 0) + simpleOffset.tx;
					const y = (pixels(element.getAttribute("y") ?? "0", size) ?? 0) + simpleOffset.ty;
					const w = pixels(element.getAttribute("width") ?? "0", size) ?? 0;
					const h = pixels(element.getAttribute("height") ?? "0", size) ?? 0;
					if (w > 0 && h > 0) bounds = { x1: x, y1: y, x2: x + w, y2: y + h };
				} else if (tag === "circle") {
					const cx = (pixels(element.getAttribute("cx") ?? "0", size) ?? 0) + simpleOffset.tx;
					const cy = (pixels(element.getAttribute("cy") ?? "0", size) ?? 0) + simpleOffset.ty;
					const r = pixels(element.getAttribute("r") ?? "0", size) ?? 0;
					if (r > 0) bounds = { x1: cx - r, y1: cy - r, x2: cx + r, y2: cy + r };
				} else if (tag === "ellipse") {
					const cx = (pixels(element.getAttribute("cx") ?? "0", size) ?? 0) + simpleOffset.tx;
					const cy = (pixels(element.getAttribute("cy") ?? "0", size) ?? 0) + simpleOffset.ty;
					const rx = pixels(element.getAttribute("rx") ?? "0", size) ?? 0;
					const ry = pixels(element.getAttribute("ry") ?? "0", size) ?? 0;
					if (rx > 0 && ry > 0) bounds = { x1: cx - rx, y1: cy - ry, x2: cx + rx, y2: cy + ry };
				} else if (tag === "polygon") {
					const nums = (element.getAttribute("points") ?? "").trim().split(/[\s,]+/).map(Number);
					if (nums.length >= 6 && nums.every(Number.isFinite)) {
						let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
						for (let i = 0; i + 1 < nums.length; i += 2) {
							if (nums[i] < minX) minX = nums[i];
							if (nums[i] > maxX) maxX = nums[i];
							if (nums[i + 1] < minY) minY = nums[i + 1];
							if (nums[i + 1] > maxY) maxY = nums[i + 1];
						}
						if (maxX > minX && maxY > minY) {
							bounds = { x1: minX + simpleOffset.tx, y1: minY + simpleOffset.ty, x2: maxX + simpleOffset.tx, y2: maxY + simpleOffset.ty };
						}
					}
				} else if (tag === "path") {
					const pb = parseClosedPathBounds(element.getAttribute("d"));
					if (pb) {
						bounds = { x1: pb.x1 + simpleOffset.tx, y1: pb.y1 + simpleOffset.ty, x2: pb.x2 + simpleOffset.tx, y2: pb.y2 + simpleOffset.ty };
					}
				}
				if (bounds) {
					const underlying = backdropAt((bounds.x1 + bounds.x2) / 2, (bounds.y1 + bounds.y2) / 2);
					const composited = effectiveAlpha >= 0.99 ? fillColor.alpha(1) : underlying.mix(fillColor.alpha(1), effectiveAlpha);
					filledBoxes.push({ ...bounds, color: composited });
				}
			}
		}

		// Contrast guard for text and tspan sitting over a filled shape or directly on the canvas
		if ((tag === "text" || tag === "tspan") && !mask && element.textContent?.trim()) {
			if (tag === "text" && record === heading && !own.has("font-weight")) {
				element.setAttribute("font-weight", "bold");
			}
			const currentTextColor = concreteColor(element.getAttribute("fill"));
			if (currentTextColor) {
				let backdrop = themeBg;
				let anchorEl = element;
				let anchorSize = size;
				if (tag === "tspan") {
					for (let at = element.parentNode; at?.nodeType === 1; at = at.parentNode) {
						if (at.localName === "text") {
							anchorEl = at;
							anchorSize = byElement.get(at)?.size ?? size;
							break;
						}
					}
				}
				const textOffset = filledBoxes.length ? parseSimpleTranslate(anchorEl) : undefined;
				if (textOffset) {
					const rawX = pixels(element.getAttribute("x") ?? anchorEl.getAttribute("x") ?? "0", anchorSize) ?? 0;
					const rawY = pixels(element.getAttribute("y") ?? anchorEl.getAttribute("y") ?? "0", anchorSize) ?? 0;
					const textAnchor = (computed.get("text-anchor") ?? "").toLowerCase();
					const baseline = (computed.get("dominant-baseline") ?? computed.get("alignment-baseline") ?? "").toLowerCase();
					const approxW = Math.min(240, (element.textContent?.trim().length ?? 0) * anchorSize * 0.55);
					const tx = rawX + textOffset.tx + (textAnchor === "middle" ? 0 : textAnchor === "end" ? -approxW / 2 : approxW / 2);
					const ty = rawY + textOffset.ty + (
						baseline === "central" || baseline === "middle" ? 0
							: baseline === "hanging" || baseline === "text-before-edge" ? anchorSize * 0.45
								: -anchorSize * 0.3
					);
					backdrop = backdropAt(tx, ty);
				}
				const overFilledShape = backdrop.hex().toLowerCase() !== themeBg.hex().toLowerCase();
				const minContrast = textRole(record) === "muted" && !overFilledShape ? 3.4 : 4.5;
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
	const peleBadge = hasClass(root, "pele-flowchart") ? "FLOWCHART"
		: hasClass(root, "pele-sequence") ? "SEQUENCE"
			: hasClass(root, "pele-state") ? "STATE"
				: hasClass(root, "pele-class") ? "CLASS"
					: hasClass(root, "pele-er") ? "ER"
						: hasClass(root, "pele-mindmap") ? "MINDMAP"
							: hasClass(root, "pele") ? "MERMAID"
								: undefined;
	const badge = peleBadge ?? (explicitTitle && !heading ? explicitTitle.slice(0, 28) : UNTITLED_FIGURE);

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
		badge,
	};
}
