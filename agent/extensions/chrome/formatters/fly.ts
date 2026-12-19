import {
	count,
	entity,
	join,
	json,
	listSummary,
	object,
	payloads,
	reference,
	text,
	tokens,
} from "./shared.ts";
import type { ToolFormatter } from "./types.ts";

const prefix = "mcp__fly_mcp__";
const amount = (value: unknown, unit: string) =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? count(value, unit) : "";
const state = (value: unknown) => {
	const status = text(value).toLowerCase();
	return /^(?:active|created|creating|failed|idle|pending|running|sleeping|started|starting|stopped|stopping|suspended|warm|cold)$/.test(
		status,
	)
		? status
		: "";
};
function command(value: unknown): string {
	// Don't display shell source, argument values, or executable paths.
	if (!Array.isArray(value)) return typeof value === "string" ? "command string" : "";
	const executable = text(value[0]).split("/").at(-1) ?? "";
	return join(
		/^[\w.+-]{1,48}$/.test(executable) ? executable : "argv",
		value.length ? count(value.length - 1, "argument") : "",
	);
}
function fly(
	method: string,
	label: string,
	call: (args: Record<string, unknown>) => string,
	result: NonNullable<ToolFormatter["result"]>,
	unavailableSummary?: string,
): ToolFormatter {
	return {
		tools: [prefix + method],
		call: (args) => ({ label: `fly ${label}`, subject: call(args) }),
		result,
		unavailableSummary,
	};
}
const sprite = (args: Record<string, unknown>) => reference(args.sprite, "sprite");
const service = (args: Record<string, unknown>) => join(sprite(args), args.service_name);

export default [
	fly(
		"get_fly_context",
		"context",
		() => "",
		(result) => {
			const data = entity(result);
			if (!Array.isArray(data?.bindings)) return undefined;
			return { summary: count(data.bindings.length, "binding") };
		},
		"? bindings",
	),
	fly(
		"list_sprites",
		"sprites",
		(args) =>
			join(
				text(args.prefix) ? `prefix ${text(args.prefix)}` : "",
				Number.isSafeInteger(args.max_results) ? `limit ${String(args.max_results)}` : "",
				args.continuation_token ? "next page" : "",
			),
		(result) => {
			const summary = listSummary(result, ["sprites"], "sprite");
			return summary ? { summary } : undefined;
		},
		"? sprites",
	),
	fly(
		"create_sprite",
		"create sprite",
		(args) => join(args.name, args.wait_for_capacity === true ? "wait for capacity" : ""),
		(result) => {
			const data = entity(result);
			const created = object(data?.sprite);
			if (typeof created.name !== "string") return undefined;
			return { summary: join("created", state(created.status)), subject: reference(created.name) };
		},
	),
	fly(
		"exec",
		"exec",
		(args) => join(sprite(args), command(args.cmd)),
		(_result, context) => ({ summary: tokens(context.tokens) }),
	),
	fly(
		"file_write",
		"write",
		(args) => join(sprite(args), args.path, args.encoding === "base64" ? "base64" : ""),
		(result) => {
			const data = entity(result);
			const size = amount(data?.size, "byte");
			return typeof data?.path === "string" && size ? { summary: `${size} written` } : undefined;
		},
	),
	fly(
		"service_create",
		"create service",
		(args) =>
			join(
				service(args),
				Array.isArray(args.needs) && args.needs.length
					? count(args.needs.length, "dependency", "dependencies")
					: "",
				Number.isInteger(args.http_port) ? `port ${String(args.http_port)}` : "",
			),
		(result, context) => {
			// Legacy Sprites report startup as NDJSON. A provider-backed definition
			// can be saved without starting anything, and a log line isn't state.
			const started = payloads(result).some((value) =>
				(typeof value === "string" ? value.split(/\r?\n/).map(json) : [value]).some((event) => {
					const { type, timestamp } = object(event);
					return (
						type === "started" && (typeof timestamp === "string" || Number.isFinite(timestamp))
					);
				}),
			);
			const data = entity(result);
			const definition = object(data?.service ?? data);
			const registered =
				typeof (definition.name ?? definition.service_name) === "string" &&
				typeof definition.cmd === "string";
			return {
				summary: join(
					started ? "started" : registered ? "definition saved" : "",
					tokens(context.tokens),
				),
			};
		},
	),
	fly("service_get", "service", service, (result, context) => {
		const data = entity(result);
		const detail = object(data?.service ?? data);
		return { summary: join(state(detail.status ?? detail.state), tokens(context.tokens)) };
	}),
] satisfies ToolFormatter[];
