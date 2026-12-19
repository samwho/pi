import { describe, expect, it } from "vitest";
import { toolFormatter } from "./formatters/index.ts";
import { resultStats, type Result } from "./render.ts";

const fly = (method: string) => `mcp__fly_mcp__${method}`;
const output = (text: string): Result => ({ content: [{ type: "text", text }] });
const heading = (name: string, args: Record<string, unknown>) =>
	toolFormatter(name)?.call?.(args, { name });

describe("Fly MCP renderers", () => {
	it("counts bindings without showing grant details", () => {
		expect(heading(fly("get_fly_context"), {})).toEqual({ label: "fly context", subject: "" });
		expect(
			resultStats(
				fly("get_fly_context"),
				output('{"bindings":[{"restrictions":{"secret":"hidden"}}]}'),
			)?.summary,
		).toBe("1 binding");
	});

	it("shows the returned Sprite count and pagination without the cursor or URLs", () => {
		const name = fly("list_sprites");
		expect(
			heading(name, { prefix: "demo-", max_results: 2, continuation_token: "hidden" })?.subject,
		).toBe("prefix demo- · limit 2 · next page");
		expect(
			resultStats(name, output('{"sprites":[{"url":"hidden"}],"has_more":true}'))?.summary,
		).toBe("1 sprite · more available");
		expect(resultStats(name, output('{"sprites":[],"has_more":false}'))?.summary).toBe("0 sprites");
		expect(resultStats(name, output("unexpected"))).toBeUndefined();
	});

	it("shows a created Sprite without exposing connection details", () => {
		const name = fly("create_sprite");
		expect(heading(name, { name: "demo-1", wait_for_capacity: true })?.subject).toBe(
			"demo-1 · wait for capacity",
		);
		expect(
			resultStats(name, {
				structuredContent: { sprite: { name: "demo-1", status: "running", url: "hidden" } },
			}),
		).toMatchObject({ subject: "demo-1", summary: "created · running" });
	});

	it("keeps executable paths, raw commands, argv values, and env out of exec headings", () => {
		const name = fly("exec");
		expect(
			heading(name, {
				sprite: "demo-1",
				cmd: ["/private/bin/bash", "-c", "secret"],
				env: "TOKEN=hidden",
			})?.subject,
		).toBe("demo-1 · bash · 2 arguments");
		expect(heading(name, { sprite: "demo-1", cmd: "echo secret" })?.subject).toBe(
			"demo-1 · command string",
		);
		expect(resultStats(name, output("private output"))?.summary).toMatch(/^~\d+ tokens$/);
	});

	it("uses the reported file size rather than write contents or arguments", () => {
		const name = fly("file_write");
		expect(
			heading(name, {
				sprite: "demo-1",
				path: "config.json",
				encoding: "base64",
				content: "hidden",
			})?.subject,
		).toBe("demo-1 · config.json · base64");
		expect(
			resultStats(name, output('{"path":"config.json","size":0,"mode":"0644"}'))?.summary,
		).toBe("0 bytes written");
		expect(resultStats(name, output('{"path":"config.json","size":3}'))?.summary).toBe(
			"3 bytes written",
		);
		expect(resultStats(name, output("unexpected"), { content: "incomplete" })).toBeUndefined();
	});

	it("distinguishes a reported startup from saving a definition or streaming logs", () => {
		const name = fly("service_create");
		expect(
			heading(name, {
				sprite: "demo-1",
				service_name: "api",
				cmd: "secret",
				args: ["secret"],
				needs: ["db"],
				http_port: 8080,
			})?.subject,
		).toBe("demo-1 · api · 1 dependency · port 8080");
		const log = '{"type":"stdout","data":"started"}';
		expect(resultStats(name, output(log))?.summary).toMatch(/^~\d+ tokens$/);
		expect(
			resultStats(name, output(`{"type":"started","timestamp":1797717600}\n${log}`))?.summary,
		).toMatch(/^started · ~\d+ tokens$/);
		expect(resultStats(name, output('{"service":{"name":"api","cmd":"hidden"}}'))?.summary).toMatch(
			/^definition saved · ~\d+ tokens$/,
		);
		const get = fly("service_get");
		expect(heading(get, { sprite: "demo-1", service_name: "api" })?.subject).toBe("demo-1 · api");
		expect(
			resultStats(get, output('{"service":{"status":"stopped","cmd":"hidden"}}'))?.summary,
		).toMatch(/^stopped · ~\d+ tokens$/);
	});
});

describe("Cloud domain list renderer", () => {
	it.each(["laravel_cloud", "laravel_cloud_personal"])(
		"renders named domain pages on %s",
		(server) => {
			const name = `mcp__${server}__list-domains`;
			const args = {
				environment_id: "abcdef1234567890abcdef1234567890",
				ssl_status: "pending",
				page: 2,
			};
			expect(heading(name, args)).toEqual({
				label: server.endsWith("personal") ? "cloud personal domains" : "cloud domains",
				subject: "env #abcdef12 · SSL pending · page 2",
			});
			expect(
				resultStats(
					name,
					output(
						'{"data":[{"attributes":{"name":"example.com"}}],"meta":{"current_page":2,"last_page":3}}',
					),
					args,
				),
			).toMatchObject({
				summary: "1 domain · more available",
				subject: "env #abcdef12 · SSL pending · page 2 · example.com",
			});
		},
	);
});
