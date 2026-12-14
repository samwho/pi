import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import fastMode, { fastPrices } from "../fast-mode.ts";

let directory: string | undefined;
afterEach(() => {
	vi.unstubAllEnvs();
	if (directory) rmSync(directory, { recursive: true, force: true });
});

function setup(provider: string, modelId: string, models?: unknown[], enabled = true) {
	directory = mkdtempSync(join(tmpdir(), "pi-fast-mode-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", directory);
	vi.stubEnv("CODEX_HOME", directory);
	writeFileSync(
		join(directory, "settings.json"),
		JSON.stringify({ "pi-gpt-fast-mode": { enabled } }),
	);
	const cache = join(directory, "models_cache.json");
	if (models) writeFileSync(cache, JSON.stringify({ models }));

	type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
	const hooks = new Map<string, Handler>();
	fastMode({
		on: (name: string, handler: Handler) => hooks.set(name, handler),
		registerCommand: vi.fn(),
		events: { on: vi.fn() },
	} as unknown as ExtensionAPI);
	const setStatus = vi.fn();
	const ctx = {
		model: { provider, id: modelId },
		ui: { setStatus },
	} as unknown as ExtensionContext;
	return {
		cache,
		setStatus,
		request: (id = modelId) =>
			hooks.get("before_provider_request")!({ payload: { model: id } }, ctx),
		selectModel: () => hooks.get("model_select")!({}, ctx),
	};
}

describe("Fast mode", () => {
	it.each([
		["openai", "gpt-6.3-astra"],
		["openai-codex", "gpt-6.3-astra"],
		["openai", "gpt-6.2-astra"],
		["openai-codex", "gpt-6.2-sol"],
	])(
		"uses published Fast support on %s/%s when Codex metadata is unavailable",
		(provider, model) => {
			const { request } = setup(provider, model);
			expect(request()).toEqual({ model, service_tier: "priority" });
			expect(request("different-model")).toBeUndefined();
		},
	);

	it("uses Codex's advertised tier for models not in the published price list", () => {
		const model = "new-model";
		const { request, selectModel, setStatus } = setup("openai-codex", model, [
			{ slug: model, service_tiers: [{ id: "fast" }] },
		]);
		selectModel();
		expect(setStatus).toHaveBeenCalledWith("pi-gpt-fast-mode", "fast");
		expect(request()).toEqual({ model, service_tier: "fast" });
		expect(fastPrices(model)).toBeUndefined();
	});

	it("honors a change to Codex's cache, including explicit lack of Fast support", () => {
		const model = "gpt-6.3-astra";
		const { cache, request, selectModel, setStatus } = setup("openai-codex", model, [
			{ slug: model, service_tiers: [{ id: "priority" }] },
		]);
		expect(request()).toEqual({ model, service_tier: "priority" });
		writeFileSync(
			cache,
			JSON.stringify({ models: [{ slug: model, service_tiers: [{ id: "ultrafast" }] }] }),
		);
		selectModel();
		expect(setStatus).toHaveBeenLastCalledWith("pi-gpt-fast-mode", undefined);
		expect(request()).toBeUndefined();
	});

	it("does not use Codex metadata for the API provider", () => {
		const model = "gpt-6.3-astra";
		const { request } = setup("openai", model, [{ slug: model, service_tiers: [] }]);
		expect(request()).toEqual({ model, service_tier: "priority" });
	});

	it("does not add a tier for other providers", () => {
		expect(setup("openrouter", "gpt-6.3-astra").request()).toBeUndefined();
	});

	it("does not add a tier for unknown models", () => {
		expect(setup("openai-codex", "unknown-model").request()).toBeUndefined();
	});

	it("does not add a tier when disabled", () => {
		expect(setup("openai-codex", "gpt-6.3-astra", undefined, false).request()).toBeUndefined();
	});

	it("uses the published Fast prices for Astra 6.3", () => {
		expect(fastPrices("gpt-6.3-astra")).toEqual({ input: 16, output: 80 });
	});
});
