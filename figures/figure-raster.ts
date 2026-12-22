import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

export interface MermaidText {
	success: boolean;
	lines: string[];
	width: number;
}

export interface FigurePng {
	readonly data: string;
	readonly widthPx: number;
	readonly heightPx: number;
	readonly bytes: number;
	readonly sixel?: readonly string[];
}
export interface DiagramInput {
	kind: "mermaid";
	source: string;
	width: number;
	em: number;
	palette: Readonly<Record<string, string>>;
}
export interface SvgInput {
	source: string;
	em: number;
	palette: Readonly<Record<string, string>>;
}
export interface PreparedSvg {
	svg: string;
	width: number;
	height: number;
	textEmPx?: number;
	title: string;
	badge?: string;
}
export interface ComposedSvg { prepared?: PreparedSvg; failure?: "layout" | "presentation" }
export type FigureLayout = { kind: "diagram"; input: DiagramInput }
	| { kind: "svg"; input: SvgInput };
type Profile = "figure";
type Result = FigurePng | PreparedSvg | MermaidText | ComposedSvg;
interface RasterCanvas { widthPx: number; heightPx: number }
interface PresentationInput {
	natural: Omit<PreparedSvg, "title">;
	palette: Readonly<Record<string, string>>;
	em: number;
	textEm: number;
	frame?: boolean;
}
interface SixelOptions { cellHeightPx: number }
type Task = { profile: Profile; svg: string; widthPx: number; heightPx: number; canvas?: RasterCanvas; sixel?: SixelOptions }
	| { profile: "present"; input: PresentationInput }
	| { profile: "compose"; input: { layout: FigureLayout; presentation: Omit<PresentationInput, "natural"> } }
	| { profile: "mermaid-text"; input: { source: string; width: number; theme: Record<string, string> } };
interface Waiter {
	owner: symbol;
	signal?: AbortSignal;
	cleanup(): void;
	promise: Promise<Result | null>;
	resolve(value: Result | null): void;
}
interface Job {
	id: number;
	key: string;
	task: Task;
	bytes: number;
	waiters: Map<symbol, Waiter>;
	phase?: "presentation";
}

class RasterQueue {
	private child?: ChildProcess;
	private readonly pending = new Map<string, Job>();
	private queue: Job[] = [];
	private current?: Job;
	private timer?: ReturnType<typeof setTimeout>;
	private sequence = 0;
	private queuedBytes = 0;
	private unavailable = false;
	private idleTimer?: ReturnType<typeof setTimeout>;
	private orphanTimer?: ReturnType<typeof setTimeout>;

	request(owner: symbol, cacheKey: string, task: Task, signal?: AbortSignal): Promise<Result | null> {
		if (signal?.aborted) return Promise.resolve(null);
		const key = `${task.profile}:${cacheKey}`;
		let job = this.pending.get(key);
		const found = job && [...job.waiters.values()].find(waiter => waiter.owner === owner && waiter.signal === signal);
		if (found) return found.promise;
		if (!job) {
			if (this.current && !this.current.waiters.size) this.abandon();
			const bytes = Buffer.byteLength("svg" in task ? task.svg : JSON.stringify(task.input));
			if (this.unavailable || this.pending.size >= 32 || this.queuedBytes + bytes > 8 * 1024 * 1024) return Promise.resolve(null);
			job = { key, task, id: ++this.sequence, bytes, waiters: new Map() };
			this.pending.set(key, job); this.queue.push(job); this.queuedBytes += bytes;
		}
		let resolve!: Waiter["resolve"];
		const promise = new Promise<Result | null>(settle => { resolve = settle; });
		const token = Symbol(), current = job;
		const abort = () => this.cancel(current, token);
		job.waiters.set(token, { owner, signal, promise, resolve, cleanup: () => signal?.removeEventListener("abort", abort) });
		if (job === this.current) { clearTimeout(this.orphanTimer); this.orphanTimer = undefined; }
		signal?.addEventListener("abort", abort, { once: true });
		if (signal?.aborted) abort();
		else this.pump();
		return promise;
	}

	private cancel(job: Job, token: symbol, pump = true): void {
		const waiter = job.waiters.get(token);
		if (!waiter) return;
		waiter.cleanup(); waiter.resolve(null); job.waiters.delete(token);
		if (job.waiters.size) return;
		if (job === this.current) {
			this.orphanTimer ??= setTimeout(() => {
				this.orphanTimer = undefined;
				if (this.current === job && !job.waiters.size) this.abandon();
			}, 150);
			if (pump) this.pump();
			return;
		}
		this.pending.delete(job.key); this.queuedBytes -= job.bytes;
		this.queue = this.queue.filter(entry => entry !== job);
		if (pump) this.pump();
	}

	private settle(job: Job, result: Result | null): void {
		const value = job.task.profile === "compose" && !result ? { failure: job.phase ?? "layout" } as ComposedSvg : result;
		for (const waiter of job.waiters.values()) { waiter.cleanup(); waiter.resolve(value); }
		job.waiters.clear();
	}

	release(owner: symbol): void {
		for (const job of this.pending.values()) for (const [token, waiter] of job.waiters) {
			if (waiter.owner === owner) this.cancel(job, token, false);
		}
		if (![...this.pending.values()].some(job => job.waiters.size)) {
			this.fail(false);
			return;
		}
		this.pump();
	}

	private stopProcess(): void {
		clearTimeout(this.orphanTimer); this.orphanTimer = undefined;
		clearTimeout(this.idleTimer); this.idleTimer = undefined;
		clearTimeout(this.timer); this.timer = undefined;
		const child = this.child; this.child = undefined;
		child?.kill("SIGKILL");
	}

