import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { FIGURE_SCHEMA } from "./figures/schema.ts";
import { normalizeConfig, type Config } from "./config.ts";
import { loadConfig, saveConfig } from "./config-file.ts";
import { registerLtcFiguresCommands } from "./commands.ts";
import { createChartController } from "./charts/chart-controller.ts";
import { installTranscriptHost } from "./host/transcript.ts";
import { SessionEpoch } from "./util/epoch.ts";
import { tr } from "./shared/labels.ts";

const PROBE_WIDGET_KEY = "ltc-figures-probe";

export function registerFigureSchemaTool(pi: ExtensionAPI): void {
	pi.registerTool(defineTool({
		name: "tui_figure_schema",
		label: "JSON chart schema",
		description: "Get the JSON Schema for generating charts, diagrams and composed views in tui-figure code blocks. Describe content, data, relationships and grouping with the schema's components; the plugin handles layout, typography and theme colors. Output the complete JSON in a top-level tui-figure code block, with a brief explanation of the result.",
		parameters: Type.Object({}, { additionalProperties: false }),
		annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		async execute() {
			return {
				content: [{ type: "text", text: JSON.stringify(FIGURE_SCHEMA, null, 2) }],
				details: undefined,
			};
		},
	}));
}

export default async function (pi: ExtensionAPI) {
	registerFigureSchemaTool(pi);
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

	const charts = createChartController({
		config: () => config,
		theme: () => activeCtx?.ui.theme,
		tui: currentTui,
		epochs,
		epoch: () => sessionToken,
		requestRender,
		onLoadError: () => activeCtx?.ui.notify(tr(config.language,
			"图表模块加载失败。请在插件项目根目录执行 npm install --omit=dev --legacy-peer-deps，然后 /reload。",
			"Figure rendering could not load. Run npm install --omit=dev --legacy-peer-deps in the extension project root, then /reload."), "warning"),
	});

	const apply = (ctx: ExtensionContext): void => {
		if (ctx.mode !== "tui") {
			charts.shutdown();
			return;
		}
		const rich = config.enabled && Boolean(config.figures.enabled || config.mermaid.enabled);
		if (rich) ensureProbeWidget(ctx);
		else releaseProbeWidget(ctx);
		charts.apply(rich);
		requestRender();
	};

	const beginSession = (ctx: ExtensionContext): void => {
		sessionToken = epochs.begin();
		activeCtx = ctx;
		charts.shutdown();
		config = loadConfig((message, level) => {
			if (ctx.mode === "tui") ctx.ui.notify(message, level);
		});
		apply(ctx);
	};

	pi.on("session_start", (_event, ctx) => {
		beginSession(ctx);
	});

	pi.on("session_switch", (_event, ctx) => {
		beginSession(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		sessionToken = epochs.begin();
		activeCtx = ctx;
		charts.reset();
		apply(ctx);
	});

	pi.on("session_shutdown", () => {
		sessionToken = epochs.begin();
		charts.shutdown();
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
			ctx.ui.notify(saved ? note : `${note}（配置写入失败）`, saved ? "info" : "warning");
		},
	});
}
