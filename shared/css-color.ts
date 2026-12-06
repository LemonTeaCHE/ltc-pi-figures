const NAMED_COLORS = new Set(
	"black white transparent red green blue gray grey orange purple pink cyan magenta yellow lime navy teal silver maroon olive aqua fuchsia".split(" "),
);

export function sanitizeCssColor(value: string | undefined): string | undefined {
	const text = value?.trim();
	if (!text || /[\x00-\x1f\x7f<>"';]/.test(text)) return undefined;
	if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(text)) return text;
	if (/^(?:rgb|rgba|hsl|hsla)\([\d.,%\s/+\-]+\)$/i.test(text)) return text;
	const name = text.toLowerCase();
	return NAMED_COLORS.has(name) || name === "rebeccapurple" ? text : undefined;
}