	private fail(unavailable: boolean): void {
		this.stopProcess();
		for (const job of this.pending.values()) this.settle(job, null);
		this.pending.clear(); this.queue = []; this.current = undefined;
		this.queuedBytes = 0; this.unavailable = unavailable;
	}

	private abandon(): void {
		clearTimeout(this.orphanTimer); this.orphanTimer = undefined;
		clearTimeout(this.timer); this.timer = undefined;
		const job = this.current;
		const child = this.child;
		this.child = undefined; this.current = undefined;
		child?.kill("SIGKILL");
		if (job) {
			this.pending.delete(job.key); this.queuedBytes -= job.bytes;
			this.settle(job, null);
		}
		this.pump();
	}

	private start(): ChildProcess | undefined {
		let child: ChildProcess;
		try {
			child = fork(fileURLToPath(new URL("./figure-worker.mjs", import.meta.url)), [], {
				execArgv: ["--max-old-space-size=192"], serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
			});
		} catch { return undefined; }
		child.on("message", (message: { id: number; result?: MermaidText; prepared?: PreparedSvg; png?: Uint8Array; widthPx?: number; heightPx?: number; sixel?: string[]; phase?: "presentation"; error?: string }) => {
			if (!message || typeof message !== "object") return;
			const job = this.current;
			if (this.child !== child || message.id !== job?.id) return;
			if (job.task.profile === "compose" && message.phase === "presentation" && !job.phase) {
				job.phase = message.phase;
				clearTimeout(this.timer);
				this.timer = setTimeout(() => this.abandon(), 20_000);
				return;
			}
			clearTimeout(this.orphanTimer); this.orphanTimer = undefined;
			clearTimeout(this.timer); this.timer = undefined; this.current = undefined;
			this.pending.delete(job.key); this.queuedBytes -= job.bytes;
			let result: Result | null = null;
			if (!message.error) {
				if (job.task.profile === "mermaid-text") result = message.result ?? null;
				else if (job.task.profile === "present") result = message.prepared ?? null;
				else if (job.task.profile === "compose" && message.prepared) result = { prepared: message.prepared };
				else if (message.png && message.widthPx && message.heightPx) result = {
					data: Buffer.from(message.png).toString("base64"), widthPx: message.widthPx,
					heightPx: message.heightPx, bytes: message.png.byteLength,
					...(message.sixel ? { sixel: message.sixel } : {}),
				};
			}
			this.settle(job, result);
			if (!this.current) { child.unref(); child.channel?.unref?.(); }
			this.pump();
		});
		const abandon = () => { if (this.child === child) this.abandon(); };
		child.on("error", abandon); child.on("exit", abandon); child.on("disconnect", abandon);
		child.unref(); if (typeof child.channel?.unref === "function") child.channel.unref();
		return child;
	}

	private pump(): void {
		if (this.current && !this.current.waiters.size && this.queue.length) { this.abandon(); return; }
		if (this.current || this.unavailable) return;
		clearTimeout(this.idleTimer); this.idleTimer = undefined;
		if (!this.queue.length) {
			if (this.child) {
				this.idleTimer = setTimeout(() => this.stopProcess(), 30_000);
				this.idleTimer.unref();
			}
			return;
		}
		const job = this.queue.shift()!;
		for (let attempt = 0; attempt < 2; attempt++) {
			if (!this.child?.connected) this.child = this.start();
			const child = this.child;
			if (!child) break;
			this.current = job;
			this.timer = setTimeout(() => this.abandon(), 20_000);
			child.ref(); child.channel?.ref?.();
			try {
				child.send({ id: job.id, ...job.task }, error => {
					if (error && this.child === child && this.current === job) this.abandon();
				});
				return;
			}
			catch { clearTimeout(this.timer); this.timer = undefined; this.current = undefined; this.stopProcess(); }
		}
		this.current = undefined;
		this.fail(true);
	}
}

const queue = new RasterQueue();

export class FigureRasterizer {
	private readonly owner = Symbol();
	constructor(private readonly profile: Profile = "figure") {}
	rasterize(key: string, svg: string, widthPx: number, heightPx: number, canvas?: RasterCanvas, signal?: AbortSignal, sixel?: SixelOptions): Promise<FigurePng | null> {
		return queue.request(this.owner, `${key}:${widthPx}x${heightPx}:${canvas?.widthPx ?? widthPx}x${canvas?.heightPx ?? heightPx}:${sixel?.cellHeightPx ?? 0}`,
			{ profile: this.profile, svg, widthPx, heightPx, canvas, ...(sixel ? { sixel } : {}) }, signal) as Promise<FigurePng | null>;
	}
	compose(key: string, layout: FigureLayout, presentation: Omit<PresentationInput, "natural">, signal?: AbortSignal): Promise<ComposedSvg | null> {
		return queue.request(this.owner, key, { profile: "compose", input: { layout, presentation } }, signal) as Promise<ComposedSvg | null>;
	}
	present(key: string, natural: PresentationInput["natural"], palette: PresentationInput["palette"], em: number, textEm = em, presentation: { frame?: boolean } = {}, signal?: AbortSignal): Promise<PreparedSvg | null> {
		return queue.request(this.owner, key, { profile: "present", input: { natural, palette, em, textEm, ...presentation } }, signal) as Promise<PreparedSvg | null>;
	}
	mermaidText(key: string, source: string, width: number, theme: Record<string, string>, signal?: AbortSignal): Promise<MermaidText | null> {
		return queue.request(this.owner, key, { profile: "mermaid-text", input: { source, width, theme } }, signal) as Promise<MermaidText | null>;
	}
	close(): void { queue.release(this.owner); }
}
