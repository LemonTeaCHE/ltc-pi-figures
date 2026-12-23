import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { FIGURE_FONT } from "./figure-font.mjs";
import { figureFrame } from "./figure-rules.mjs";
import { fitsFigureRaster, FIGURE_BUDGET, FIGURE_RASTER_LIMITS } from "./figure-sizing.mjs";

export const UNTITLED_FIGURE = "SVG";

const NS = "http://www.w3.org/2000/svg";

function estimateMonoWidth(text, fontSize) {
	let units = 0;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		units += code > 0xff ? 1.05 : 0.62;
	}
	return Math.ceil(units * fontSize);
}

export function presentFigure(natural, palette, em, textEm = em, options = {}) {
	if (typeof natural.svg !== "string" || Buffer.byteLength(natural.svg) > FIGURE_BUDGET.svgBytes
		|| /<!DOCTYPE|<!ENTITY/i.test(natural.svg)
		|| ![natural.width, natural.height, em, textEm].every(value => Number.isFinite(value) && value > 0)) throw new Error("Invalid figure viewport.");
	const scale = natural.textEmPx === undefined ? 1 : textEm / natural.textEmPx;
	if (!(Number.isFinite(scale) && scale > 0)) throw new Error("Invalid figure text scale.");
	const { padding, stroke } = figureFrame(em);
	const contentWidth = Math.ceil(natural.width * scale), contentHeight = Math.ceil(natural.height * scale);
	const rawBadge = typeof natural.badge === "string" && natural.badge.trim() ? natural.badge.trim().slice(0, 28) : UNTITLED_FIGURE;
	const tagSize = Math.max(11, Math.round(em * 0.72));
	const inset = stroke / 2;
	const wantsFrame = options.frame !== false;

	let padX = Math.round(padding), padY = Math.round(padding);
	if (fitsFigureRaster(contentWidth, contentHeight)) {
		padX = Math.floor(Math.min(padX, Math.max(0, (FIGURE_RASTER_LIMITS.figure.width - contentWidth) / 2)));
		padY = Math.floor(Math.min(padY, Math.max(0, (FIGURE_RASTER_LIMITS.figure.height - contentHeight) / 2)));
		if (!fitsFigureRaster(Math.ceil(contentWidth + padX * 2), Math.ceil(contentHeight + padY * 2))) padX = padY = 0;
	}

	const width = Math.ceil(natural.width * scale + padX * 2);
	const armBase = Math.min(Math.round(em * 0.52), Math.floor(Math.min(width, contentHeight + padY * 2) * 0.12));
	const dotSize = Math.max(4, Math.round(tagSize * 0.44));
	const tagGap = Math.max(4, Math.round(tagSize * 0.42));
	const tagPadX = Math.max(6, Math.round(tagSize * 0.65));
	const tagTextW = estimateMonoWidth(rawBadge, tagSize);
	const tagBoxW = tagPadX * 2 + dotSize + tagGap + tagTextW;
	const tagBoxH = Math.max(18, Math.round(tagSize * 1.6));
	const showBadge = wantsFrame && padY >= Math.round(em * 0.5) && tagBoxW + Math.max(4, armBase) + 12 < width;

	let padTop = showBadge ? Math.max(padY, Math.round(tagBoxH + em * 0.55)) : padY;
	if (showBadge && !fitsFigureRaster(width, Math.ceil(natural.height * scale + padTop + padY))) {
		padTop = padY;
	}
	const height = Math.ceil(natural.height * scale + padTop + padY);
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
	const content = element("g", { transform: `translate(${padX} ${padTop}) scale(${scale})`, "data-figure-role": "content" });
	doc.replaceChild(root, source);
	if (wantsFrame) {
		root.appendChild(element("rect", {
			x: 0, y: 0, width, height,
			fill: palette.bg, stroke: "none", "data-figure-role": "canvas",
		}));
	}
	content.appendChild(source);
	root.appendChild(content);
	if (wantsFrame) {
		const right = width - inset;
		const bottom = height - inset;
		if (showBadge) {
			const tagGroup = element("g", { "data-figure-role": "frame-badge" });
			const tabRight = inset + tagBoxW;
			const tabBottom = inset + tagBoxH;
			tagGroup.appendChild(element("rect", {
				x: inset,
				y: inset,
				width: tagBoxW,
				height: tagBoxH,
				fill: palette.panel ?? palette.surface ?? palette.bg,
				stroke: "none",
				"shape-rendering": "crispEdges",
			}));
			tagGroup.appendChild(element("path", {
				d: `M${inset},${tabBottom} H${tabRight} V${inset}`,
				fill: "none",
				stroke: palette.frame,
				"stroke-width": stroke,
				"shape-rendering": "crispEdges",
			}));
			tagGroup.appendChild(element("rect", {
				x: inset + tagPadX,
				y: Math.round(inset + (tagBoxH - dotSize) / 2),
				width: dotSize,
				height: dotSize,
				fill: palette.accent,
				stroke: "none",
				"shape-rendering": "crispEdges",
			}));
			const label = element("text", {
				x: Math.round(inset + tagPadX + dotSize + tagGap),
				y: Math.round(inset + tagBoxH / 2 + tagSize * 0.34),
				fill: palette.muted,
				"font-family": FIGURE_FONT,
				"font-size": tagSize,
				"font-weight": "bold",
			});
			label.appendChild(doc.createTextNode(rawBadge));
			tagGroup.appendChild(label);
			root.appendChild(tagGroup);
		}
		root.appendChild(element("rect", {
			x: inset, y: inset, width: Math.max(0, width - stroke), height: Math.max(0, height - stroke),
			fill: "none", stroke: palette.frame, "stroke-width": stroke,
			"shape-rendering": "crispEdges", "data-figure-role": "frame",
		}));
		const arm = Math.min(Math.round(em * 0.52), Math.floor(Math.min(width, height) * 0.12));
		if (arm >= 4) {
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
				"stroke-width": stroke,
				"stroke-linecap": "square",
				"stroke-linejoin": "miter",
				"shape-rendering": "crispEdges",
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
