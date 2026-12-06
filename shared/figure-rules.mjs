import { FIGURE_FONT } from "./figure-font.mjs";

export const FIGURE_CORNERS = Object.freeze({ radius: 0, join: "miter", cap: "butt", edgeCurve: "stepAfter", edgeBends: "sharp" });

export const STROKE_BAND = Object.freeze({ min: 1 / 20, max: 1 / 6.4 });

export function figureFrame(em) {
	return {
		padding: Math.round(em * 0.9),
		stroke: Math.max(1, Number((em / 14).toFixed(2))),
	};
}

export function figureRules(em) {
	if (!Number.isFinite(em) || em <= 0) throw new Error("Figure rules need a positive text size.");
	const frame = figureFrame(em);
	return {
		font: FIGURE_FONT,
		em,
		row: em * 1.25,
		gap: em * 0.35,
		pad: frame.padding,
		columnGap: em * 1.15,
		stroke: {
			base: frame.stroke,
			hairline: Number((frame.stroke * 0.8).toFixed(2)),
			heavy: Number((frame.stroke * 1.5).toFixed(2)),
		},
		marker: em * 0.45,
		tick: em * 0.25,
		bleed: em * 0.2,
		dot: em * 0.3,
		point: { radius: em * 0.17, margin: em * 0.2 },
	};
}
