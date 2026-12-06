import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { TuiAltScreen, TuiMainScreen } from "@earendil-works/pi-tui";
import { hookMethod, type MethodBehavior } from "./hooks.ts";

type ChatLike = { children: unknown[] };
const HOSTS = Symbol.for("ltc-tui.transcript.hosts");
const shared = globalThis as typeof globalThis & { [HOSTS]?: WeakMap<object, ChatLike> };
const hosts: WeakMap<object, ChatLike> = shared[HOSTS] ?? new WeakMap();
shared[HOSTS] = hosts;

export function bindTranscriptHost(host: { ui?: { terminal?: object }; chatContainer?: unknown }): boolean {
	const chat = host.chatContainer as ChatLike & Record<string, unknown> | undefined;
	if (!host.ui?.terminal || !chat || !Array.isArray(chat.children)
		|| !["render", "handleMouse", "addChild", "removeChild", "clear"].every(method => typeof chat[method] === "function")) return false;
	hosts.set(host.ui.terminal, chat);
	return true;
}

export function installTranscriptHost(): void {
	hookMethod(InteractiveMode.prototype, "createExtensionUIContext", "transcript.host", (host, args, original) => {
		bindTranscriptHost(host);
		return original.apply(host, args);
	});
}

export function isKind(child: unknown, kind: abstract new (...args: any[]) => unknown): boolean {
	return child instanceof kind
		|| (typeof child === "object" && child !== null && (child as { constructor?: { name?: string } }).constructor?.name === kind.name);
}

export function findChat(tui: unknown): ChatLike | undefined {
	const terminal = (tui as { terminal?: object } | undefined)?.terminal;
	return terminal && hosts.get(terminal);
}

export function installFigureRenderHook(behavior: MethodBehavior): void {
	for (const renderer of [TuiMainScreen, TuiAltScreen]) {
		const prototype = renderer?.prototype;
		if (prototype) hookMethod(prototype, "doRender", "figures.visibility", behavior);
	}
}
