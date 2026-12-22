import { LruCache } from "../shared/cache.ts";
import { FigureImage, type FigureSize } from "./figure-image.ts";
import { FigureRasterizer, type FigurePng } from "./figure-raster.ts";
import { clearSharedCropCache, registerSharedFigure, removeSharedFigure, type FigureAsset, type FigureKind } from "./figure-bridge.ts";
import { activeImageProtocol, clearSixelRegistry } from "./sixel-protocol.ts";
import { captureViewport } from "../host/viewport.ts";

export interface FigureImageSlot {
	key: string;
	preparation: string;
	assetId: string;
	kind: FigureKind;
	image: FigureImage;
	bytes: number;
	source?: string;
	asset: FigureAsset;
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
	asset: Omit<FigureAsset, "data" | "mimeType" | "width" | "height">;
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
					captureViewport();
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
		removeSharedFigure(slot.assetId);
		record.images.delete(id);
	}

	clear(record: FigureRecord, kind?: FigureKind): void {
		for (const [id, slot] of record.images) {
			if (!kind || slot.kind === kind) this.remove(record, id);
		}
		record.invalidate();
	}

	reuse(record: FigureRecord, id: string, preparation: string): boolean {
		const slot = record.images.get(id);
		if (!slot || slot.preparation !== preparation) return false;
		this.pngs.get(slot.key);
		return true;
	}

	retain(record: FigureRecord, kind: FigureKind, ids: ReadonlySet<string>): void {
		for (const [id, slot] of record.images) if (slot.kind === kind && !ids.has(id)) {
			captureViewport(true);
			this.remove(record, id);
		}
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
				captureViewport();
				for (const entry of older.records) this.clear(entry);
				this.options.requestRender();
				if (this.imageBytes + netBytes <= MAX_IMAGE_BYTES) break;
			}
		}
		return this.imageBytes + netBytes <= MAX_IMAGE_BYTES;
	}

	async mount(record: FigureRecord, id: string, order: number, input: FigureMount, valid: () => boolean, signal?: AbortSignal): Promise<boolean> {
		const { svg, size, asset } = input;
		const protocol = activeImageProtocol();
		const sixel = protocol === "sixel" ? { cellHeightPx: size.cells.heightPx } : undefined;
		const key = `${input.key}:${protocol ?? "none"}:${size.widthPx}x${size.heightPx}:${size.canvasWidthPx}x${size.canvasHeightPx}:${sixel?.cellHeightPx ?? 0}`;
		let png = this.pngs.get(key);
		const uncached = png === undefined;
		if (uncached) png = await this.raster.rasterize(key, svg, size.widthPx, size.heightPx,
			{ widthPx: size.canvasWidthPx, heightPx: size.canvasHeightPx }, signal, sixel);
		if (!valid()) return false;
		if (!png) {
			if (uncached) this.pngs.set(key, null, 128);
			return false;
		}

		const master = Buffer.from(svg).toString("base64");
		const bytes = png.bytes * (size.textEmPx ? 8 : 4) + master.length * 2 + (asset.source?.length ?? 0) * 2;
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
		const stored: FigureAsset = {
			...asset, mimeType: "image/svg+xml", data: master, width: size.rasterWidthPx, height: size.rasterHeightPx,
			textEmPx: size.textEmPx ?? asset.textEmPx,
		};
		captureViewport(true);
		this.remove(record, id);
		record.images.set(id, { key, preparation: input.preparation, assetId: asset.id, kind: asset.kind, image, bytes, source: asset.source, asset: stored });
		this.imageBytes += bytes;
		registerSharedFigure(stored);
		return true;
	}

	reset(): void {
		for (const message of this.options.messages()) for (const record of message.records) this.clear(record);
		this.raster.close();
		this.pngs.clear();
		clearSharedCropCache();
		clearSixelRegistry();
		this.imageBytes = 0;
		this.hidden = false;
	}
}
