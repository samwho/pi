import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import slashCommands from "../slash-commands.ts";
import { isOpenAIProvider, selectOpenAIModel } from "./openai.ts";

type Model = NonNullable<ExtensionContext["model"]>;
function setup(providers = ["openai", "openai-codex"], authenticated = providers) {
	const find = vi.fn((provider: string, id: string) =>
		providers.includes(provider) ? ({ provider, id, name: id } as Model) : undefined,
	);
	const setModel = vi.fn(async (model: Model) => authenticated.includes(model.provider));
	const ctx = {
		modelRegistry: { find },
		ui: { notify: vi.fn() },
	} as unknown as ExtensionCommandContext;
	const commands = new Map<string, Parameters<ExtensionAPI["registerCommand"]>[1]>();
	const pi = {
		setModel,
		registerCommand: (name: string, command: Parameters<ExtensionAPI["registerCommand"]>[1]) =>
			commands.set(name, command),
		setThinkingLevel: vi.fn(),
		getThinkingLevel: () => "medium",
		events: { emit: vi.fn() },
	} as unknown as ExtensionAPI;
	return { pi, ctx, commands, setModel };
}

describe("OpenAI provider selection", () => {
	it("recognizes only the two supported providers", () => {
		expect(["openai", "openai-codex", "openai-other", undefined].map(isOpenAIProvider)).toEqual([
			true,
			true,
			false,
			false,
		]);
	});
	it("prefers OpenAI when both providers work", async () => {
		const { pi, ctx, setModel } = setup();
		expect((await selectOpenAIModel(pi, ctx, "gpt-6.2-astra")).provider).toBe("openai");
		expect(setModel).toHaveBeenCalledTimes(1);
	});
	it("falls back when OpenAI has no authentication", async () => {
		const { pi, ctx, setModel } = setup(undefined, ["openai-codex"]);
		expect((await selectOpenAIModel(pi, ctx, "gpt-6.2-astra")).provider).toBe("openai-codex");
		expect(setModel.mock.calls.map(([model]) => model.provider)).toEqual([
			"openai",
			"openai-codex",
		]);
	});
	it("falls back when the OpenAI model is absent", async () => {
		const { pi, ctx } = setup(["openai-codex"]);
		expect((await selectOpenAIModel(pi, ctx, "gpt-6.2-astra")).provider).toBe("openai-codex");
	});
	it("reports absent models separately from missing authentication", async () => {
		const missing = setup([]);
		await expect(selectOpenAIModel(missing.pi, missing.ctx, "missing")).rejects.toThrow(
			"is unavailable",
		);
		const unauthenticated = setup(undefined, []);
		await expect(
			selectOpenAIModel(unauthenticated.pi, unauthenticated.ctx, "gpt-6.2-astra"),
		).rejects.toThrow("No authentication configured");
	});
	it.each([
		["astra", "gpt-6.2-astra"],
		["luna", "gpt-6-luna"],
		["sol", "gpt-6.2-sol"],
	])("/%s works with Codex-only authentication", async (name, id) => {
		const { pi, ctx, commands, setModel } = setup(undefined, ["openai-codex"]);
		slashCommands(pi);
		await commands.get(name)!.handler("", ctx);
		expect(setModel).toHaveBeenLastCalledWith(
			expect.objectContaining({ provider: "openai-codex", id }),
		);
		expect(pi.setThinkingLevel).toHaveBeenCalledWith(name === "luna" ? "xhigh" : "medium");
	});
	it("does not apply preset settings when neither provider is authenticated", async () => {
		const { pi, ctx, commands } = setup(undefined, []);
		slashCommands(pi);
		await commands.get("luna")!.handler("", ctx);
		expect(pi.setThinkingLevel).not.toHaveBeenCalled();
		expect(pi.events.emit).not.toHaveBeenCalled();
		expect(ctx.ui.notify).toHaveBeenCalledWith(
			expect.stringContaining("No authentication configured"),
			"error",
		);
	});
});
