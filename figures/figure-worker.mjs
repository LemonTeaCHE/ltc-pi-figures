import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { figureFontOptions } from "../shared/figure-font.mjs";
import { fitsFigureRaster, FIGURE_BUDGET, FIGURE_RASTER_LIMITS } from "../shared/figure-sizing.mjs";
import { svgGeometryRisk } from "../shared/figure-geometry.mjs";

const reply = (message, transfer) => process.send?.(message, undefined, undefined, transfer);
process.on("disconnect", () => process.exit(0));

function padSvg(svg, width, height, canvas) {
	const doc = new DOMParser({ onError: () => { throw new Error("svg"); } }).parseFromString(svg, "image/svg+xml");
	const root = doc.documentElement;
	if (root?.localName !== "svg") throw new Error("svg");
	const frame = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
	frame.setAttribute("width", String(canvas.widthPx)); frame.setAttribute("height", String(canvas.heightPx));
	frame.setAttribute("viewBox", `0 0 ${canvas.widthPx} ${canvas.heightPx}`);
	const view = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
	const dimension = (name, fallback) => {
		const value = Number((root.getAttribute(name) ?? "").replace(/px$/, ""));
		return Number.isFinite(value) && value > 0 ? value : fallback;
	};
	const sourceWidth = dimension("width", view?.[2] > 0 ? view[2] : width);
	const sourceHeight = dimension("height", view?.[3] > 0 ? view[3] : height);
	if (Math.ceil(sourceHeight * width / sourceWidth) > height + 1) throw new Error("size");
	root.setAttribute("width", String(sourceWidth)); root.setAttribute("height", String(sourceHeight));
	root.setAttribute("x", "0"); root.setAttribute("y", "0"); root.setAttribute("overflow", "hidden");
	const content = doc.createElementNS("http://www.w3.org/2000/svg", "g");
	content.setAttribute("transform", `scale(${width / sourceWidth})`);
	doc.replaceChild(frame, root); content.appendChild(root); frame.appendChild(content);
	return new XMLSerializer().serializeToString(doc);
}

function renderable(renderer, outputWidth, outputHeight, profile) {
	if (!(renderer.width >= 1) || !(renderer.height >= 1)) return false;
	const projected = Math.ceil(renderer.height * outputWidth / renderer.width);
	return Number.isFinite(projected) && projected >= 1 && projected <= outputHeight + 1 && fitsFigureRaster(outputWidth, projected, profile);
}

async function present(natural, input) {
	const { presentFigure, UNTITLED_FIGURE } = await import("../shared/figure-presentation.mjs");
	const prepared = presentFigure(natural, input.palette, input.em, input.textEm, input);
	return { ...prepared, title: prepared.title ?? UNTITLED_FIGURE };
}

let modulePromise;
process.on("message", async ({ id, svg, widthPx, heightPx, profile, input, canvas, sixel }) => {
	try {
		if (profile === "compose") {
			const { layout, presentation } = input;
			let natural;
			if (layout.kind === "svg") {
				const { prepareSvg } = await import("../shared/diagram-svg.mjs");
				natural = prepareSvg(layout.input);
			} else {
				const { prepareDiagram } = await import("../shared/diagram-svg.mjs");
				natural = prepareDiagram(layout.input);
			}
			reply({ id, phase: "presentation" });
			reply({ id, prepared: await present(natural, presentation) });
			return;
		}
		if (profile === "mermaid-text") {
			const { renderMermaidText } = await import("./mermaid-engine.mjs");
			reply({ id, result: renderMermaidText(input) });
			return;
		}
		if (profile === "present") {
			reply({ id, prepared: await present(input.natural, input) });
			return;
		}
		if (profile !== "figure") throw new Error("profile");
		if (typeof svg !== "string" || Buffer.byteLength(svg) > FIGURE_BUDGET.svgBytes
			|| !Number.isInteger(widthPx) || !Number.isInteger(heightPx)
			|| !fitsFigureRaster(widthPx, heightPx, profile)) throw new Error("size");
		if (canvas && (!Number.isInteger(canvas.widthPx) || !Number.isInteger(canvas.heightPx)
			|| canvas.widthPx < widthPx || canvas.heightPx < heightPx
			|| !fitsFigureRaster(canvas.widthPx, canvas.heightPx, profile))) throw new Error("size");
		const outputWidth = canvas?.widthPx ?? widthPx, outputHeight = canvas?.heightPx ?? heightPx;
		if (svgGeometryRisk(svg, { widthPx: outputWidth, heightPx: outputHeight, pixels: FIGURE_RASTER_LIMITS[profile].pixels })) {
			reply({ id, error: "geometry" }); return;
		}
		const document = canvas ? padSvg(svg, widthPx, heightPx, canvas) : svg;
		modulePromise ??= import("@resvg/resvg-js");
		let Resvg;
		try { ({ Resvg } = await modulePromise); }
		catch { reply({ id, error: "dependency" }); return; }
		const renderer = new Resvg(document, {
			fitTo: { mode: "width", value: outputWidth },
			font: figureFontOptions(document),
		});
		if (!renderable(renderer, outputWidth, outputHeight, profile)) {
			reply({ id, error: "geometry" }); return;
		}
		const rendered = renderer.render();
		if (!fitsFigureRaster(rendered.width, rendered.height, profile)) throw new Error("size");
		const png = new Uint8Array(rendered.asPng());
		if (profile === "figure" && png.byteLength > 4 * 1024 * 1024) throw new Error("size");
		let sixelStrips;
		if (sixel && Number.isFinite(sixel.cellHeightPx) && sixel.cellHeightPx >= 1) {
			const { encodeSixelRows } = await import("../shared/sixel.mjs");
			sixelStrips = encodeSixelRows(rendered.pixels, rendered.width, rendered.height, sixel.cellHeightPx).strips;
		}
		reply({ id, png, widthPx: rendered.width, heightPx: rendered.height, sixel: sixelStrips }, [png.buffer]);
	} catch {
		reply({ id, error: "raster" });
	}
});
