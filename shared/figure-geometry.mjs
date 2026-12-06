import { DOMParser } from "@xmldom/xmldom";

const MAX_NODES = 100_000;
const MAX_TILE_PX = 8_192;
const MAX_PRIMITIVE = 4_096;
const REGION_MARGIN_PX = 4_096;
const REGION_SPAN_FACTOR = 4;
const REGION_AREA_FACTOR = 4;
const MIN_REGION_AREA_FACTOR = 64;

function length(value) {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	const fraction = text.endsWith("%");
	const number = Number.parseFloat(text.replace(/%$/, "").replace(/px$/, ""));
	if (!Number.isFinite(number)) return undefined;
	return fraction ? number / 100 : number;
}

function attributes(element, names) {
	const values = {};
	for (const name of names) {
		if (!element.hasAttribute(name)) continue;
		const parsed = length(element.getAttribute(name));
		if (parsed === undefined) return undefined;
		values[name] = parsed;
	}
	return values;
}

function rootWidth(element) {
	const width = length(element.getAttribute("width"));
	if (width !== undefined && width > 0) return width;
	const viewBox = (element.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
	return viewBox.length === 4 && Number.isFinite(viewBox[2]) && viewBox[2] > 0 ? viewBox[2] : 0;
}

function pixels(value, userSpace, scale, canvas) {
	return value * (userSpace ? scale : canvas);
}

function regionRisk(values, userSpace, scale, canvas, bounds) {
	for (const axis of ["x", "y", "width", "height"]) {
		if (values[axis] === undefined) continue;
		if (Math.abs(pixels(values[axis], userSpace, scale, canvas)) > bounds.span) return true;
	}
	if (values.width === undefined || values.height === undefined) return false;
	const width = pixels(values.width, userSpace, scale, canvas);
	const height = pixels(values.height, userSpace, scale, canvas);
	return width * height > bounds.area;
}

export function svgGeometryRisk(svg, { widthPx, heightPx, pixels: budget }) {
	if (typeof svg !== "string" || !(widthPx >= 1) || !(heightPx >= 1)) return "canvas";
	let root;
	let elements;
	try {
		const doc = new DOMParser({ onError: () => { throw new Error("xml"); } }).parseFromString(svg, "image/svg+xml");
		root = doc?.documentElement;
		elements = root ? Array.from(doc.getElementsByTagName("*")) : [];
	} catch {
		return undefined;
	}
	if (root?.localName !== "svg" || !elements.length || elements[0] !== root) return undefined;
	if (elements.length > MAX_NODES) return "nodes";

	const canvas = Math.max(widthPx, heightPx);
	const area = widthPx * heightPx;
	const scale = widthPx / Math.max(1, rootWidth(root));
	const bounds = {
		span: canvas * REGION_SPAN_FACTOR + REGION_MARGIN_PX,
		area: Math.max((budget > 0 ? budget : area) * REGION_AREA_FACTOR, area * MIN_REGION_AREA_FACTOR),
	};

	for (const element of elements) {
		const tag = element.localName;
		if (tag === "filter" || tag === "mask") {
			const values = attributes(element, ["x", "y", "width", "height"]);
			if (!values) return tag;
			const userSpace = (tag === "filter" ? element.getAttribute("filterUnits") : element.getAttribute("maskUnits")) === "userSpaceOnUse";
			if (regionRisk(values, userSpace, scale, canvas, bounds)) return tag;
			continue;
		}
		if (tag === "pattern") {
			const values = attributes(element, ["width", "height"]);
			if (!values) return tag;
			const userSpace = element.getAttribute("patternUnits") === "userSpaceOnUse";
			const width = pixels(values.width ?? 0, userSpace, scale, canvas);
			const height = pixels(values.height ?? 0, userSpace, scale, canvas);
			if (width > MAX_TILE_PX || height > MAX_TILE_PX || width * height > bounds.area) return tag;
			continue;
		}
		if (tag === "marker") {
			const values = attributes(element, ["markerWidth", "markerHeight"]);
			if (!values) return tag;
			if (Object.values(values).some(value => value > MAX_TILE_PX)) return tag;
			continue;
		}
		const primitive = tag === "feGaussianBlur" ? attributes(element, ["stdDeviation"])
			: tag === "feMorphology" ? attributes(element, ["radius"])
				: tag === "feDisplacementMap" ? attributes(element, ["scale"])
					: undefined;
		if (primitive) {
			if (Object.values(primitive).some(value => Math.abs(value) > MAX_PRIMITIVE)) return "primitive";
			continue;
		}
		if (element.hasAttribute("stroke-width")) {
			const stroke = length(element.getAttribute("stroke-width"));
			if (stroke !== undefined && stroke * scale > MAX_PRIMITIVE) return "stroke";
		}
	}
	return undefined;
}
