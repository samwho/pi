import { beforeEach, describe, expect, it } from "vitest";
import { clearCloudNames } from "./formatters/cloud.ts";
import { toolFormatter } from "./formatters/index.ts";
import { resultStats } from "./render.ts";

const org = "12345678-0000-0000-0000-000000000001";
const app = "abcdef12-0000-0000-0000-000000000001";
const cloud = (method: string) => `mcp__laravel_cloud__${method}`;
const personal = (method: string) => `mcp__laravel_cloud_personal__${method}`;
const heading = (name: string, args: Record<string, unknown>) =>
	toolFormatter(name)?.call?.(args, { name });
const resource = (id: string, name: string) => ({ id, attributes: { name } });

describe("Cloud resource names", () => {
	beforeEach(clearCloudNames);

	it("shows organization names from MCP text results, not IDs", () => {
		const data = [resource(org, "Example Work"), resource("another-org", "Sandbox")];
		expect(
			resultStats(cloud("list-organizations"), {
				content: [{ type: "text", text: JSON.stringify({ data }) }],
			}),
		).toMatchObject({ subject: "Example Work, Sandbox", summary: "2 organizations" });
	});

	it("reuses learned names for follow-up calls without mixing connections or resource kinds", () => {
		const method = "list_applications";
		const args = { organization_id: org, page: 2 };
		expect(heading(cloud(method), args)?.subject).toBe("org #12345678 · page 2");
		resultStats(cloud("list_organizations"), {
			structuredContent: { data: [resource(org, "Example Work")] },
		});
		expect(heading(cloud(method), args)?.subject).toBe("Example Work · page 2");
		expect(heading(personal(method), args)?.subject).toBe("org #12345678 · page 2");
		expect(heading(cloud("list_environments"), { application_id: org })?.subject).toBe(
			"app #12345678",
		);

		expect(resultStats(cloud(method), { structuredContent: { data: [] } }, args)).toMatchObject({
			subject: "Example Work · page 2",
			summary: "0 applications",
		});
		clearCloudNames();
		expect(heading(cloud(method), args)?.subject).toBe("org #12345678 · page 2");
	});

	it("limits previews, preserves pagination and remembers names outside the preview", () => {
		const data = [
			resource("a", "First"),
			resource("b", "Second"),
			resource("c", "Third"),
			resource(app, "Fourth"),
		];
		expect(
			resultStats(
				cloud("list_applications"),
				{
					structuredContent: { data, meta: { current_page: 1, last_page: 2 } },
				},
				{ page: 1 },
			),
		).toMatchObject({
			subject: "page 1 · First, Second, Third, …",
			summary: "4 applications · more available",
		});
		expect(heading(cloud("list_environments"), { application_id: app })?.subject).toBe("Fourth");
	});

	it("uses a returned environment name even when there is no status and keeps config values hidden", () => {
		const args = { environment_id: app };
		expect(
			resultStats(
				cloud("get_environment"),
				{
					structuredContent: { data: resource(app, "Production") },
				},
				args,
			)?.subject,
		).toBe("Production");
		const changes = { ...args, build_command: "private command" };
		expect(
			resultStats(
				cloud("update_environment"),
				{
					structuredContent: { data: { id: app } },
				},
				changes,
			),
		).toMatchObject({
			subject: "Production · build command",
			summary: "configured · deploy required",
		});
	});
});
