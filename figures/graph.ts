import dagre from "@dagrejs/dagre";
import type { GraphComponent } from "./schema.ts";
import { box, contentWidth, num, paragraph, toneColor, translate, xml, type Block, type Drawing } from "./drawing.ts";

const identity = (value: string): string => xml(value).replace(/[\t\r\n]/g, char => `&#${char.charCodeAt(0)};`);

interface LabelBlock extends Block { width: number }
interface GroupLabel { id: string; name: string; body: LabelBlock; note?: string }
interface GraphLayout {
	graph: dagre.graphlib.Graph;
	nodeIds: Map<string, string>;
	nodeLabels: LabelBlock[];
	edgeLabels: (LabelBlock | undefined)[];
	groups: GroupLabel[];
	notes: string[];
	width: number;
	height: number;
	direction: GraphComponent["direction"];
}

function label(value: string, cap: number, d: Drawing, role: string): LabelBlock {
	const width = Math.min(cap, Math.max(d.char * 2, contentWidth(value, d)));
	return { ...paragraph(value, width, d, role, "middle"), width };
}

function measure(node: GraphComponent, cap: number, direction: GraphComponent["direction"], d: Drawing): GraphLayout {
	const graph = new dagre.graphlib.Graph({ compound: true, multigraph: true });
	const nodeIds = new Map(node.nodes.map((item, index) => [item.id, `n${index}`]));
	const groups: GroupLabel[] = [];
	const groupIds = new Map<string, string>();
	const notes: string[] = [];
	for (const item of node.nodes) {
		if (item.group === undefined || groupIds.has(item.group)) continue;
		const id = `g${groups.length}`, reference = `G${groups.length + 1}`;
		let body = label(item.group, cap, d, "muted");
		let note: string | undefined;
		if (body.height > d.row) {
			body = label(reference, cap, d, "muted");
			note = `${reference} · ${item.group}`;
		}
		groupIds.set(item.group, id);
		groups.push({ id, name: item.group, body, note });
		graph.setNode(id, {});
	}
	const clusterSpace = groups.length ? Math.max(...groups.map(group => group.body.height)) + d.stroke * 2 : 0;
	graph.setGraph({
		rankdir: direction === "row" ? "LR" : "TB",
		nodesep: direction === "row" ? Math.max(d.char * 2, clusterSpace * 2) : d.char * 2,
		ranksep: Math.max(d.row * 1.25, clusterSpace * 2),
		edgesep: d.char, marginx: d.pad / 2 + d.stroke, marginy: d.pad / 2 + d.stroke,
	});
	const nodeLabels = node.nodes.map(item => {
		const body = label(item.label, cap, d, item.tone === undefined ? "fg" : toneColor(item.tone));
		const id = nodeIds.get(item.id)!;
		const heading = item.group === undefined ? undefined : groups.find(group => group.id === groupIds.get(item.group!));
		graph.setNode(id, { width: Math.max(body.width, heading?.body.width ?? 0) + d.pad * 2, height: body.height + d.pad * 2 });
		if (item.group !== undefined) graph.setParent(id, groupIds.get(item.group)!);
		return body;
	});
	const edgeLabels = node.edges.map((edge, index) => {
		let body = edge.label === undefined ? undefined : label(edge.label, cap, d, "muted");
		if (body && body.height > d.row * 2) {
			const reference = `E${index + 1}`;
			notes.push(`${reference} · ${edge.from} → ${edge.to} · ${edge.label}`);
			body = label(reference, cap, d, "muted");
		}
		graph.setEdge(nodeIds.get(edge.from)!, nodeIds.get(edge.to)!, {
			width: body?.width ?? 0, height: body?.height ?? 0, labelpos: "r", labeloffset: d.gap,
		}, `e${index}`);
		return body;
	});
	dagre.layout(graph);
	return { graph, nodeIds, nodeLabels, edgeLabels, groups, notes, width: graph.graph().width!, height: graph.graph().height!, direction };
}

