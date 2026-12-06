import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";

export const FIGURE_LIMITS = {
	maxSourceBytes: 262_144,
	maxComponentDepth: 32,
	maxNodes: 2_048,
	maxScannedValues: 200_000,
} as const;

const CLOSED = { additionalProperties: false } as const;

const tone = Type.Union([
	Type.Literal("neutral"),
	Type.Literal("info"),
	Type.Literal("success"),
	Type.Literal("warning"),
	Type.Literal("error"),
]);

const axis = Type.Union([Type.Literal("row"), Type.Literal("column")]);

const columnKind = Type.Union([Type.Literal("text"), Type.Literal("number"), Type.Literal("status")]);

const cell = Type.Union([
	Type.String(),
	Type.Number(),
	Type.Null(),
	Type.Object({ tone, label: Type.String() }, CLOSED),
]);

const scale = Type.Object({
	field: Type.String(),
	type: Type.Union([Type.Literal("linear"), Type.Literal("log"), Type.Literal("time"), Type.Literal("band")]),
	domain: Type.Optional(Type.Array(Type.Union([Type.Number(), Type.String()]))),
	label: Type.Optional(Type.String()),
	unit: Type.Optional(Type.String()),
}, CLOSED);

const layer = Type.Object({
	mark: Type.Union([
		Type.Literal("point"),
		Type.Literal("line"),
		Type.Literal("area"),
		Type.Literal("rect"),
		Type.Literal("rule"),
		Type.Literal("label"),
	]),
	x: Type.Optional(Type.String()),
	y: Type.Optional(Type.String()),
	x2: Type.Optional(Type.String()),
	y2: Type.Optional(Type.String()),
	text: Type.Optional(Type.String()),
	series: Type.Optional(Type.String()),
}, CLOSED);

function componentSet(slots: { body: TSchema; children: TSchema }) {
	return {
		FigureDocument: Type.Object({
			version: Type.Literal(1),
			title: Type.String(),
			description: Type.Optional(Type.String()),
			body: slots.body,
		}, CLOSED),
		Stack: Type.Object({ type: Type.Literal("stack"), axis, children: slots.children }, CLOSED),
		Group: Type.Object({
			type: Type.Literal("group"),
			title: Type.Optional(Type.String()),
			children: slots.children,
		}, CLOSED),
		Text: Type.Object({
			type: Type.Literal("text"),
			role: Type.Union([Type.Literal("body"), Type.Literal("caption"), Type.Literal("note")]),
			value: Type.String(),
		}, CLOSED),
		Status: Type.Object({ type: Type.Literal("status"), tone, label: Type.String() }, CLOSED),
		Table: Type.Object({
			type: Type.Literal("table"),
			columns: Type.Array(Type.Object({ key: Type.String(), label: Type.String(), kind: columnKind }, CLOSED)),
			rows: Type.Array(Type.Record(Type.String(), cell)),
		}, CLOSED),
		Plot: Type.Object({
			type: Type.Literal("plot"),
			data: Type.Array(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Null()]))),
			scales: Type.Object({ x: scale, y: scale }, CLOSED),
			layers: Type.Array(layer),
		}, CLOSED),
		Graph: Type.Object({
			type: Type.Literal("graph"),
			direction: axis,
			nodes: Type.Array(Type.Object({
				id: Type.String(),
				label: Type.String(),
				group: Type.Optional(Type.String()),
				tone: Type.Optional(tone),
			}, CLOSED)),
			edges: Type.Array(Type.Object({
				from: Type.String(),
				to: Type.String(),
				label: Type.Optional(Type.String()),
			}, CLOSED)),
		}, CLOSED),
	};
}

const COMPONENT_DEFS = {
	stack: "Stack",
	group: "Group",
	text: "Text",
	status: "Status",
	table: "Table",
	plot: "Plot",
	graph: "Graph",
} as const;

