const CAPTURE_KEY = Symbol.for("ltc-tui.viewport.capture");

export function captureViewport(preservePending = false): void {
	const capture = (globalThis as typeof globalThis & { [CAPTURE_KEY]?: (preserve?: boolean) => void })[CAPTURE_KEY];
	try {
		capture?.(preservePending);
	} catch {
		return;
	}
}
