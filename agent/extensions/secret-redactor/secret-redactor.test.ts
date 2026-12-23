import { spawnSync } from "node:child_process";
import type {
	ExtensionAPI,
	ExtensionContext,
	ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import installRedactor from "./index.ts";

type Handler = (event: ToolResultEvent, ctx: ExtensionContext) => unknown;

async function redactResult(text: string, details?: unknown, signal?: AbortSignal) {
	let handler: Handler | undefined;
	const appendEntry = vi.fn();
	installRedactor({
		appendEntry,
		registerEntryRenderer: vi.fn(),
		on(event: string, listener: Handler) {
			if (event === "tool_result") handler = listener;
		},
	} as unknown as ExtensionAPI);
	if (!handler) throw new Error("Missing tool_result handler");
	const result = await handler(
		{
			type: "tool_result",
			toolName: "bash",
			toolCallId: "test",
			input: { command: "fixture" },
			content: [{ type: "text", text }],
			details,
			isError: false,
		},
		{ signal } as ExtensionContext,
	);
	return { result, appendEntry };
}

// Synthetic, deterministic fixtures; these are not live credentials.
const token = "ghp_" + "dfzg3cHu0juupaBfLetB4fiWb4JqZVvXmLGY";
const value = "tyVFQNP3EPxbUlY4OkuyeCJulfMavoGS";

describe.skipIf(spawnSync("betterleaks", ["version"]).error !== undefined)(
	"Betterleaks integration",
	() => {
		it("passes clean tool results through", async () => {
			const { result, appendEntry } = await redactResult("ordinary output", { exitCode: 0 });
			expect(result).toEqual({
				content: [{ type: "text", text: "ordinary output" }],
				details: { exitCode: 0 },
			});
			expect(appendEntry).not.toHaveBeenCalled();
		});

		it("masks secrets in text and details without shifting Unicode or adjacent syntax", async () => {
			const { result, appendEntry } = await redactResult(`heading\nπ😀 ${token} / ${token} end`, {
				secret: value,
			});
			const maskedLine = `π😀 ${"*".repeat(token.length)} / ${"*".repeat(token.length)} end`;
			expect(result).toEqual({
				content: [{ type: "text", text: `heading\n${maskedLine}` }],
				details: { secret: "*".repeat(value.length) },
			});
			expect(appendEntry).toHaveBeenCalledWith("secret-redaction-notice", {
				source: "bash output",
				lines: [{ line: 2, text: maskedLine }],
				omittedLines: 0,
				detailsRedacted: true,
			});
		});

		it("masks the source bytes for a decoded finding", async () => {
			const encoded = Buffer.from(token).toString("base64");
			const { result } = await redactResult(`prefix=${encoded}`);
			expect(result).toMatchObject({
				content: [{ type: "text", text: `prefix=${"*".repeat(encoded.length)}` }],
			});
		});
	},
);

it("withholds output instead of passing it through when a scan is cancelled", async () => {
	const { result, appendEntry } = await redactResult("unchecked output", {}, AbortSignal.abort());
	expect(result).toEqual({
		content: [{ type: "text", text: "[Tool output withheld because secret redaction failed.]" }],
		details: { _type: "redactionFailed" },
	});
	expect(appendEntry).not.toHaveBeenCalled();
});
