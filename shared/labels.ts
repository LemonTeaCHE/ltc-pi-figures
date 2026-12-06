export type Language = "zh" | "en";

export function tr(language: Language, zh: string, en: string): string {
	return language === "zh" ? zh : en;
}
