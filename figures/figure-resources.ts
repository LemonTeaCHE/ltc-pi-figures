import { LruCache } from "../shared/cache.ts";
import { figureRasterScale } from "../shared/figure-sizing.mjs";
import { FigureImage, type FigureSize } from "./figure-image.ts";
import { FigureRasterizer, type FigurePng } from "./figure-raster.ts";
import { activeImageProtocol, clearSixelRegistry } from "./sixel-protocol.ts";

export interface FigureImageSlot {
	key: string;
	preparation: string;
	image: FigureImage;
	bytes: number;
	source?: string;
}

export interface FigureRecord {
	images: Map<string, FigureImageSlot>;
	invalidate(): void;
}

interface FigureMessage {
	order: number;
	records: readonly FigureRecord[];
}

interface Options {
	messages(): Iterable<FigureMessage>;
	write(data: string): void;
	requestRender(): void;
}

export interface FigureMount {
	key: string;
	preparation: string;
	svg: string;
	size: FigureSize;
	padding: number;
	alt: string;
	source?: string;
}

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

export class FigureResources {
	private readonly raster = new FigureRasterizer();
	private readonly pngs: LruCache<FigurePng | null>;
	private imageBytes = 0;
	private hidden = false;

	private readonly options: Options;

	constructor(options: Options) {
		this.options = options;
		this.pngs = new LruCache(128, 16 * 1024 * 1024, key => {
			let removed = false;
			for (const message of options.messages()) for (const record of message.records) {
				for (const [id, slot] of record.images) if (slot.key === key) {
					this.remove(record, id);
					record.invalidate();
					removed = true;
				}
			}
			if (removed) options.requestRender();
		});
	}

	remove(record: FigureRecord, id: string): void {
		const slot = record.images.get(id);
		if (!slot) return;
		slot.image.dispose();
		this.imageBytes -= slot.bytes;
		record.images.delete(id);
	}

	clear(record: FigureRecord): void {
		for (const id of [...record.images.keys()]) this.remove(record, id);
		record.invalidate();
	}

	reuse(record: FigureRecord, id: string, preparation: string): boolean {
		const slot = record.images.get(id);
		if (!slot || slot.preparation !== preparation) return false;
		this.pngs.get(slot.key);
		return true;
	}

	retain(record: FigureRecord, ids: ReadonlySet<string>): void {
		for (const id of [...record.images.keys()]) if (!ids.has(id)) this.remove(record, id);
	}

	setHidden(hidden: boolean): void {
		if (hidden === this.hidden) return;
		this.hidden = hidden;
		for (const message of this.options.messages()) for (const record of message.records) {
			if (!record.images.size) continue;
			for (const slot of record.images.values()) slot.image.setHidden(hidden);
			record.invalidate();
		}
	}

	private makeRoom(bytes: number, record: FigureRecord, id: string, order: number): boolean {
		if (bytes > MAX_IMAGE_BYTES) return false;
		const netBytes = bytes - (record.images.get(id)?.bytes ?? 0);
		if (this.imageBytes + netBytes > MAX_IMAGE_BYTES) {
			for (const older of this.options.messages()) {
				if (older.order >= order || !older.records.some(entry => entry.images.size)) continue;
				for (const entry of older.records) this.clear(entry);
				this.options.requestRender();
				if (this.imageBytes + netBytes <= MAX_IMAGE_BYTES) break;
			}
		}
		return this.imageBytes + netBytes <= MAX_IMAGE_BYTES;
	}

	async mount(record: FigureRecord, id: string, order: number, input: FigureMount, valid: () => boolean, signal?: AbortSignal): Promise<boolean> {
		const { svg, size } = input;
		const protocol = activeImageProtocol();
		const rasterScale = figureRasterScale(size, protocol);
		const rasterWidthPx = size.widthPx * rasterScale;
		const rasterHeightPx = size.heightPx * rasterScale;
		const canvasWidthPx = size.canvasWidthPx * rasterScale;
		const canvasHeightPx = size.canvasHeightPx * rasterScale;
		const sixel = protocol === "sixel" ? { cellHeightPx: size.cells.heightPx } : undefined;
		const key = `${input.key}:${protocol ?? "none"}:${rasterWidthPx}x${rasterHeightPx}:${canvasWidthPx}x${canvasHeightPx}:${sixel?.cellHeightPx ?? 0}`;
		let png = this.pngs.get(key);
		const uncached = png === undefined;
		if (uncached) png = await this.raster.rasterize(key, svg, rasterWidthPx, rasterHeightPx,
			{ widthPx: canvasWidthPx, heightPx: canvasHeightPx }, signal, sixel);
		if (!valid()) return false;
		if (!png) {
			if (uncached) this.pngs.set(key, null, 128);
			return false;
		}

		const bytes = png.bytes * 4 + (input.source?.length ?? 0) * 2;
		if (!this.makeRoom(bytes, record, id, order)) return false;
		if (uncached) {
			for (const message of this.options.messages()) for (const entry of message.records) {
				for (const slot of entry.images.values()) this.pngs.get(slot.key);
			}
			if (!this.pngs.set(key, png, png.bytes * 2)) return false;
		}

		const image = new FigureImage(size, input.padding, this.options.write);
		try {
			if (!await image.prepare(png, input.alt) || !valid()) {
				image.dispose();
				return false;
			}
		} catch (error) {
			image.dispose();
			throw error;
		}
		image.setHidden(this.hidden);
		this.remove(record, id);
		record.images.set(id, { key, preparation: input.preparation, image, bytes, source: input.source });
		this.imageBytes += bytes;
		return true;
	}

	reset(): void {
		for (const message of this.options.messages()) for (const record of message.records) this.clear(record);
		this.raster.close();
		this.pngs.clear();
		clearSixelRegistry();
		this.imageBytes = 0;
		this.hidden = false;
	}
}
