import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { normalizeConfig, type Config } from "./config.ts";
import { loadConfig, saveConfig } from "./config-file.ts";
import { registerLtcFiguresCommands } from "./commands.ts";
import { createFigureController } from "./figures/figure-controller.ts";
import { installTranscriptHost } from "./host/transcript.ts";
import { SessionEpoch } from "./util/epoch.ts";
import { tr } from "./shared/labels.ts";

const PROBE_WIDGET_KEY = "ltc-figures-probe";

export default async function (pi: ExtensionAPI) {
	installTranscriptHost();

	let config: Config = loadConfig();
	let activeCtx: ExtensionContext | undefined;
	let activeTui: TUI | undefined;
	let probeInstalled = false;
	const epochs = new SessionEpoch();
	let sessionToken = 0;

	const currentTui = (): TUI | undefined => activeTui;
	const requestRender = (): void => { currentTui()?.requestRender(); };

	const ensureProbeWidget = (ctx: ExtensionContext): void => {
		if (activeTui || probeInstalled || ctx.mode !== "tui" || typeof ctx.ui.setWidget !== "function") return;
		ctx.ui.setWidget(PROBE_WIDGET_KEY, (tui) => {
			activeTui = tui;
			return { render: () => [], invalidate() {}, dispose() {} };
		}, { placement: "belowEditor" });
		probeInstalled = true;
	};

	const releaseProbeWidget = (ctx: ExtensionContext): void => {
		if (!probeInstalled) return;
		probeInstalled = false;
		activeTui = undefined;
		if (ctx.mode === "tui" && typeof ctx.ui.setWidget === "function") {
			ctx.ui.setWidget(PROBE_WIDGET_KEY, undefined, { placement: "belowEditor" });
		}
	};

	const figures = createFigureController({
		config: () => config,
		theme: () => activeCtx?.ui.theme,
		tui: currentTui,
		epochs,
		epoch: () => sessionToken,
		requestRender,
		onLoadError: () => activeCtx?.ui.notify(tr(config.language,
			"ltc-figures 渲染模块加载失败。请在插件项目根目录执行 npm install --omit=dev --legacy-peer-deps，然后 /reload。",
			"ltc-figures rendering could not load. Run npm install --omit=dev --legacy-peer-deps in the extension project root, then /reload."), "warning"),
	});

	const apply = (ctx: ExtensionContext): void => {
		if (ctx.mode !== "tui") {
			figures.shutdown();
			return;
		}
		const rich = config.enabled && Boolean(config.svg.enabled || config.mermaid.enabled);
		if (rich) ensureProbeWidget(ctx);
		else releaseProbeWidget(ctx);
		figures.apply(rich);
		requestRender();
	};

	const beginSession = (ctx: ExtensionContext): void => {
		sessionToken = epochs.begin();
		activeCtx = ctx;
		figures.shutdown();
		config = loadConfig((message, level) => {
			if (ctx.mode === "tui") ctx.ui.notify(message, level);
		});
		apply(ctx);
	};

	pi.on("before_agent_start", (event, ctx) => {
		if (ctx.mode !== "tui" || !config.enabled) return;
		const formats: string[] = [];
		if (config.svg.enabled) formats.push("`svg`");
		if (config.mermaid.enabled) formats.push("`mermaid`");
		if (!formats.length) return;
		event.systemPromptOptions.promptGuidelines.push(
			`This terminal renders fenced ${formats.join(" and ")} code blocks inline as diagrams. When explaining architecture, flows, data, or relationships, output a focused ${formats.join(" or ")} block directly.`,
		);
	});

	pi.on("session_start", (_event, ctx) => {
		beginSession(ctx);
	});

	pi.on("session_switch", (_event, ctx) => {
		beginSession(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		sessionToken = epochs.begin();
		activeCtx = ctx;
		figures.reset();
		apply(ctx);
	});

	pi.on("session_shutdown", () => {
		sessionToken = epochs.begin();
		figures.shutdown();
		if (activeCtx) releaseProbeWidget(activeCtx);
		activeTui = undefined;
		activeCtx = undefined;
	});

	const persistConfig = (ctx: ExtensionContext, next: Config): boolean => {
		const normalized = normalizeConfig(next);
		const saved = saveConfig(normalized);
		config = normalized;
		apply(ctx);
		return saved;
	};

	registerLtcFiguresCommands(pi, {
		config: () => config,
		commit: (ctx, next, note) => {
			const saved = persistConfig(ctx, next);
			ctx.ui.notify(
				saved ? note : tr(next.language, `${note}（配置写入失败）`, `${note} (failed to save config)`),
				saved ? "info" : "warning",
			);
		},
	});
}
