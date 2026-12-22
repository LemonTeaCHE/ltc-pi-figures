import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

export function readBoundedText(path: string, maxBytes = 1024 * 1024): string {
	const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
	try {
		const info = fstatSync(fd);
		if (!info.isFile()) throw new Error("Expected a regular metadata file");
		if (info.size > maxBytes) throw new Error(`Metadata exceeds the ${maxBytes} byte budget`);
		let buffer = Buffer.allocUnsafe(Math.min(info.size + 1, maxBytes + 1));
		let length = 0;
		while (true) {
			if (length === buffer.length) {
				if (length > maxBytes) break;
				const grown = Buffer.allocUnsafe(Math.min(Math.max(buffer.length * 2, 4096), maxBytes + 1));
				buffer.copy(grown); buffer = grown;
			}
			const count = readSync(fd, buffer, length, buffer.length - length, null);
			if (!count) break;
			length += count;
		}
		if (length > maxBytes) throw new Error(`Metadata exceeds the ${maxBytes} byte budget`);
		return buffer.toString("utf8", 0, length);
	} finally { closeSync(fd); }
}
