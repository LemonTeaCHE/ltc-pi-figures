import type { FigureComponent, FigureDocument, TableCell, TableComponent } from "./schema.ts";
import { box, contentWidth, drawing, num, own, paragraph, rule, status, translate, xml, type Block, type Drawing, type FigureRenderOptions } from "./drawing.ts";
import { measurePlot, renderPlot } from "./plot.ts";
import { renderGraph } from "./graph.ts";
import { allocateTracks, packRows, type Measure } from "./layout.ts";

export interface RenderedFigure { svg: string; width: number; height: number; textEmPx: number }

export function renderFigure(document: FigureDocument, options: FigureRenderOptions): RenderedFigure {
	const d = drawing(options);
	const limit = Math.max(d.char, Math.floor(options.width) - d.pad * 2);
	const engine = layoutEngine(d, limit);
	const measured = engine.measure(document.body);
	const assigned = Math.min(limit, Math.max(d.char, measured.preferred, d.minimum(document.title)));
	const body = engine.arrange(document.body, assigned);
	const width = Math.max(assigned, body.width);
	const title = paragraph(document.title, width, d, "fg", "middle");
	const bodyY = title.height + d.pad;
	const height = bodyY + body.height;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(width)} ${num(height)}" font-family="${xml(d.font)}" font-size="${num(d.em)}">`
		+ `<title>${xml(document.title)}</title><desc>${xml(document.description ?? document.title)}</desc>`
		+ translate(title, 0, 0) + translate(body, 0, bodyY) + `</svg>`;
	return { svg, width: Number(num(width)), height: Number(num(height)), textEmPx: d.em };
}

function layoutEngine(d: Drawing, limit: number) {
	const measurements = new Map<FigureComponent, Measure>();
	const stretch = new WeakMap<Block, (height: number) => Block>();
	const graphs = new Map<FigureComponent, Map<number, Block>>();
	const graph = (node: Extract<FigureComponent, { type: "graph" }>, width: number): Block => {
		let cache = graphs.get(node);
		if (!cache) { cache = new Map(); graphs.set(node, cache); }
		let block = cache.get(width);
		if (!block) { block = renderGraph(node, width, d); cache.set(width, block); }
		return block;
	};
	const prose = (value: string): Measure => ({ minimum: d.minimum(value), preferred: contentWidth(value, d) });
	const columnMeasure = (children: FigureComponent[]): Measure => {
		return children.reduce((size, child) => {
			const value = measure(child);
			return { minimum: Math.max(size.minimum, value.minimum), preferred: Math.max(size.preferred, value.preferred) };
		}, { minimum: 0, preferred: 0 });
	};
	const measure = (node: FigureComponent): Measure => {
		const cached = measurements.get(node);
		if (cached) return cached;
		let value: Measure;
		switch (node.type) {
			case "text": value = prose(node.value); break;
			case "status": {
				const width = contentWidth(node.label, d) + d.statusLead;
				value = { minimum: width, preferred: width }; break;
			}
			case "table": {
				const tracks = tableTracks(node, d);
				const gap = Math.max(0, tracks.length - 1) * d.columnGap;
				value = { minimum: tracks.reduce((sum, track) => sum + track.minimum, gap), preferred: tracks.reduce((sum, track) => sum + track.preferred, gap) }; break;
			}
			case "plot": value = measurePlot(node, d); break;
			case "graph": {
				const block = graph(node, limit);
				value = { minimum: block.width, preferred: block.width }; break;
			}
			case "group": {
				const body = columnMeasure(node.children), title = prose(node.title ?? "");
				value = { minimum: Math.max(body.minimum, title.minimum) + d.pad * 2,
					preferred: Math.max(body.preferred, title.preferred) + d.pad * 2 }; break;
			}
			case "stack": {
				if (node.axis === "column") value = columnMeasure(node.children);
				else value = { minimum: Math.max(0, ...node.children.map(child => measure(child).minimum)),
					preferred: node.children.reduce((sum, child) => sum + measure(child).preferred, Math.max(0, node.children.length - 1) * d.pad) };
				break;
			}
		}
		measurements.set(node, value);
		return value;
	};
	const column = (children: FigureComponent[], width: number): Block => {
		let y = 0, used = width;
		const parts: string[] = [];
		for (const child of children) {
			const block = arrange(child, width);
			if (parts.length) y += d.pad;
			parts.push(translate(block, 0, y)); y += block.height;
			used = Math.max(used, block.width);
		}
		return { svg: parts.join(""), width: used, height: y };
	};
	const arrange = (node: FigureComponent, width: number): Block => {
		width = Math.max(d.char, width);
		switch (node.type) {
			case "text": return paragraph(node.value, width, d, node.role === "body" ? "fg" : node.role === "caption" ? "muted" : "dim");
			case "status": return status(node.label, node.tone, width, d);
			case "table": return table(node, width, d);
			case "plot": return renderPlot(node, width, d);
			case "graph": {
				const block = graph(node, width);
				return { ...block, width: Math.max(width, block.width), svg: translate(block, Math.max(0, (width - block.width) / 2), 0) };
			}
			case "stack": {
				if (node.axis === "column") return column(node.children, width);
				const measures = node.children.map(measure);
				const rows = packRows(measures.map(size => size.preferred), width, d.pad);
				let y = 0, used = 0;
				const parts: string[] = [];
				for (const indices of rows) {
					const tracks = indices.map(index => {
						const size = measures[index]!;
						const preferred = Math.min(width, size.preferred);
						return { minimum: Math.min(preferred, size.minimum), preferred,
							grow: ["group", "table", "plot", "stack"].includes(node.children[index]!.type) ? 1 : 0 };
					});
					const widths = allocateTracks(tracks, width, d.pad);
					const natural = indices.map((index, at) => arrange(node.children[index]!, widths[at]!));
					const height = Math.max(0, ...natural.map(block => block.height));
					const blocks = natural.map(block => stretch.get(block)?.(height) ?? block);
					let x = 0;
					blocks.forEach((block, at) => {
						parts.push(translate(block, x, y)); used = Math.max(used, x + block.width);
						x += Math.max(block.width, widths[at]!) + d.pad;
					});
					y += height + d.pad;
				}
				return { svg: parts.join(""), width: used, height: Math.max(0, y - d.pad) };
			}
			case "group": {
				const pad = Math.min(d.pad, width / 4), inner = Math.max(d.char, width - pad * 2);
				const header = paragraph(node.title ?? "", inner, d, "accent");
				const headerHeight = node.title === undefined ? 0 : header.height;
				const bodyY = headerHeight + pad;
				const body = column(node.children, inner);
				const used = Math.max(width, body.width + pad * 2, header.width + pad * 2);
				const content = (node.title === undefined ? "" : translate(header, pad, 0)) + translate(body, pad, bodyY);
				const frameAt = (height: number): Block => {
					const left = d.stroke / 2, right = used - d.stroke / 2, bottom = height - d.stroke / 2;
					const top = headerHeight / 2 || d.stroke / 2;
					const frame = node.title === undefined ? box(left, top, used - d.stroke, height - d.stroke, d)
						: rule(left, top, pad / 2, top, d, "border")
							+ rule(Math.min(right, pad + header.width + pad / 2), top, right, top, d, "border")
							+ rule(left, top, left, bottom, d, "border") + rule(right, top, right, bottom, d, "border")
							+ rule(left, bottom, right, bottom, d, "border");
					return { width: used, height, svg: frame + content };
				};
				const block = frameAt(bodyY + body.height + pad);
				stretch.set(block, height => height > block.height ? frameAt(height) : block);
				return block;
			}
		}
	};
	return { measure, arrange };
}

