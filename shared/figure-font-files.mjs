import fs from "node:fs";
import path from "node:path";

let installed;

export function fontFiles() {
	if (!installed) {
		let family, mono, wide;
		if (process.platform === "darwin") {
			family = "Menlo";
			mono = ["/System/Library/Fonts/Menlo.ttc"];
			wide = ["/System/Library/Fonts/Hiragino Sans GB.ttc"];
		} else if (process.platform === "win32") {
			const fonts = path.join(process.env.WINDIR || process.env.SystemRoot || "C:\\Windows", "Fonts");
			family = "Consolas";
			mono = ["consola.ttf", "consolab.ttf", "consolai.ttf", "consolaz.ttf"].map(file => path.join(fonts, file));
			wide = ["msyh.ttc", "msyhbd.ttc"].map(file => path.join(fonts, file));
		} else {
			throw new Error("Figure fonts require macOS or Windows 11");
		}
		const exists = file => {
			try { return fs.statSync(file).isFile(); } catch { return false; }
		};
		installed = { family, mono: mono.filter(exists), wide: wide.filter(exists) };
	}
	if (!installed.mono.length) throw new Error("System monospace font unavailable");
	return installed;
}
