export type MethodBehavior = (self: any, args: any[], original: (...args: any[]) => any) => any;

interface HookRecord {
	method: string;
	behavior: MethodBehavior;
	original?: (...args: any[]) => any;
	wrapper: (...args: any[]) => any;
	descriptor?: PropertyDescriptor;
}

function hookRecord(value: unknown): HookRecord | undefined {
	return typeof value === "object" && value !== null ? (value as HookRecord) : undefined;
}

const NEXT = Symbol.for("ltc.hook.next");

function inHookChain(head: unknown, target: unknown): boolean {
	let cursor: unknown = head;
	const seen = new Set<unknown>();
	while (typeof cursor === "function" && !seen.has(cursor)) {
		if (cursor === target) return true;
		seen.add(cursor);
		cursor = (cursor as unknown as Record<PropertyKey, unknown>)[NEXT];
	}
	return false;
}

export function hookMethod<T extends object>(target: T, method: string, name: string, behavior: MethodBehavior): boolean {
	const holder = target as unknown as Record<PropertyKey, unknown>;
	const key = Symbol.for(`ltc-figures.hook.${name}`);
	const existing = Object.hasOwn(holder, key) ? hookRecord(holder[key]) : undefined;
	if (existing) {
		if (!existing.method && typeof existing.behavior === "function") {
			existing.method = method;
			existing.wrapper = holder[method] as HookRecord["wrapper"];
		}
		if (existing.method !== method || !inHookChain(holder[method], existing.wrapper)) return false;
		existing.behavior = behavior;
		return true;
	}
	if (!Object.isExtensible(target)) return false;
	const original = holder[method];
	if (typeof original !== "function") return false;
	const descriptor = Object.getOwnPropertyDescriptor(target, method);
	if (descriptor && (!descriptor.configurable || descriptor.writable === false || descriptor.get)) return false;
	const record: HookRecord = {
		method,
		behavior,
		original: original as HookRecord["original"],
		descriptor,
		wrapper: undefined as unknown as HookRecord["wrapper"],
	};
	record.wrapper = function (this: unknown, ...args: any[]) {
		return record.behavior(this, args, record.original!);
	};
	Object.defineProperty(record.wrapper, NEXT, { value: original, configurable: true });
	try {
		Object.defineProperty(holder, method, { ...descriptor, configurable: true, writable: true, value: record.wrapper });
		Object.defineProperty(holder, key, { value: record, configurable: true });
		return true;
	} catch {
		return false;
	}
}
