import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { selectOpenAIModel } from "./shared/openai.ts";

type ModelPreset = {
	modelId: string;
	thinking: "xhigh" | "medium";
	fast: boolean;
};

const MODEL_PRESETS = {
	luna: { modelId: "gpt-6-luna", thinking: "xhigh", fast: true },
	sol: { modelId: "gpt-6.2-sol", thinking: "medium", fast: false },
} satisfies Record<string, ModelPreset>;

export default function (pi: ExtensionAPI): void {
	const applyPreset = async (
		name: string,
		preset: ModelPreset,
		ctx: ExtensionContext,
	): Promise<void> => {
		try {
			const model = await selectOpenAIModel(pi, ctx, preset.modelId);

			pi.setThinkingLevel(preset.thinking);
			pi.events.emit("fast-mode/set-enabled", { enabled: preset.fast, ctx });
			ctx.ui.notify(
				`${name}: ${model.provider}/${model.id}, ${preset.thinking} thinking, fast ${preset.fast ? "on" : "off"}.`,
				"info",
			);
		} catch (error) {
			ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
		}
	};

	for (const [name, preset] of Object.entries(MODEL_PRESETS)) {
		pi.registerCommand(name, {
			description: `Switch to ${preset.modelId} (${preset.thinking} thinking, fast ${preset.fast ? "on" : "off"})`,
			handler: async (_args, ctx) => applyPreset(name, preset, ctx),
		});
	}

	pi.registerCommand("astra", {
		description: "Switch to GPT-6.3 Astra with medium thinking",
		handler: async (_args, ctx) => {
			try {
				const model = await selectOpenAIModel(pi, ctx, "gpt-6.3-astra");
				pi.setThinkingLevel("medium");
				ctx.ui.notify(
					`Model: ${model.provider}/${model.id}; thinking: ${pi.getThinkingLevel()}`,
					"info",
				);
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
			}
		},
	});
}
