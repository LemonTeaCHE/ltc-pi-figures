import { render, toAnsi } from "lovely-mermaid";

export function renderMermaidText({ source, width, theme }) {
	const failure = { success: false, lines: [], width: 0 };
	if (typeof source !== "string" || Buffer.byteLength(source) > 64 * 1024) return failure;
	const prepare = text => {
		try {
			const result = render(text);
			if (!result || !Array.isArray(result.plain) || result.plain.length > 4096 || !Number.isFinite(result.width) || result.width > 4096) return undefined;
			let bytes = 0;
			for (const line of result.plain) { bytes += line.length * 2; if (bytes > 512 * 1024) return undefined; }
			return result;
		} catch { return undefined; }
	};
	const authored = prepare(source);
	if (!authored) return failure;
	let chosen = authored;
	if (width > 0 && authored.width > width && /^(?:graph|flowchart)(?:\s|$)/i.test(source)) {
		const direction = /^(?:graph|flowchart)\s+([A-Za-z]{2})/i.exec(source)?.[1]?.toUpperCase();
		const alternative = prepare(source.replace(/^((?:graph|flowchart))(?:\s+[A-Za-z]{2})?/i, `$1 ${direction === "TD" || direction === "TB" ? "LR" : "TD"}`));
		if (alternative && alternative.width < chosen.width) chosen = alternative;
	}
	let lines;
	try { lines = toAnsi(chosen, theme); } catch { lines = chosen.plain; }
	if (!Array.isArray(lines)) lines = chosen.plain;
	let bytes = 0;
	for (const line of lines) { bytes += line.length * 2; if (bytes > 1024 * 1024) return failure; }
	return { success: true, lines, width: chosen.width };
}
