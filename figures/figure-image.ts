import { Image, deleteKittyImage, type CellDimensions, type Component } from "@earendil-works/pi-tui";
import type { FigurePng } from "./figure-raster.ts";
import { activeImageProtocol, registerSixelStrip, SIXEL_MARKER_PREFIX, sixelPlaceholder, unregisterSixelToken, type ImageProtocol } from "./sixel-protocol.ts";
import { sanitizeStatus } from "../shared/text.ts";
import { figureBodySize, figureViewport } from "../shared/figure-sizing.mjs";

function isGraphicsProtocolLine(line: string): boolean {
	return line.includes("\x1b_G") || line.includes("\x1b]1337;File=") || line.includes(SIXEL_MARKER_PREFIX);
}

export interface FigureSize {
	readonly contentWidth: number;
	readonly maxWidthCells: number;
	readonly maxHeightCells: number;
	readonly widthPx: number;
	readonly heightPx: number;
	readonly rasterWidthPx: number;
	readonly rasterHeightPx: number;
	readonly canvasWidthPx: number;
	readonly canvasHeightPx: number;
	readonly previewScale: number;
	readonly mode: "readable" | "overview";
	readonly cells: CellDimensions;
	readonly textEmPx?: number;
}

export interface FigureSizeInput {
	columns: number;
	cells: CellDimensions;
	natural: { width: number; height: number; textEmPx?: number };
}

export function figureSize({ columns, cells, natural }: FigureSizeInput): FigureSize | undefined {
	return figureBodySize({ viewport: figureViewport({ columns, cells }), natural });
}

export class FigureImage implements Component {
	private image: Image | undefined;
	private sixelTokens: string[] = [];
	private lines: string[] = [];
	private hiddenLines: string[] = [];
	private layoutWidth: number | undefined;
	private layoutProtocol: ImageProtocol | undefined;
	private hidden = false;
	readonly size: FigureSize;
	private readonly pad: number;
	private readonly write: (data: string) => void;
	constructor(size: FigureSize, pad: number, write: (data: string) => void) {
		this.size = size; this.pad = pad; this.write = write;
	}

	async prepare(png: FigurePng, alt: string): Promise<boolean> {
		alt = sanitizeStatus(alt);
		this.dispose();
		const protocol = activeImageProtocol();
		if (!protocol) return false;
		if (protocol === "sixel") {
			if (!png.sixel?.length) return false;
			const indent = " ".repeat(this.pad);
			this.sixelTokens = png.sixel.map(strip => registerSixelStrip(strip));
			this.lines = this.sixelTokens.map(token => indent + sixelPlaceholder(token));
			this.hiddenLines = this.lines.map(() => "\x1b[0m");
			this.layoutWidth = this.size.contentWidth;
			this.layoutProtocol = "sixel";
			return true;
		}
		this.image = new Image(png.data, "image/png", { fallbackColor: text => text }, {
			maxWidthCells: this.size.maxWidthCells, maxHeightCells: this.size.maxHeightCells, filename: alt,
		}, { widthPx: png.widthPx, heightPx: png.heightPx });
		try { return this.layout(this.size.contentWidth); }
		catch { this.dispose(); return false; }
	}

	private tryWrite(data: string): void {
		try { this.write(data); }
		catch { return; }
	}

	setHidden(hidden: boolean): void {
		if (hidden === this.hidden) return;
		this.hidden = hidden;
		const id = this.image?.getImageId();
		if (hidden && id !== undefined) {
			this.tryWrite(`\x1b_Ga=d,d=i,i=${id},q=2\x1b\\`);
		}
	}

	get imageId(): number | undefined {
		return this.image?.getImageId();
	}

	private layout(width: number): boolean {
		const protocol = activeImageProtocol();
		if (protocol === "sixel") return this.sixelTokens.length > 0 && this.lines.length > 0;
		if (!this.image || !Number.isFinite(width) || width < 1) return false;
		if (width === this.layoutWidth && protocol === this.layoutProtocol && this.lines.length) return true;
		if (protocol !== this.layoutProtocol) this.image.invalidate();
		const lines = this.image.render(width);
		if (!lines.some(isGraphicsProtocolLine)) { this.dispose(); return false; }
		this.lines = lines.map(line => isGraphicsProtocolLine(line) ? " ".repeat(this.pad) + line : line);
		this.hiddenLines = this.lines.map(() => "\x1b[0m");
		this.layoutWidth = width;
		this.layoutProtocol = protocol;
		return true;
	}

	render(width: number): string[] {
		if (!activeImageProtocol()) return [];
		try {
			if (!this.layout(width)) return [];
			return this.hidden ? this.hiddenLines : this.lines;
		} catch { this.dispose(); return []; }
	}
	invalidate(): void {
		if (this.layoutProtocol === "sixel") return;
		this.image?.invalidate();
		this.layoutWidth = undefined;
		this.layoutProtocol = undefined;
		this.lines = []; this.hiddenLines = [];
	}
	dispose(): void {
		const id = this.image?.getImageId();
		if (id !== undefined) this.tryWrite(deleteKittyImage(id));
		for (const token of this.sixelTokens) unregisterSixelToken(token);
		this.sixelTokens = [];
		this.image = undefined;
		this.layoutWidth = undefined;
		this.layoutProtocol = undefined;
		this.lines = [];
		this.hiddenLines = [];
		this.hidden = false;
	}
}
