import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import { hookMethod } from "./hooks.ts";
import { findChat, isKind } from "./transcript.ts";

export interface AssistantMessageData {
	role?: string;
}

export interface AssistantView {
	lastMessage?: AssistantMessageData;
	isStreaming?: boolean;
	contentContainer?: { children: unknown[] };
}

let transform: ((view: AssistantView) => void) | undefined;

export function registerAssistantTransform(handler: (view: AssistantView) => void): boolean {
	transform = handler;
	return hookMethod(AssistantMessageComponent.prototype, "updateContent", "assistant.content", (self, args, original) => {
		const result = original.apply(self, args);
		try {
			transform?.(self as AssistantView);
		} catch {
			return result;
		}
		return result;
	});
}

export function assistantViews(tui: unknown): AssistantView[] {
	return (findChat(tui)?.children ?? []).filter(child => isKind(child, AssistantMessageComponent)) as AssistantView[];
}
