import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { figureFrame } from "./figure-rules.mjs";
import { fitsFigureRaster, FIGURE_BUDGET, FIGURE_RASTER_LIMITS } from "./figure-sizing.mjs";

export const UNTITLED_FIGURE = "SVG";

const NS = "http://www.w3.org/2000/svg";

export function presentFigure(natural, palette, em, textEm = em, options = {}) {
	if (typeof natural.svg !== "string" || Buffer.byteLength(natural.svg) > FIGURE_BUDGET.svgBytes
		|| /<!DOCTYPE|<!ENTITY/i.test(natural.svg)
		|| ![natural.width, natural.height, em, textEm].every(value => Number.isFinite(value) && value > 0)) throw new Error("Invalid figure viewport.");
	const scale = natural.textEmPx === undefined ? 1 : textEm / natural.textEmPx;
	if (!(Number.isFinite(scale) && scale > 0)) throw new Error("Invalid figure text scale.");
	const { padding, stroke } = figureFrame(em);
	const contentWidth = Math.ceil(natural.width * scale), contentHeight = Math.ceil(natural.height * scale);
	let padX = padding, padY = padding;
	if (fitsFigureRaster(contentWidth, contentHeight)) {
		padX = Math.min(padding, Math.max(0, (FIGURE_RASTER_LIMITS.figure.width - contentWidth) / 2));
		padY = Math.min(padding, Math.max(0, (FIGURE_RASTER_LIMITS.figure.height - contentHeight) / 2));
		if (!fitsFigureRaster(Math.ceil(contentWidth + padX * 2), Math.ceil(contentHeight + padY * 2))) padX = padY = 0;
	}
	const width = Math.ceil(natural.width * scale + padX * 2);
	const height = Math.ceil(natural.height * scale + padY * 2);
	const doc = new DOMParser({ onError: () => { throw new Error("Invalid figure SVG."); } }).parseFromString(natural.svg, "image/svg+xml");
	const source = doc.documentElement;
	if (source?.localName !== "svg") throw new Error("Expected a figure SVG.");
	const element = (tag, attributes) => {
		const node = doc.createElementNS(NS, tag);
		for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
		return node;
	};
	const root = element("svg", { width, height, viewBox: `0 0 ${width} ${height}` });
	source.setAttribute("width", String(natural.width)); source.setAttribute("height", String(natural.height));
	source.setAttribute("x", "0"); source.setAttribute("y", "0");
	const content = element("g", { transform: `translate(${padX} ${padY}) scale(${scale})`, "data-figure-role": "content" });
	doc.replaceChild(root, source);
	if (options.frame !== false) {
		root.appendChild(element("rect", {
			x: 0, y: 0, width, height,
			fill: palette.bg, stroke: "none", "data-figure-role": "canvas",
		}));
	}
	content.appendChild(source);
	root.appendChild(content);
	if (options.frame !== false) {
		const inset = stroke / 2;
		root.appendChild(element("rect", {
			x: inset, y: inset, width: Math.max(0, width - stroke), height: Math.max(0, height - stroke),
			fill: "none", stroke: palette.frame, "stroke-width": stroke, "data-figure-role": "frame",
		}));
		const arm = Math.min(Math.round(em * 0.52), Math.floor(Math.min(width, height) * 0.12));
		if (arm >= 4) {
			const right = width - inset;
			const bottom = height - inset;
			const corners = [
				`M${inset},${inset + arm} V${inset} H${inset + arm}`,
				`M${right - arm},${inset} H${right} V${inset + arm}`,
				`M${inset},${bottom - arm} V${bottom} H${inset + arm}`,
				`M${right - arm},${bottom} H${right} V${bottom - arm}`,
			].join(" ");
			root.appendChild(element("path", {
				d: corners,
				fill: "none",
				stroke: palette.frameCorner ?? palette.axis ?? palette.frame,
				"stroke-width": Number((stroke * 1.15).toFixed(2)),
				"stroke-linecap": "square",
				"stroke-linejoin": "miter",
				"data-figure-role": "frame-corners",
			}));
		}
	}
	return {
		...natural,
		svg: new XMLSerializer().serializeToString(doc),
		width,
		height,
		textEmPx: natural.textEmPx === undefined ? undefined : textEm,
	};
}