const strict = componentSet({
	body: Type.Ref("Component"),
	children: Type.Array(Type.Ref("Component")),
});
const compiled = Type.Cyclic({
	...strict,
	Component: Type.Union(Object.keys(COMPONENT_DEFS).map((key) => Type.Ref(COMPONENT_DEFS[key as keyof typeof COMPONENT_DEFS]))),
}, "FigureDocument");

const perNode = componentSet({ body: Type.Unknown(), children: Type.Array(Type.Unknown()) });

export const FIGURE_SCHEMA = serializeSchema(JSON.parse(JSON.stringify(compiled)) as SerializedSchema["$defs"]);

type StackShape = Static<typeof perNode.Stack>;
type GroupShape = Static<typeof perNode.Group>;

export type StackComponent = Omit<StackShape, "children"> & { children: FigureComponent[] };
export type GroupComponent = Omit<GroupShape, "children"> & { children: FigureComponent[] };
export type TextComponent = Static<typeof perNode.Text>;
export type StatusComponent = Static<typeof perNode.Status>;
export type TableComponent = Static<typeof perNode.Table>;
export type PlotComponent = Static<typeof perNode.Plot>;
export type GraphComponent = Static<typeof perNode.Graph>;

export type FigureComponent =
	| StackComponent
	| GroupComponent
	| TextComponent
	| StatusComponent
	| TableComponent
	| PlotComponent
	| GraphComponent;

export type FigureDocument = Omit<Static<typeof perNode.FigureDocument>, "body"> & { body: FigureComponent };
export type Tone = StatusComponent["tone"];
export type TableColumn = TableComponent["columns"][number];
export type TableCell = TableComponent["rows"][number][string];
export type PlotScale = PlotComponent["scales"]["x"];
export type PlotLayer = PlotComponent["layers"][number];
export type PlotRow = PlotComponent["data"][number];

type SerializedSchema = {
	$schema: string;
	$ref: string;
	$defs: Record<string, unknown>;
};

function serializeSchema(source: { $defs?: Record<string, unknown> }): SerializedSchema {
	const defs = source.$defs ?? {};
	const pending: unknown[] = Object.values(defs);
	while (pending.length > 0) {
		const node = pending.pop();
		if (Array.isArray(node)) {
			pending.push(...node);
			continue;
		}
		if (node === null || typeof node !== "object") continue;
		const record = node as Record<string, unknown>;
		if (typeof record.$id === "string") delete record.$id;
		if (typeof record.$ref === "string" && !record.$ref.startsWith("#")) record.$ref = `#/$defs/${record.$ref}`;
		pending.push(...Object.values(record));
	}
	return { $schema: "https://json-schema.org/draft/2020-12/schema", $ref: "#/$defs/FigureDocument", $defs: defs };
}

export type FigureParseResult =
	| { success: true; document: FigureDocument }
	| { success: false; error: string };

const TONES = new Set(["neutral", "info", "success", "warning", "error"]);

