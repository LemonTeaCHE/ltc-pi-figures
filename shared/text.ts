import { stripTerminalSequences } from "@earendil-works/pi-tui";

export function sanitizeStatus(text: string): string {
	return stripTerminalSequences(text)
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}