export function renderGraph(node: GraphComponent, width: number, d: Drawing): Block {
	if (!node.nodes.length) return { svg: "", width: 0, height: 0 };
	const fit = (direction: GraphComponent["direction"]): GraphLayout => {
		let cap = Math.max(d.char * 2, width - d.pad * 2 - d.stroke * 4);
		let result = measure(node, cap, direction, d);
		for (let attempt = 0; result.width > width && attempt < 2; attempt++) {
			const widest = result.nodeLabels.reduce((value, body) => Math.max(value, body.width), 0);
			const next = Math.max(d.char * 2, widest * width / result.width - d.pad * 2);
			if (next >= cap) break;
			cap = next;
			result = measure(node, cap, direction, d);
		}
		return result;
	};
	let placed = fit(node.direction);
	if (placed.width > width) {
		const alternate = fit(node.direction === "row" ? "column" : "row");
		if (alternate.width <= width) placed = alternate;
	}
	if (![placed.width, placed.height].every(value => Number.isFinite(value) && value > 0)) {
		throw new Error("Graph topology dimensions must be positive and finite.");
	}
	const { graph } = placed;
	const notes = [...placed.groups.flatMap(group => group.note === undefined ? [] : [group.note]), ...placed.notes];
	width = placed.width;
	const marker = d.id();
	const output = [
		`<defs><marker id="${marker}" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="${num(d.marker)}" markerHeight="${num(d.marker)}" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8Z" fill="${xml(d.color("edge"))}"/></marker></defs>`,
	];
	const diagram: string[] = [];
	for (const group of placed.groups) {
		const shape = graph.node(group.id);
		diagram.push(`<g data-group="${identity(group.name)}"><title>${identity(group.name)}</title>`
			+ box(shape.x - shape.width / 2, shape.y - shape.height / 2, shape.width, shape.height, d, "rule")
			+ translate(group.body, shape.x - shape.width / 2 + d.stroke * 2, shape.y - shape.height / 2 + d.stroke * 2) + `</g>`);
	}
	for (const [index, edge] of node.edges.entries()) {
		const route = graph.edge(placed.nodeIds.get(edge.from)!, placed.nodeIds.get(edge.to)!, `e${index}`);
		if (!route?.points?.length) throw new Error(`Graph layout has no route for edge ${index}.`);
		const path = route.points.map((point, index) => `${index ? "L" : "M"}${num(point.x)} ${num(point.y)}`).join(" ");
		const body = placed.edgeLabels[index];
		diagram.push(`<g data-edge-index="${index}" data-from="${identity(edge.from)}" data-to="${identity(edge.to)}"><title>${identity(edge.label ?? "")}</title>`
			+ `<path d="${path}" fill="none" stroke="${xml(d.color("edge"))}" stroke-width="${num(d.stroke)}" marker-end="url(#${marker})"/>`
			+ (body ? translate(body, route.x - body.width / 2, route.y - body.height / 2) : "") + `</g>`);
	}
	for (const [index, item] of node.nodes.entries()) {
		const shape = graph.node(placed.nodeIds.get(item.id)!);
		const body = placed.nodeLabels[index]!;
		diagram.push(`<g data-node-id="${identity(item.id)}"${item.group === undefined ? "" : ` data-node-group="${identity(item.group)}"`}><title>${identity(item.label)}</title><desc>${identity(item.id)}</desc>`
			+ box(shape.x - shape.width / 2, shape.y - shape.height / 2, shape.width, shape.height, d, item.tone === undefined ? "border" : toneColor(item.tone))
			+ translate(body, shape.x - body.width / 2, shape.y - body.height / 2) + `</g>`);
	}
	output.push(`<g data-layout-direction="${placed.direction}">${diagram.join("")}</g>`);
	let height = placed.height;
	for (const note of notes) {
		height += d.gap;
		const body = paragraph(note, width, d, "muted");
		output.push(translate(body, 0, height));
		height += body.height;
	}
	return { svg: output.join(""), width, height };
}
