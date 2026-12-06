import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { tr } from "./shared/labels.ts";
import { normalizeConfig, type Config } from "./config.ts";
import { configFilePath } from "./config-file.ts";

export interface CommandDeps {
	config: () => Config;
	commit: (ctx: ExtensionContext, next: Config, note: string) => void;
}

const SUBCOMMANDS = [
	["status", "查看配置与运行状态", "Show current config and status"],
	["on", "开启图形渲染并保存设置", "Enable figure rendering and save config"],
	["off", "关闭图形渲染并保存设置", "Disable figure rendering and save config"],
	["reset", "恢复全部默认配置", "Reset all settings to defaults"],
	["set", "修改配置：set <key>=<value>（enabled | language | svg.enabled | mermaid.enabled）", "Update settings: set <key>=<value> (enabled | language | svg.enabled | mermaid.enabled)"],
] as const;

const SETTING_KEYS = ["enabled", "language", "svg.enabled", "mermaid.enabled"] as const;

function parseBool(raw: string): boolean | undefined {
	const lower = raw.trim().toLowerCase();
	if (lower === "on" || lower === "true" || lower === "1") return true;
	if (lower === "off" || lower === "false" || lower === "0") return false;
	return undefined;
}

function applySetting(target: Config, key: string, rawValue: string, language: Config["language"]): string | undefined {
	switch (key) {
		case "enabled": {
			const parsed = parseBool(rawValue);
			if (parsed === undefined) return tr(language, `enabled 可选：on | off（收到 ${rawValue}）`, `enabled expects on | off (received ${rawValue})`);
			target.enabled = parsed;
			return undefined;
		}
		case "language": {
			const lower = rawValue.trim().toLowerCase();
			if (lower !== "zh" && lower !== "en") return tr(language, `language 可选：zh | en（收到 ${rawValue}）`, `language expects zh | en (received ${rawValue})`);
			target.language = lower;
			return undefined;
		}
		case "svg.enabled": {
			const parsed = parseBool(rawValue);
			if (parsed === undefined) return tr(language, `svg.enabled 可选：on | off（收到 ${rawValue}）`, `svg.enabled expects on | off (received ${rawValue})`);
			target.svg.enabled = parsed;
			return undefined;
		}
		case "mermaid.enabled": {
			const parsed = parseBool(rawValue);
			if (parsed === undefined) return tr(language, `mermaid.enabled 可选：on | off（收到 ${rawValue}）`, `mermaid.enabled expects on | off (received ${rawValue})`);
			target.mermaid.enabled = parsed;
			return undefined;
		}
		default:
			return tr(
				language,
				`未知配置项：${key}（支持：${SETTING_KEYS.join(" · ")}）`,
				`Unknown setting: ${key} (supported: ${SETTING_KEYS.join(" · ")})`,
			);
	}
}

function statusText(config: Config): string {
	const flag = (value: boolean) => (value ? "on" : "off");
	return [
		tr(
			config.language,
			`ltc-figures · 总开关 ${flag(config.enabled)} · 语言 ${config.language}`,
			`ltc-figures · enabled ${flag(config.enabled)} · language ${config.language}`,
		),
		`SVG ${flag(config.svg.enabled)} · Mermaid ${flag(config.mermaid.enabled)}`,
		`config ${configFilePath()}`,
	].join("\n");
}

function tokenizeArguments(raw: string, language: Config["language"] = "zh"): string[] {
	const tokens: string[] = [];
	let token = "";
	let started = false;
	let quote: string | undefined;
	for (let i = 0; i < raw.length; i++) {
		const char = raw[i];
		if (char === "\\" && quote !== "'" && /[\s'"\\]/u.test(raw[i + 1] ?? "")) {
			token += raw[++i];
			started = true;
		} else if (quote) {
			if (char === quote) quote = undefined;
			else token += char;
		} else if (char === "'" || char === '"') {
			quote = char;
			started = true;
		} else if (/\s/u.test(char)) {
			if (started) tokens.push(token);
			token = "";
			started = false;
		} else {
			token += char;
			started = true;
		}
	}
	if (quote) throw new Error(tr(language, "引号未闭合", "Unclosed quote"));
	if (started) tokens.push(token);
	return tokens;
}

function usageText(language: Config["language"]): string {
	return tr(
		language,
		`用法：/ltc-figures [status | on | off | reset | set <key>=<value> ...]\n支持配置项：${SETTING_KEYS.join(" · ")}`,
		`Usage: /ltc-figures [status | on | off | reset | set <key>=<value> ...]\nSupported settings: ${SETTING_KEYS.join(" · ")}`,
	);
}

export function registerLtcFiguresCommands(pi: ExtensionAPI, deps: CommandDeps): void {
	pi.registerCommand("ltc-figures", {
		description: "ltc-figures 终端图形渲染配置（SVG 与 Mermaid）",
		getArgumentCompletions: (prefix) => {
			const query = prefix.trimStart().toLowerCase();
			if (/\s/u.test(query)) return null;
			const language = deps.config().language;
			const matches = SUBCOMMANDS.filter(([name]) => name.startsWith(query));
			return matches.length
				? matches.map(([name, zh, en]) => ({ value: name, label: name, description: tr(language, zh, en) }))
				: null;
		},
		handler: async (args, ctx) => {
			let tokens: string[];
			try {
				tokens = tokenizeArguments(args, deps.config().language);
			} catch (error) {
				ctx.ui.notify(String(error), "warning");
				return;
			}
			const current = deps.config();
			const action = (tokens.shift() ?? "status").toLowerCase();
			const clone = (): Config => structuredClone(current);
			const commit = (next: Config, note: string) => deps.commit(ctx, next, note);

			switch (action) {
				case "status":
					ctx.ui.notify(statusText(current), "info");
					return;
				case "on":
					commit({ ...clone(), enabled: true }, tr(current.language, "ltc-figures 已启用", "ltc-figures enabled"));
					return;
				case "off":
					commit({ ...clone(), enabled: false }, tr(current.language, "ltc-figures 已关闭", "ltc-figures disabled"));
					return;
				case "reset":
					commit(normalizeConfig(undefined), tr(current.language, "ltc-figures 已恢复默认配置", "ltc-figures reset to defaults"));
					return;
				case "set": {
					if (tokens.length === 0) return ctx.ui.notify(usageText(current.language), "info");
					const next = clone();
					for (const token of tokens) {
						const eq = token.indexOf("=");
						if (eq <= 0) {
							return ctx.ui.notify(
								tr(current.language, `用法：set key=value（收到 ${token}）`, `Usage: set key=value (received ${token})`),
								"warning",
							);
						}
						const error = applySetting(next, token.slice(0, eq), token.slice(eq + 1), current.language);
						if (error) return ctx.ui.notify(error, "warning");
					}
					commit(next, tr(next.language, `已更新 ${tokens.length} 项配置`, `Updated ${tokens.length} setting(s)`));
					return;
				}
				default:
					ctx.ui.notify(usageText(current.language), "warning");
					return;
			}
		},
	});
}