export function parseFigure(source: string): FigureParseResult {
	if (typeof source !== "string") return fail("figure source must be a string");
	const bytes = Buffer.byteLength(source, "utf8");
	if (bytes > FIGURE_LIMITS.maxSourceBytes) return fail(`figure source is ${bytes} bytes, over the ${FIGURE_LIMITS.maxSourceBytes} byte limit`);
	let raw: unknown;
	try {
		raw = JSON.parse(source);
	} catch (error) {
		return fail(`invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	const textIssue = scanText(raw);
	if (textIssue) return fail(textIssue);
	const headerIssue = validateNode(perNode.FigureDocument, raw, "");
	if (headerIssue) return fail(headerIssue);
	const document = raw as FigureDocument;
	const issue = validateComponents(document);
	if (issue) return fail(issue);
	return { success: true, document };
}

function fail(error: string): FigureParseResult {
	return { success: false, error };
}

function validateComponents(document: FigureDocument): string | null {
	const pending: { value: unknown; path: string; depth: number }[] = [{ value: document.body, path: "body", depth: 1 }];
	let visited = 0;
	while (pending.length > 0) {
		const { value, path, depth } = pending.pop()!;
		visited += 1;
		if (visited > FIGURE_LIMITS.maxNodes) return `figure has more than ${FIGURE_LIMITS.maxNodes} components`;
		if (depth > FIGURE_LIMITS.maxComponentDepth) return `${shortenPath(path)}: component nesting exceeds ${FIGURE_LIMITS.maxComponentDepth} levels`;
		if (value === null || typeof value !== "object" || Array.isArray(value)) return `${path}: component must be an object`;
		const type = (value as { type?: unknown }).type;
		if (typeof type !== "string" || !Object.hasOwn(COMPONENT_DEFS, type)) return `${path}.type: unknown component type ${JSON.stringify(type)}`;
		const name = COMPONENT_DEFS[type as keyof typeof COMPONENT_DEFS];
		const schemaIssue = validateNode(perNode[name], value, path);
		if (schemaIssue) return schemaIssue;
		const component = value as FigureComponent;
		const semanticIssue = validateComponent(component, path);
		if (semanticIssue) return semanticIssue;
		if (component.type === "stack" || component.type === "group") {
			component.children.forEach((child, index) => {
				pending.push({ value: child, path: `${path}.children[${index}]`, depth: depth + 1 });
			});
		}
	}
	return null;
}

function validateNode(schema: TSchema, value: unknown, path: string): string | null {
	const errors = Value.Errors(schema, value);
	if (errors.length === 0) return null;
	let best = errors[0], bestDepth = -1, unexpected = false;
	for (const error of errors) {
		const extra = error.instancePath !== "" && error.schemaPath.endsWith("/additionalProperties");
		if (unexpected && !extra) continue;
		const depth = pointerDepth(error.instancePath);
		if ((extra && !unexpected) || depth > bestDepth) {
			best = error;
			bestDepth = depth;
			unexpected = extra;
		}
	}
	const location = joinPath(path, best.instancePath);
	if (unexpected) return `${location}: unexpected field ${JSON.stringify(lastSegment(best.instancePath))}`;
	if (best.keyword === "required") {
		const missing = (best.params as { requiredProperties?: string[] }).requiredProperties ?? [];
		return `${location}: missing field ${missing.map((key) => JSON.stringify(key)).join(", ")}`;
	}
	return `${location}: ${best.message}`;
}

function validateComponent(component: FigureComponent, path: string): string | null {
	switch (component.type) {
		case "table":
			return validateTable(component, path);
		case "plot":
			return validatePlot(component, path);
		case "graph":
			return validateGraph(component, path);
		default:
			return null;
	}
}

function validateTable(node: TableComponent, path: string): string | null {
	const kinds = new Map<string, TableColumn["kind"]>();
	for (const [index, column] of node.columns.entries()) {
		if (kinds.has(column.key)) return `${path}.columns[${index}].key: duplicate column key ${JSON.stringify(column.key)}`;
		kinds.set(column.key, column.kind);
	}
	for (const [rowIndex, row] of node.rows.entries()) {
		for (const key of Object.keys(row)) {
			const kind = kinds.get(key);
			if (kind === undefined) return `${path}.rows[${rowIndex}].${key}: no column defined for this field`;
			const cellPath = `${path}.rows[${rowIndex}].${key}`;
			const value = row[key];
			if (value === null || value === undefined) continue;
			const issue = cellIssue(value, kind, cellPath);
			if (issue) return issue;
		}
	}
	return null;
}

function cellIssue(value: unknown, kind: TableColumn["kind"], path: string): string | null {
	switch (kind) {
		case "text":
			return typeof value === "string" ? null : `${path}: text column expects a string cell`;
		case "number":
			return typeof value === "number" && Number.isFinite(value) ? null : `${path}: number column expects a finite number cell`;
		case "status":
			if (value === null || typeof value !== "object" || Array.isArray(value)) return `${path}: status column expects a {tone, label} cell`;
			const status = value as { tone?: unknown; label?: unknown };
			if (typeof status.tone !== "string" || !TONES.has(status.tone) || typeof status.label !== "string") return `${path}: status column expects a {tone, label} cell`;
			return null;
	}
}

function validatePlot(node: PlotComponent, path: string): string | null {
	const fields = new Set<string>();
	for (const row of node.data) for (const key of Object.keys(row)) fields.add(key);
	const scales = { x: node.scales.x, y: node.scales.y } as const;
	for (const side of ["x", "y"] as const) {
		const current = scales[side];
		const scalePath = `${path}.scales.${side}`;
		if (fields.size > 0 && !fields.has(current.field)) return `${scalePath}.field: field ${JSON.stringify(current.field)} does not exist in plot data`;
		const domainIssue = scaleDomainIssue(current, `${scalePath}.domain`);
		if (domainIssue) return domainIssue;
	}
	const coordinates: { side: "x" | "y"; field: string; path: string }[] = [];
	for (const [index, current] of node.layers.entries()) {
		const layerPath = `${path}.layers[${index}]`;
		const issue = layerIssue(current, layerPath, fields);
		if (issue) return issue;
		coordinates.push({ side: "x", field: current.x ?? scales.x.field, path: current.x === undefined ? layerPath : `${layerPath}.x` });
		coordinates.push({ side: "y", field: current.y ?? scales.y.field, path: current.y === undefined ? layerPath : `${layerPath}.y` });
		if (current.x2 !== undefined) coordinates.push({ side: "x", field: current.x2, path: `${layerPath}.x2` });
		if (current.y2 !== undefined) coordinates.push({ side: "y", field: current.y2, path: `${layerPath}.y2` });
	}
	const seen = new Set<string>();
	for (const coordinate of coordinates) {
		const token = `${coordinate.side}:${coordinate.field}`;
		if (seen.has(token)) continue;
		seen.add(token);
		const issue = coordinateIssue(node.data, scales[coordinate.side], coordinate.field);
		if (issue) return `${coordinate.path}: ${issue}`;
	}
	return null;
}

function layerIssue(layer: PlotLayer, path: string, fields: Set<string>): string | null {
	if (layer.mark === "label" && layer.text === undefined) return `${path}.text: label layer needs a text field`;
	for (const key of ["x", "y", "x2", "y2", "text", "series"] as const) {
		const field = layer[key];
		if (field === undefined || fields.size === 0) continue;
		if (!fields.has(field)) return `${path}.${key}: field ${JSON.stringify(field)} does not exist in plot data`;
	}
	return null;
}

function scaleDomainIssue(scale: PlotScale, path: string): string | null {
	const domain = scale.domain;
	if (domain === undefined) return null;
	if (scale.type === "band") {
		if (domain.length === 0) return `${path}: band domain needs at least one category`;
		const seen = new Set<string>();
		for (const category of domain) {
			const token = `${typeof category}:${String(category)}`;
			if (seen.has(token)) return `${path}: duplicate band category ${JSON.stringify(category)}`;
			seen.add(token);
		}
		return null;
	}
	if (domain.length !== 2) return `${path}: ${scale.type} domain needs exactly two values`;
	const [low, high] = domain;
	if (scale.type === "time") {
		const lowValue = timeValue(low);
		const highValue = timeValue(high);
		if (lowValue === null || highValue === null) return `${path}: time domain values must be timestamps or dates`;
		return lowValue < highValue ? null : `${path}: time domain must ascend`;
	}
	if (typeof low !== "number" || typeof high !== "number" || !Number.isFinite(low) || !Number.isFinite(high)) return `${path}: ${scale.type} domain values must be finite numbers`;
	if (!(low < high)) return `${path}: domain must ascend`;
	if (scale.type === "log" && (low <= 0 || high <= 0)) return `${path}: log domain must be positive`;
	return null;
}

function timeValue(value: number | string): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function coordinateIssue(data: PlotComponent["data"], scale: PlotScale, field: string): string | null {
	if (scale.type === "band") {
		if (scale.domain === undefined) return null;
		const categories = new Set(scale.domain.map(value => JSON.stringify([typeof value, value])));
		for (const [index, row] of data.entries()) {
			const value = Object.hasOwn(row, field) ? row[field] : null;
			if (value !== null && !categories.has(JSON.stringify([typeof value, value]))) return `data[${index}].${field}: category ${JSON.stringify(value)} is not in the band domain`;
		}
		return null;
	}
	for (const [index, row] of data.entries()) {
		const value = Object.hasOwn(row, field) ? row[field] : null;
		if (value === null || value === undefined) continue;
		const where = `data[${index}].${field}`;
		if (scale.type === "time") {
			if (timeValue(value) === null) return `${where}: value is not a valid time coordinate`;
			continue;
		}
		if (typeof value !== "number" || !Number.isFinite(value)) return `${where}: value is not a finite number`;
		if (scale.type === "log" && value <= 0) return `${where}: log scale needs a positive value`;
	}
	return null;
}

function validateGraph(node: GraphComponent, path: string): string | null {
	const ids = new Set<string>();
	for (const [index, item] of node.nodes.entries()) {
		if (ids.has(item.id)) return `${path}.nodes[${index}].id: duplicate node id ${JSON.stringify(item.id)}`;
		ids.add(item.id);
	}
	for (const [index, edge] of node.edges.entries()) {
		if (!ids.has(edge.from)) return `${path}.edges[${index}].from: unknown node ${JSON.stringify(edge.from)}`;
		if (!ids.has(edge.to)) return `${path}.edges[${index}].to: unknown node ${JSON.stringify(edge.to)}`;
	}
	return null;
}

function scanText(root: unknown): string | null {
	const pending: { value: unknown; path: string }[] = [{ value: root, path: "" }];
	let visited = 0;
	while (pending.length > 0) {
		const { value, path } = pending.pop()!;
		visited += 1;
		if (visited > FIGURE_LIMITS.maxScannedValues) return "figure contains too many values to inspect";
		if (typeof value === "string") {
			if (hasXmlControl(value)) return `${joinPath("", path)}: string contains an XML control character`;
			continue;
		}
		if (Array.isArray(value)) {
			value.forEach((item, index) => pending.push({ value: item, path: `${path}/${index}` }));
			continue;
		}
		if (value === null || typeof value !== "object") continue;
		for (const key of Object.keys(value)) {
			if (hasXmlControl(key)) return `${joinPath("", path)}: field name contains an XML control character`;
			pending.push({ value: (value as Record<string, unknown>)[key], path: `${path}/${key}` });
		}
	}
	return null;
}

function hasXmlControl(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code < 0x20) {
			if (code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
			continue;
		}
		if (code === 0xfffe || code === 0xffff) return true;
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				index += 1;
				continue;
			}
			return true;
		}
		if (code >= 0xdc00 && code <= 0xdfff) return true;
	}
	return false;
}

function pointerDepth(pointer: string): number {
	let depth = 0;
	for (const character of pointer) if (character === "/") depth += 1;
	return depth;
}

function lastSegment(pointer: string): string {
	const segment = pointer.slice(pointer.lastIndexOf("/") + 1);
	return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

function shortenPath(path: string): string {
	return path.length <= 120 ? path : `${path.slice(0, 60)}…${path.slice(-48)}`;
}

function joinPath(base: string, pointer: string): string {
	let path = base;
	for (const segment of pointer === "" ? [] : pointer.slice(1).split("/")) {
		if (/^\d+$/.test(segment)) path += `[${segment}]`;
		else path += path === "" ? segment : `.${segment}`;
	}
	return path === "" ? "(root)" : path;
}
