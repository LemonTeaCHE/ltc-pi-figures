export class LruCache<T> {
	private readonly entries = new Map<string, { value: T; bytes: number }>();
	private used = 0;
	private readonly limit: number;
	private readonly budget: number;
	private readonly evict: (key: string, value: T) => void;
	constructor(limit: number, budget: number, evict: (key: string, value: T) => void = () => {}) {
		this.limit = limit; this.budget = budget; this.evict = evict;
	}
	get size(): number { return this.entries.size; }
	get bytes(): number { return this.used; }
	get(key: string): T | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.value;
	}
	set(key: string, value: T, bytes: number): boolean {
		if (!Number.isFinite(bytes) || bytes < 0 || bytes > this.budget) return false;
		this.remove(key);
		this.entries.set(key, { value, bytes });
		this.used += bytes;
		while (this.entries.size > this.limit || this.used > this.budget) this.remove(this.entries.keys().next().value!);
		return this.entries.has(key);
	}
	private remove(key: string): void {
		const entry = this.entries.get(key);
		if (!entry) return;
		this.entries.delete(key);
		this.used -= entry.bytes;
		this.evict(key, entry.value);
	}
	clear(): void { for (const key of this.entries.keys()) this.remove(key); }
}

export class CachedTasks<T> {
	private readonly cache: LruCache<T>;
	private readonly pending = new Map<string, { controller: AbortController; promise: Promise<T>; readers: Set<symbol> }>();
	constructor(limit: number, budget: number, private readonly maximumPending: number, private readonly measure: (value: T) => number) {
		this.cache = new LruCache(limit, budget);
	}
	get(key: string): T | undefined { return this.cache.get(key); }
	run(key: string, load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal,
		accept: (value: T) => boolean = () => true): Promise<T | undefined> {
		if (signal?.aborted) return Promise.resolve(undefined);
		const ready = this.cache.get(key);
		if (ready !== undefined && accept(ready)) return Promise.resolve(ready);
		let entry = this.pending.get(key);
		if (!entry) {
			if (this.pending.size >= this.maximumPending) return Promise.resolve(undefined);
			const controller = new AbortController();
			const promise: Promise<T> = Promise.resolve().then(() => {
				controller.signal.throwIfAborted();
				return load(controller.signal);
			}).then(value => {
				if (!controller.signal.aborted) this.cache.set(key, value, this.measure(value));
				return value;
			}).finally(() => {
				if (this.pending.get(key)?.promise === promise) this.pending.delete(key);
			});
			const created = { controller, readers: new Set<symbol>(), promise };
			this.pending.set(key, created); entry = created;
		}
		const job = entry, reader = Symbol();
		job.readers.add(reader);
		return new Promise((resolve, reject) => {
			let settled = false;
			const finish = (value: T | undefined, failed = false, error?: unknown) => {
				if (settled) return;
				settled = true; signal?.removeEventListener("abort", abort); job.controller.signal.removeEventListener("abort", abort); job.readers.delete(reader);
				if (!job.readers.size && this.pending.get(key) === job) {
					this.pending.delete(key); job.controller.abort();
				}
				if (failed) reject(error); else resolve(value);
			};
			const abort = () => finish(undefined);
			signal?.addEventListener("abort", abort, { once: true });
			job.controller.signal.addEventListener("abort", abort, { once: true });
			if (signal?.aborted || job.controller.signal.aborted) abort();
			job.promise.then(value => finish(value), error => finish(undefined, true, error));
		});
	}
	cancel(): void {
		for (const job of this.pending.values()) job.controller.abort();
		this.pending.clear();
	}
	clear(): void { this.cancel(); this.cache.clear(); }
}
