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
const MAX_BYTES = FIGURE_BUDGET.svgBytes;
const TAGS = new Set("svg g a defs symbol use title desc path rect line polyline polygon circle ellipse text tspan textPath clipPath mask linearGradient radialGradient stop pattern marker".split(" "));
const PROPERTIES = new Set(("fill stroke color fill-opacity stroke-opacity opacity stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin fill-rule clip-rule clip-path mask marker-start marker-mid marker-end display visibility font font-size font-family font-weight font-style text-anchor dominant-baseline alignment-baseline baseline-shift text-decoration letter-spacing word-spacing stop-color stop-opacity rx ry paint-order vector-effect transform transform-origin x y width height cx cy r d").split(" "));
const INHERITED = new Set(("fill stroke color fill-opacity stroke-opacity stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin fill-rule clip-rule marker-start marker-mid marker-end visibility font-size font-family font-weight font-style text-anchor dominant-baseline text-decoration letter-spacing word-spacing").split(" "));
const DEFAULTS = { fill: "black", stroke: "none", color: "black", "font-size": "16", "font-family": FIGURE_FONT };
const children = node => Array.from(node.childNodes ?? []);
const descendants = (root, name) => Array.from(root.getElementsByTagName("*")).filter(element => element.localName === name);
const adapter = {
	isTag: node => node.nodeType === 1,
	getAttributeValue: (node, name) => node.hasAttribute(name) ? node.getAttribute(name) : undefined,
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
function declarations(source) {
	const ast = css.parse(source, { context: "declarationList", parseCustomProperty: true });
	const result = [];
	ast.children.forEach(node => {
		if (node.type === "Declaration") result.push({ name: node.property.startsWith("--") ? node.property : node.property.toLowerCase(), value: css.generate(node.value), important: Number(node.important) });
	});
	return result;
}

function resolve(value, variables, active = new Set()) {
	if (!/var\(/i.test(value)) return value;
	if (active.size >= 32) return "";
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
				const next = new Set(active); next.add(name);
				replacement = resolve(variables.get(name), variables, next);
			}
			if (!replacement) replacement = resolve(fallback, variables, active);
			if (!list || !item) throw new Error("Invalid SVG CSS variable.");
			list.replace(item, css.parse(replacement, { context: "value" }).children);
			return css.walk.skip;
		},
	});
	return css.generate(ast);
}
function rulesFor(root) {
	const rules = [];
	for (const element of descendants(root, "style")) {
		const ast = css.parse(element.textContent ?? "", { parseCustomProperty: true });
		ast.children.forEach(rule => {
			if (rule.type !== "Rule" || rule.prelude?.type !== "SelectorList") throw new Error("SVG styles must be standalone CSS rules.");
			const entries = declarations(css.generate(rule.block).slice(1, -1));
			rule.prelude.children.forEach(selector => {
				if (rules.length >= 2048) throw new Error("SVG stylesheet exceeds the rule budget.");
				const source = css.generate(selector);
				const { A, B, C } = calculate(source);
				rules.push({ matches: compile(source, { adapter, xmlMode: true, relativeSelector: false }), weight: [0, A, B, C], entries });
			});
		});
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
	for (const attr of Array.from(element.attributes)) if (PROPERTIES.has(attr.name)) put({ name: attr.name, value: attr.value, important: 0 }, [0, 0, 0, 0]);
	for (const rule of rules) if (rule.matches(element)) for (const entry of rule.entries) put(entry, rule.weight);
	if (element.hasAttribute("style")) for (const entry of declarations(element.getAttribute("style"))) put(entry, [1, 0, 0, 0]);
	return new Map([...values].map(([name, entry]) => [name, entry.value]));
}
function pixels(value, parent = 16) {
	const match = /^([+\-]?(?:\d*\.)?\d+)(px|pt|em|rem|%)?$/i.exec(value.trim());
	if (!match) return undefined;
	const n = Number(match[1]);
	const unit = match[2]?.toLowerCase();
	return n * (unit === "pt" ? 4 / 3 : unit === "em" ? parent : unit === "rem" ? 16 : unit === "%" ? parent / 100 : 1);
}
function transform(value) {
	if (value.trim() === "none") return "matrix(1 0 0 1 0 0)";
	const ast = css.parse(value, { context: "value" });
	return ast.children.toArray().map(node => {
		if (node.type !== "Function") throw new Error("Unsupported SVG transform.");
		const name = node.name.toLowerCase();
		const args = node.children.toArray().filter(part => part.type !== "Operator" || part.value !== ",").map(part => {
			if (part.type === "Number") return Number(part.value);
			if (part.type !== "Dimension") throw new Error("Unsupported SVG transform unit.");
			const unit = part.unit.toLowerCase(), n = Number(part.value);
			if (unit === "px") return n;
			if (name === "rotate" || name.startsWith("skew")) {
				if (unit === "deg") return n;
				if (unit === "rad") return n * 180 / Math.PI;
				if (unit === "turn") return n * 360;
				if (unit === "grad") return n * 0.9;
			}
			throw new Error("Unsupported SVG transform unit.");
		});
		if (!args.length || !args.every(Number.isFinite)) throw new Error("Invalid SVG transform.");
		if (name === "translatex" && args.length === 1) return `translate(${args[0]} 0)`;
		if (name === "translatey" && args.length === 1) return `translate(0 ${args[0]})`;
		if (name === "scalex" && args.length === 1) return `scale(${args[0]} 1)`;
		if (name === "scaley" && args.length === 1) return `scale(1 ${args[0]})`;
		const counts = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewx: [1], skewy: [1] };
		if (!counts[name]?.includes(args.length)) throw new Error("Unsupported SVG transform.");
		const canonical = name === "skewx" ? "skewX" : name === "skewy" ? "skewY" : name;
		return `${canonical}(${args.join(" ")})`;
	}).join(" ");
}
function concreteColor(value) {
	try { return Color(value); } catch { return undefined; }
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

export function terminalSvg(source, palette, { textEmPx }) {
	if (typeof source !== "string" || Buffer.byteLength(source) > MAX_BYTES || /<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("Invalid SVG document.");
	const doc = new DOMParser({ onError: () => { throw new Error("Malformed SVG XML."); } }).parseFromString(source, "image/svg+xml");
	const root = doc.documentElement;
	if (root?.localName !== "svg" || root.namespaceURI && root.namespaceURI !== NS) throw new Error("Expected an SVG root element.");
	if (!root.namespaceURI) root.setAttribute("xmlns", NS);
	if (children(doc).some(node => node.nodeType === 1 && node !== root)) throw new Error("SVG must have one root element.");
	const rules = rulesFor(root);
	const locked = themeVariables(palette);
	const records = [];
	const decorations = [];
	const visit = (element, parent, depth) => {
		if (depth > 64 || records.length >= 8192) throw new Error("SVG exceeds the element budget.");
		const tag = element.localName;
		if ((!element.namespaceURI || element.namespaceURI === NS) && ["filter", "metadata", "animate", "animateTransform", "animateMotion", "set"].includes(tag)) {
			decorations.push(element); return;
		}
		if (element.namespaceURI && element.namespaceURI !== NS || !TAGS.has(tag)) {
			if (tag === "style" && (!element.namespaceURI || element.namespaceURI === NS)) return;
			throw new Error(`Unsupported SVG element: ${tag}`);
		}
		for (const attr of Array.from(element.attributes)) {
			if (/^on/i.test(attr.localName) || attr.name === "xml:base") throw new Error("Unsafe SVG attribute.");
			if (/^(href|src)$/i.test(attr.localName) && !/^#[\p{L}\p{N}_.:-]+$/u.test(attr.value)) throw new Error("External SVG resources are unavailable.");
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
			const resolved = resolve(value, variables).trim(), keyword = resolved.toLowerCase();
			if (keyword === "inherit" || (keyword === "unset" && INHERITED.has(name))) {
				if (parent?.computed.has(name)) computed.set(name, parent.computed.get(name));
			} else if (keyword === "initial" || keyword === "unset") {
				computed.delete(name);
				if (Object.hasOwn(DEFAULTS, name)) computed.set(name, DEFAULTS[name]);
			} else if (resolved) computed.set(name, resolved);
		}
		if (own.has("font")) {
			const shorthand = computed.get("font");
			const match = /(?:^|\s)(\d+(?:\.\d+)?(?:px|pt|em|rem|%))(?:\/[^\s]+)?\s/.exec(shorthand ?? "");
			if (match && !own.has("font-size")) computed.set("font-size", match[1]);
			if (!own.has("font-weight")) computed.set("font-weight", /\bbold\b/.test(shorthand ?? "") ? "bold" : "normal");
			if (!own.has("font-style")) computed.set("font-style", /\bitalic\b/.test(shorthand ?? "") ? "italic" : "normal");
		}
		const fontSize = (computed.get("font-size") ?? "16").toLowerCase(), parentSize = parent?.size ?? 16;
		const namedSizes = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 };
		const size = fontSize === "smaller" ? parentSize / 1.2 : fontSize === "larger" ? parentSize * 1.2
			: namedSizes[fontSize] ?? pixels(fontSize, parentSize);
		if (!(size > 0 && size <= 4096)) throw new Error("Invalid SVG font size.");
		computed.set("font-size", String(size));
		if (/^currentcolor$/i.test(computed.get("color") ?? "")) computed.set("color", parent?.computed.get("color") ?? "black");
		const record = { element, tag, computed, variables, size, own };
		records.push(record);
		for (const child of children(element)) if (child.nodeType === 1) visit(child, record, depth + 1);
	};
	visit(root, undefined, 0);

	const byElement = new Map(records.map(record => [record.element, record]));
	const ancestor = (element, predicate) => {
		for (let at = element; at?.nodeType === 1; at = at.parentNode) if (predicate(at)) return true;
		return false;
	};
	const hasClass = (element, name) => (element.getAttribute("class") ?? "").split(/\s+/).includes(name);
	const isMarker = element => ancestor(element, at => at.localName === "marker" || hasClass(at, "pele-marker"));
	const shapeTop = records.filter(record => ["rect", "circle", "ellipse", "polygon"].includes(record.tag)
		&& record.element.parentNode === root).map(record => Number.parseFloat(record.computed.get("y") ?? record.element.getAttribute("y") ?? "NaN")).filter(Number.isFinite);
	const heading = records.find(record => record.tag === "text" && record.element.parentNode === root
		&& record.element.textContent?.trim() && shapeTop.length
		&& Number.parseFloat(record.computed.get("y") ?? record.element.getAttribute("y") ?? "NaN") <= Math.min(...shapeTop));
	const textRole = record => {
		let label = record;
		for (let at = record.element.parentNode; at?.nodeType === 1; at = at.parentNode) if (at.localName === "text") { label = byElement.get(at) ?? record; break; }
		if (label === heading || ancestor(record.element, at => hasClass(at, "pele-title"))) return "title";
		if (record.size < records[0].size || ancestor(record.element, at => hasClass(at, "pele-edge-label") || hasClass(at, "pele-cluster-label"))) return "muted";
		return "text";
	};
	const strokeRole = record => {
		if (isMarker(record.element) || ["marker-start", "marker-mid", "marker-end"].some(name => /^url\(/.test(record.computed.get(name) ?? ""))) return "edge";
		if (ancestor(record.element, at => hasClass(at, "pele-edge"))) return "edge";
		if (record.tag === "path" && !/[zZ]\s*$/.test(record.computed.get("d") ?? record.element.getAttribute("d") ?? "")) return "edge";
		return ["line", "polyline"].includes(record.tag) ? "edge" : "border";
	};
	const visibleText = records.some(record => record.tag === "text" && record.element.textContent?.trim());
	const contextualColors = new Set(records.map(record => concreteColor(record.computed.get("color"))).filter(color => color && color.saturationl() >= 10).map(color => color.hex()));
	const paletteColors = new Set(Object.values(palette).map(value => concreteColor(value)?.hex().toLowerCase()).filter(Boolean));
	const categories = new Map();
	const series = Array.from({ length: 6 }, (_, index) => palette[`c${index + 1}`]);
	const categoryColor = original => {
		const used = new Set(categories.values());
		const available = series.filter(color => !used.has(color));
		const hue = original.hue();
		const distance = color => {
			const difference = Math.abs(Color(color).hue() - hue);
			return Math.min(difference, 360 - difference);
		};
		return (available.length ? available : series).reduce((best, color) => distance(color) < distance(best) ? color : best);
	};
	const paint = (value, role, preserveMask, contextColor = "black", contextual = false) => {
		if (/^(none|transparent)$/i.test(value)) return value.toLowerCase();
		const symbolic = /^currentcolor$/i.test(value);
		if (symbolic) {
			if (contextual && !preserveMask) return "currentColor";
			value = contextColor;
		}
		if (/^url\(\s*['"]?#[\p{L}\p{N}_.:-]+['"]?\s*\)$/u.test(value)) return value;
		const original = concreteColor(value);
		if (!original) throw new Error(`Unsupported SVG paint: ${value}`);
		if (preserveMask) return original.rgb().string();
		const key = original.hex().toLowerCase();
		const rgb = original.rgb().array();
		const chroma = Math.max(...rgb) - Math.min(...rgb);
		const matches = values => values.some(value => concreteColor(value)?.hex().toLowerCase() === key);
		const roles = { title: palette.accent, text: palette.fg, muted: palette.muted,
			border: palette.border, rule: palette.rule, edge: palette.edge ?? palette.accent };
		let target;
		if (Object.hasOwn(roles, role) && matches([palette.frame])) target = roles[role];
		else if (chroma < 24 || (symbolic && contextualColors.size <= 1)) {
			const themeStroke = !symbolic && ["border", "rule", "edge"].includes(role) && matches([palette.border, palette.rule]);
			const secondary = role === "text" && matches([palette.muted, palette.dim]);
			target = themeStroke || secondary ? original : roles[role]
				?? (matches([palette.bg, palette.surface, palette.panel]) ? original : original.lightness() > 85 ? palette.bg : palette.surface);
		} else if (paletteColors.has(key)) target = original;
		else {
			if (!categories.has(key)) categories.set(key, categoryColor(original));
			target = categories.get(key);
		}
		return Color(target).alpha(original.alpha()).rgb().string();
	};
	const isInside = (element, name) => {
		for (let at = element; at?.nodeType === 1; at = at.parentNode) if (at.localName === name) return true;
		return false;
	};
	const references = new Set(records.filter(record => record.tag === "use").map(record =>
		record.element.getAttribute("href") || record.element.getAttribute("xlink:href")));
	const reusable = element => {
		for (let at = element; at?.nodeType === 1; at = at.parentNode) if (at.localName === "defs" || at.hasAttribute("id") && references.has(`#${at.getAttribute("id")}`)) return true;
		return false;
	};
	for (const record of records) {
		const { element, tag, computed, size, own } = record;
		const marker = isMarker(element), mask = isInside(element, "mask"), contextual = reusable(element) && !marker;
		for (const attr of Array.from(element.attributes)) if (PROPERTIES.has(attr.name) || attr.name === "style" || attr.name === "filter") element.removeAttribute(attr.name);
		for (const [name, value] of computed) {
			if (name === "font" || name === "font-family") continue;
			if (contextual && INHERITED.has(name) && !own.has(name) && !(own.has("font") && name.startsWith("font-"))) continue;
			if (/url\s*\(/i.test(value) && !/^url\(\s*['"]?#[\p{L}\p{N}_.:-]+['"]?\s*\)$/u.test(value)) throw new Error("External SVG resources are unavailable.");
			let output = name === "transform" ? transform(value) : value;
			if (name === "d" && /^path\(/i.test(value)) {
				const path = css.parse(value, { context: "value" }).children.first;
				if (path?.type !== "Function" || path.children.first?.type !== "String") throw new Error("Unsupported SVG CSS path.");
				output = path.children.first.value;
			}
			if (["fill", "stroke", "stop-color", "color"].includes(name)) {
				const role = marker ? "edge" : name === "stroke" ? strokeRole(record)
					: ["text", "tspan", "textPath"].includes(tag) ? textRole(record)
						: name === "color" || (tag === "path" && !visibleText) ? "text" : "fill";
				output = paint(value, role, mask, computed.get("color"), contextual);
			}
			if (name === "stroke-width" && !isInside(element, "mask")) {
				const stroke = pixels(value, size);
				if (stroke !== undefined && stroke > 0) output = String(Math.max(size * STROKE_BAND.min, Math.min(size * STROKE_BAND.max, stroke)));
			}
			if (name === "stroke-linejoin") output = FIGURE_CORNERS.join;
			if (name === "stroke-linecap") output = FIGURE_CORNERS.cap;
			element.setAttribute(name, output);
		}
		element.setAttribute("font-family", FIGURE_FONT);
		if (tag === "rect") {
			for (const name of ["rx", "ry"]) if (element.hasAttribute(name)) element.setAttribute(name, String(FIGURE_CORNERS.radius));
		}
	}
	for (const decoration of decorations) decoration.parentNode.removeChild(decoration);
	for (const style of descendants(root, "style")) style.parentNode.removeChild(style);
	const viewBox = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
	const box = viewBox?.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0 ? viewBox : undefined;
	const widthValue = root.getAttribute("width") ?? "", heightValue = root.getAttribute("height") ?? "";
	const explicitWidth = widthValue.trim().endsWith("%") ? undefined : pixels(widthValue, records[0].size);
	const explicitHeight = heightValue.trim().endsWith("%") ? undefined : pixels(heightValue, records[0].size);
	const width = explicitWidth ?? (explicitHeight && box ? explicitHeight * box[2] / box[3] : box?.[2]);
	const height = explicitHeight ?? (explicitWidth && box ? explicitWidth * box[3] / box[2] : box?.[3]);
	if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error("SVG requires a positive viewBox or explicit dimensions.");
	if (!box) root.setAttribute("viewBox", `0 0 ${width} ${height}`);
	root.setAttribute("width", String(width)); root.setAttribute("height", String(height));
	const title = descendants(root, "title")[0]?.textContent?.trim() || UNTITLED_FIGURE;
	const svg = new XMLSerializer().serializeToString(root);
	if (Buffer.byteLength(svg) > MAX_BYTES) throw new Error("Styled SVG exceeds the 2 MiB limit.");
	if (!(Number.isFinite(textEmPx) && textEmPx > 0)) throw new Error("Invalid SVG text scale.");
	const aspect = root.getAttribute("preserveAspectRatio") ?? "";
	const rootScale = !box ? 1 : aspect.includes("none") ? height / box[3]
		: (aspect.includes("slice") ? Math.max : Math.min)(width / box[2], height / box[3]);
	return { svg, width, height, textEmPx: textEmPx * rootScale, title };
}
