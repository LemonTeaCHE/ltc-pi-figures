export type Language = "zh" | "en";

export function tr(language: Language, zh: string, en: string): string {
	return language === "zh" ? zh : en;
}

export interface BannerLabels {
	tools: string; skills: string; working: string; done: string;
}
export const INFO_LABELS: Record<Language, BannerLabels> = {
	zh: { tools: "可用工具", skills: "可用技能", working: "运行中", done: "完成" },
	en: { tools: "Tools", skills: "Skills", working: "working", done: "done" },
};
