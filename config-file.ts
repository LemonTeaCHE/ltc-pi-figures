import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readBoundedText } from "./shared/bounded-file.ts";
import { atomicFileTransaction } from "./shared/atomic-file.ts";
import { DEFAULT_CONFIG, normalizeConfig, type Config } from "./config.ts";

export function configFilePath(): string {
	return join(getAgentDir(), "ltc-figures.json");
}

export function ensureConfigFile(): void {
	try {
		if (existsSync(configFilePath())) return;
		mkdirSync(getAgentDir(), { recursive: true });
		writeFileSync(configFilePath(), `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, { encoding: "utf-8", flag: "wx", mode: 0o600 });
	} catch {
		return;
	}
}

export function loadConfig(notify?: (message: string, level: "warning") => void): Config {
	const path = configFilePath();
	ensureConfigFile();
	try {
		return normalizeConfig(JSON.parse(readBoundedText(path)));
	} catch (error) {
		if (existsSync(path)) {
			notify?.(
				`ltc-figures.json 读取失败，已用默认配置：${error instanceof Error ? error.message : String(error)}`,
				"warning",
			);
		}
		return normalizeConfig(undefined);
	}
}

export function saveConfig(config: Config): boolean {
	try {
		return atomicFileTransaction(configFilePath(), () => ({
			content: `${JSON.stringify(normalizeConfig(config), null, 2)}\n`,
			value: true,
		}));
	} catch {
		return false;
	}
}
