export interface Measure { minimum: number; preferred: number }
export interface Track extends Measure { grow?: number }

export function allocateTracks(tracks: readonly Track[], available: number, gap = 0): number[] {
	const room = Math.max(0, available - Math.max(0, tracks.length - 1) * gap);
	const widths = tracks.map(track => Math.max(track.minimum, track.preferred));
	const total = widths.reduce((a, b) => a + b, 0);
	if (total > room) {
		const flexible = tracks.reduce((sum, track, index) => sum + widths[index]! - track.minimum, 0);
		const deficit = Math.min(flexible, total - room);
		return widths.map((width, index) => width - (flexible ? deficit * (width - tracks[index]!.minimum) / flexible : 0));
	}
	const growth = tracks.reduce((sum, track) => sum + (track.grow ?? 0), 0);
	return widths.map((width, index) => width + (growth ? (room - total) * (tracks[index]!.grow ?? 0) / growth : 0));
}

export function packRows(widths: readonly number[], available: number, gap: number): number[][] {
	const rows: number[][] = [];
	let row: number[] = [], used = 0;
	widths.forEach((width, index) => {
		if (row.length && used + gap + width > available + 0.001) {
			rows.push(row); row = []; used = 0;
		}
		if (row.length) used += gap;
		row.push(index); used += width;
	});
	if (row.length) rows.push(row);
	return rows;
}