function cellString(value: TableCell | undefined): string {
	if (value === null || value === undefined) return "—";
	return typeof value === "object" ? value.label : String(value);
}
function cellBlock(value: TableCell | undefined, width: number, d: Drawing, number = false): Block {
	return value !== null && typeof value === "object" ? status(value.label, value.tone, width, d) : paragraph(cellString(value), width, d, "fg", number ? "end" : "start");
}
function tableTracks(node: TableComponent, d: Drawing) {
	return node.columns.map(col => {
		const lead = col.kind === "status" ? d.statusLead : 0;
		const values = node.rows.map(row => cellString(own(row, col.key) as TableCell));
		const preferred = Math.max(contentWidth(col.label, d), ...values.map(value => contentWidth(value, d) + lead));
		const minimum = Math.max(d.char, contentWidth(col.label, d), ...values.map(value => (col.kind === "number" ? contentWidth(value, d) : d.minimum(value)) + lead));
		return { minimum, preferred: Math.max(minimum, preferred), grow: col.kind === "number" ? 0 : 1 };
	});
}
function table(node: TableComponent, width: number, d: Drawing): Block {
	if (!node.columns.length) return { svg: "", width: 0, height: 0 };
	const tracks = tableTracks(node, d), gap = d.columnGap;
	const minimum = tracks.reduce((sum, track) => sum + track.minimum, gap * (tracks.length - 1));
	if (minimum > width) {
		let y = 0;
		const parts: string[] = [];
		for (const row of node.rows) {
			if (y) { parts.push(rule(0, y, width, y, d)); y += d.pad; }
			for (const col of node.columns) {
				const heading = paragraph(col.label, width, d, "muted");
				parts.push(translate(heading, 0, y)); y += heading.height;
				const body = cellBlock(own(row, col.key) as TableCell, Math.max(d.char, width - d.pad), d, col.kind === "number");
				parts.push(translate(body, d.pad, y)); y += body.height + d.pad;
			}
		}
		if (!node.rows.length) for (const col of node.columns) {
			const heading = paragraph(col.label, width, d, "muted"); parts.push(translate(heading, 0, y)); y += heading.height;
		}
		return { svg: parts.join(""), width, height: y };
	}
	const widths = allocateTracks(tracks, width, gap);
	const parts: string[] = [];
	let y = 0;
	const row = (blocks: Block[]) => {
		let x = 0;
		blocks.forEach((block, index) => { parts.push(translate(block, x, y)); x += widths[index]! + gap; });
		y += Math.max(0, ...blocks.map(block => block.height)) + d.pad;
		parts.push(rule(0, y, width, y, d)); y += d.pad;
	};
	row(node.columns.map((col, index) => paragraph(col.label, widths[index]!, d, "muted", col.kind === "number" ? "end" : "start")));
	for (const values of node.rows) row(node.columns.map((col, index) => cellBlock(own(values, col.key) as TableCell, widths[index]!, d, col.kind === "number")));
	return { svg: parts.join(""), width, height: y };
}
