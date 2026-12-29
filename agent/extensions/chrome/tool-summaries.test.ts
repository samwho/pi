import type { ExtensionAPI, ToolRendererResolver } from "@earendil-works/pi-coding-agent";

import { onTestFinished, expect, it, vi } from "vitest";
import chrome from "./index.ts";
vi.mock("./session-footer.ts", () => ({ default: vi.fn() }));
vi.mock("./welcome-header.ts", () => ({ default: vi.fn() }));
vi.mock("./bash-usage.ts", () => ({
	installBashUsage: () => () => undefined,
	usageLabels: () => [],
}));
vi.mock("./tool-layout.ts", () => ({ installToolGrouping: () => () => {}, CHROME_TOOL: Symbol() }));

function setup(name: string) {
	const complete = vi
		.fn()
		.mockResolvedValue({ stopReason: "stop", content: [{ type: "text", text: "Find\nfiles" }] });
	const session = {
		mode: "tui",
		modelRegistry: { find: () => ({}), complete },
		sessionManager: {
			getBranch: () => [
				{ type: "message", message: { role: "user", content: "Locate tests" } },
				{ type: "message", message: { role: "toolResult", content: "private" } },
				{
					type: "message",
					message: {
						role: "assistant",
						content: [
							{ type: "thinking", thinking: "private" },
							{ type: "text", text: "Checking now" },
						],
					},
				},
			],
		},
	};
	let resolve!: ToolRendererResolver;
	chrome({
		registerMarkdownTransformer() {},
		on(event: string, handler: (...args: unknown[]) => void) {
			if (event === "session_start") handler({}, session);
			if (event === "session_shutdown") onTestFinished(() => handler({}, session));
		},
		registerToolRenderer(resolver: ToolRendererResolver) {
			resolve = resolver;
		},
	} as unknown as ExtensionAPI);
	const render = resolve(name, () => undefined)!.renderCall!;
	const context = {
		state: { result: { content: [] } },
		cwd: process.cwd(),
		toolCallId: "call",
		argsComplete: true,
		executionStarted: true,
		isPartial: true,
		expanded: false,
		invalidate: vi.fn(),
		keyHint: () => "expand",
	};
	const theme = {
		getBgAnsi: () => "",
		bg: (_: string, s: string) => s,
		bold: (s: string) => s,
		fg: (_: string, s: string) => s,
	};
	function show(code: string, width = 180) {
		return render(
			{ [name === "bash" ? "command" : "code"]: code },
			theme as unknown as Parameters<typeof render>[1],
			context as unknown as Parameters<typeof render>[2],
		)
			.render(width)
			.map((line) => line.trim())
			.join("\n")
			.trim();
	}
	return { show, complete, context };
}

it.each([
	["bash", "cd tests\nls"],
	["codemode", "x".repeat(121)],
])("summarizes %s once and preserves expansion", async (name, code) => {
	const { show, complete, context } = setup(name);
	expect(show(code)).toContain("…");
	await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
	context.isPartial = false;
	expect(show(code)).toContain("Find files");
	context.expanded = true;
	expect(show(code)).toContain(code);
	expect(complete).toHaveBeenCalledTimes(1);
	const input = complete.mock.calls[0][1].messages[0].content;
	expect(input).toContain("Locate tests");
	expect(input).toContain("Checking now");
	expect(input).not.toContain("private");
});

it.each(["bash", "codemode"])("keeps the entire %s description on resize", async (name) => {
	const { show, complete, context } = setup(name);
	const description =
		"List the 10 longest TypeScript files in the extensions directory by line count";
	complete.mockResolvedValueOnce({
		stopReason: "stop",
		content: [{ type: "text", text: description }],
	});
	const code = "cd tests\nls";
	show(code);
	await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
	context.isPartial = false;
	const [heading, ...rest] = show(code, 55).split("\n");
	expect(heading).not.toContain("List");
	expect(rest.join(" ")).toBe(description);
	expect(show(code, 180).split("\n")[0]).toContain(description);
	expect(complete).toHaveBeenCalledTimes(1);
});

it("skips short commands, replay and incomplete input", () => {
	const { show, complete, context } = setup("bash");
	expect(show("ls\n")).toContain("ls");
	context.executionStarted = false;
	show("cd tests\nls");
	context.isPartial = false;
	expect(show("cd tests\nls")).toContain("cd tests");
	expect(complete).not.toHaveBeenCalled();
});

it("restores native rendering on failure", async () => {
	const { show, complete, context } = setup("bash");
	complete.mockRejectedValueOnce(new Error("offline"));
	show("cd tests\nls");
	await vi.waitFor(() => expect(context.invalidate).toHaveBeenCalled());
	expect(show("cd tests\nls")).toContain("cd tests");
});
