export const FIGURE_GUTTER_COLUMNS = 2;
export const FIGURE_RASTER_LIMITS = Object.freeze({
	chart: Object.freeze({ width: 8192, height: 4096, pixels: 6 * 1024 * 1024 }),
	crop: Object.freeze({ width: 8192, height: 8192, pixels: 4096 * 4096 }),
});

export const FIGURE_BUDGET = Object.freeze({
	svgBytes: 2 * 1024 * 1024,
	imageBytes: 2 * 1024 * 1024,
	imageMaxEdge: 8192,
	imageMaxPixels: 8 * 1024 * 1024,
});

const positive = value => Number.isFinite(value) && value > 0;

export function figureEmPx(cellHeightPx) {
	return Math.max(1, Math.round(cellHeightPx * 0.8));
}

export function figureViewport({ columns, cells }) {
	if (!positive(columns) || !positive(cells.widthPx) || !positive(cells.heightPx)) return undefined;
	const maxWidthCells = Math.max(1, Math.floor(columns) - FIGURE_GUTTER_COLUMNS);
	return { contentWidth: Math.floor(columns), maxWidthCells, widthPx: maxWidthCells * cells.widthPx, cells: { ...cells } };
}

export function fitsFigureRaster(width, height, profile = "chart") {
	const limits = FIGURE_RASTER_LIMITS[profile];
	return !!limits && positive(width) && positive(height)
		&& width <= limits.width && height <= limits.height && width * height <= limits.pixels;
}

export function figureCellBox({ widthPx, heightPx, cells, columns = Infinity, rows = Infinity }) {
	if (![widthPx, heightPx, cells.widthPx, cells.heightPx].every(positive) || !(columns >= 1) || !(rows >= 1)) return undefined;
	return {
		maxWidthCells: Math.max(1, Math.min(Math.floor(columns), Math.ceil(widthPx / cells.widthPx))),
		maxHeightCells: Math.max(1, Math.min(Math.floor(rows), Math.ceil(heightPx / cells.heightPx))),
	};
}

export function figureCellCanvas(input, profile = "chart") {
	const box = figureCellBox(input);
	if (!box || !fitsFigureRaster(input.widthPx, input.heightPx, profile)) return undefined;
	const widthPx = Math.max(1, Math.round(box.maxWidthCells * input.cells.widthPx));
	const heightPx = Math.max(1, Math.round(box.maxHeightCells * input.cells.heightPx));
	const padded = widthPx >= input.widthPx && heightPx >= input.heightPx && fitsFigureRaster(widthPx, heightPx, profile);
	return { ...box, widthPx: padded ? widthPx : input.widthPx, heightPx: padded ? heightPx : input.heightPx };
}

export function figureAspectCells({ widthPx, heightPx, cells, columns = Infinity, rows = Infinity }) {
	const cellWidth = Math.max(1, cells.widthPx), cellHeight = Math.max(1, cells.heightPx);
	const maxCols = Math.max(1, Math.floor(columns)), maxRows = Math.max(1, Math.floor(rows));
	if (!positive(widthPx) || !positive(heightPx)) return undefined;
	const target = Math.max(1e-6, widthPx / heightPx);
	let best = { cols: 1, rows: 1, distortion: Infinity };
	for (const idealCols of [Math.floor(widthPx / cellWidth), Math.ceil(widthPx / cellWidth)]) {
		for (const idealRows of [Math.floor(heightPx / cellHeight), Math.ceil(heightPx / cellHeight)]) {
			const candidateCols = Math.max(1, Math.min(maxCols, idealCols));
			const candidateRows = Math.max(1, Math.min(maxRows, idealRows));
			const box = (candidateCols * cellWidth) / (candidateRows * cellHeight);
			const distortion = Math.max(box / target, target / box);
			if (distortion < best.distortion) best = { cols: candidateCols, rows: candidateRows, distortion };
		}
	}
	return { cols: best.cols, rows: best.rows };
}

export function figureBodySize({ viewport, natural }) {
	if (!viewport || !positive(natural.width) || !positive(natural.height)) return undefined;
	const font = natural.textEmPx;
	if (font !== undefined && !positive(font)) return undefined;
	const scale = font === undefined ? 1 : figureEmPx(viewport.cells.heightPx) / font;
	const rasterWidthPx = Math.max(1, Math.ceil(natural.width * scale));
	const rasterHeightPx = Math.max(1, Math.ceil(natural.height * rasterWidthPx / natural.width));
	if (!fitsFigureRaster(rasterWidthPx, rasterHeightPx)) return undefined;
	const widthPx = Math.max(1, Math.min(rasterWidthPx, Math.floor(viewport.widthPx)));
	const previewScale = widthPx / rasterWidthPx;
	const heightPx = Math.max(1, Math.ceil(rasterHeightPx * previewScale));
	const canvas = figureCellCanvas({ widthPx, heightPx, cells: viewport.cells, columns: viewport.maxWidthCells });
	if (!canvas || !fitsFigureRaster(canvas.widthPx, canvas.heightPx)) return undefined;
	return {
		contentWidth: viewport.contentWidth, cells: viewport.cells,
		maxWidthCells: canvas.maxWidthCells, maxHeightCells: canvas.maxHeightCells,
		widthPx, heightPx, rasterWidthPx, rasterHeightPx,
		canvasWidthPx: canvas.widthPx, canvasHeightPx: canvas.heightPx,
		previewScale, mode: /** @type {"overview" | "readable"} */ (previewScale < 1 ? "overview" : "readable"),
		textEmPx: font === undefined ? undefined : font * rasterWidthPx / natural.width,
	};
}
