export const FIGURE_GUTTER_COLUMNS = 2;
export const FIGURE_RASTER_LIMITS = Object.freeze({
	figure: Object.freeze({ width: 8192, height: 4096, pixels: 6 * 1024 * 1024 }),
});

export const FIGURE_BUDGET = Object.freeze({
	svgBytes: 2 * 1024 * 1024,
});

const positive = value => Number.isFinite(value) && value > 0;

export function figureEmPx(cellHeightPx) {
	return Math.max(1, Math.round(cellHeightPx * 0.85));
}

export function figureRasterScale(size, protocol) {
	if (!size || protocol === "sixel" || !protocol) return 1;
	if (size.cells.heightPx >= 30) return 1;
	return fitsFigureRaster(size.canvasWidthPx * 2, size.canvasHeightPx * 2) ? 2 : 1;
}

export function figureViewport({ columns, cells }) {
	if (!positive(columns) || !positive(cells.widthPx) || !positive(cells.heightPx)) return undefined;
	const maxWidthCells = Math.max(1, Math.floor(columns) - FIGURE_GUTTER_COLUMNS);
	return { contentWidth: Math.floor(columns), maxWidthCells, widthPx: maxWidthCells * cells.widthPx, cells: { ...cells } };
}

export function fitsFigureRaster(width, height, profile = "figure") {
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

export function figureCellCanvas(input, profile = "figure") {
	const box = figureCellBox(input);
	if (!box || !fitsFigureRaster(input.widthPx, input.heightPx, profile)) return undefined;
	const widthPx = Math.max(1, Math.round(box.maxWidthCells * input.cells.widthPx));
	const heightPx = Math.max(1, Math.round(box.maxHeightCells * input.cells.heightPx));
	const padded = widthPx >= input.widthPx && heightPx >= input.heightPx && fitsFigureRaster(widthPx, heightPx, profile);
	return { ...box, widthPx: padded ? widthPx : input.widthPx, heightPx: padded ? heightPx : input.heightPx };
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
		previewScale, mode: (previewScale < 1 ? "overview" : "readable"),
		textEmPx: font === undefined ? undefined : font * rasterWidthPx / natural.width,
	};
}
