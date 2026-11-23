import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import fastMode, { fastCostMultiplier } from "../fast-mode.ts";

let directory: string | undefined;
afterEach(() => {
	vi.unstubAllEnvs();
	if (directory) rmSync(directory, { recursive: true, force: true });
});

describe("Fast mode", () => {
	it.each([
		["openai", "gpt-6.2-astra"],
		["openai", "gpt-6.2-sol"],
		["openai-codex", "gpt-6.2-astra"],
		["openai-codex", "gpt-6.2-sol"],
	])("requests the priority tier on %s/%s", (provider, modelId) => {
		directory = mkdtempSync(join(tmpdir(), "pi-fast-mode-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", directory);
		writeFileSync(join(directory, "settings.json"), '{"pi-gpt-fast-mode":{"enabled":true}}');

		type RequestHandler = (
			event: { payload: Record<string, unknown> },
			ctx: ExtensionContext,
		) => unknown;
		const hooks = new Map<string, RequestHandler>();
		fastMode({
			on: (name: string, handler: RequestHandler) => hooks.set(name, handler),
			registerCommand: vi.fn(),
			events: { on: vi.fn() },
		} as unknown as ExtensionAPI);

		const beforeRequest = hooks.get("before_provider_request")!;
		const ctx = { model: { provider, id: modelId } } as ExtensionContext;
		const payload = { model: modelId };
		expect(beforeRequest({ payload }, ctx)).toEqual({ ...payload, service_tier: "priority" });
		expect(beforeRequest({ payload: { model: "different-model" } }, ctx)).toBeUndefined();
		expect(fastCostMultiplier(modelId)).toBe(2);
	});
});
