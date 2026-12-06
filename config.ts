import type { Language } from "./shared/labels.ts";

export type { Language } from "./shared/labels.ts";

export const DEFAULT_CONFIG = {
	enabled: true,
	language: "zh" as Language,
	figures: { enabled: true },
	mermaid: { enabled: true },
};

export type Config = typeof DEFAULT_CONFIG;

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	return typeof value === "string" && (allowed as readonly string[]).includes(value)
		? (value as T)
		: fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function object(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: {};
}

export function normalizeConfig(raw: unknown): Config {
	const input = object(raw);
	const figures = object(input.figures);
	const mermaid = object(input.mermaid);
	return {
		enabled: bool(input.enabled, DEFAULT_CONFIG.enabled),
		language: pick(input.language, ["zh", "en"], DEFAULT_CONFIG.language),
		figures: { enabled: bool(figures.enabled, DEFAULT_CONFIG.figures.enabled) },
		mermaid: { enabled: bool(mermaid.enabled, DEFAULT_CONFIG.mermaid.enabled) },
	};
}
