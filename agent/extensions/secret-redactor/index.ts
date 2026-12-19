import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

const REDACTION_NOTICE_ENTRY = "secret-redaction-notice";
const WITHHELD_MESSAGE = "[Tool output withheld because secret redaction failed.]";
const MAX_NOTICE_LINES = 20;
const MAX_NOTICE_LINE_LENGTH = 500;

type RedactedLine = {
	line: number;
	text: string;
};

type RedactionNotice = {
	source: string;
	lines: RedactedLine[];
	omittedLines: number;
	detailsRedacted: boolean;
};

type Finding = {
	location: {
		start_line: number;
		end_line: number;
		start_column: number;
		end_column: number;
	};
	// The raw secret when Betterleaks runs with --redact=0; never log it.
	match: { value: string };
};

type ScanReport = {
	schema_version: string;
	scan: { state: string };
	findings: Finding[];
};

function scan(text: string, signal?: AbortSignal): Promise<Finding[]> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"betterleaks",
			[
				"stdin",
				"--silent",
				"--log-level",
				"error",
				// We need the raw match.value field to mask only that value rather than a
				// rule's broader match (for example, `API_KEY=<value>`). It remains
				// inside this process, is never logged, and is replaced before Pi sees
				// the tool result.
				"--redact=0",
				"--output=-",
				"--exit-code",
				"0",
			],
			{
				env: { PATH: process.env.PATH },
				stdio: ["pipe", "pipe", "ignore"],
				signal,
			},
		);

		let stdout = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.on("error", reject);
		// A scanner that exits early closes stdin before this process can finish
		// writing. Handle that expected EPIPE instead of crashing Pi.
		child.stdin.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code !== "EPIPE") reject(error);
		});
		child.on("close", (code) => {
			if (code !== 0) {
				reject(new Error(`Betterleaks exited with code ${code}`));
				return;
			}
			try {
				const report = JSON.parse(stdout) as ScanReport;
				if (
					report?.schema_version !== "1" ||
					report.scan?.state !== "complete" ||
					!Array.isArray(report.findings)
				) {
					throw new Error("Unsupported or incomplete Betterleaks report");
				}
				resolve(report.findings);
			} catch {
				reject(new Error("Betterleaks returned an invalid or incomplete JSON report"));
			}
		});
		child.stdin.end(text);
	});
}

function mask(text: string, findings: Finding[]): string {
	if (findings.length === 0) return text;

	const lines = text.split("\n");
	let offset = 0;
	const lineOffsets = lines.map((line) => {
		const start = offset;
		offset += line.length + 1;
		return start;
	});

	function offsetAt(line: number, bytes: number): number {
		if (
			!Number.isSafeInteger(line) ||
			line < 1 ||
			line > lines.length ||
			!Number.isSafeInteger(bytes) ||
			bytes < 0
		) {
			throw new Error("Invalid Betterleaks finding location");
		}
		// Betterleaks uses UTF-8 byte columns; JS string indices are UTF-16 offsets.
		const utf8 = Buffer.from(lines[line - 1]);
		if (bytes > utf8.length || (bytes < utf8.length && (utf8[bytes] & 0xc0) === 0x80)) {
			throw new Error("Invalid Betterleaks finding column");
		}
		return lineOffsets[line - 1] + utf8.subarray(0, bytes).toString("utf8").length;
	}

	const ranges = findings.map(({ location, match }) => {
		const { start_line, end_line, start_column, end_column } = location;
		if (
			!Number.isSafeInteger(start_column) ||
			!Number.isSafeInteger(end_column) ||
			start_column < 1 ||
			end_column < 1 ||
			typeof match.value !== "string" ||
			!match.value
		) {
			throw new Error("Invalid Betterleaks finding");
		}
		const start = offsetAt(start_line, start_column - 1);
		const end = offsetAt(end_line, end_column); // End column is inclusive.
		if (end <= start) throw new Error("Invalid Betterleaks finding range");

		// For decoded or ambiguous matches, mask the entire reported source span.
		const source = text.slice(start, end);
		const index = source.indexOf(match.value);
		if (index === -1 || index !== source.lastIndexOf(match.value)) return { start, end };
		const secretStart = start + index;
		return { start: secretStart, end: secretStart + match.value.length };
	});

	let result = text;
	for (const { start, end } of ranges) {
		// Keep line breaks and UTF-16 offsets intact, including in overlapping ranges.
		const replacement = text.slice(start, end).replace(/[^\r\n]/g, "*");
		result = result.slice(0, start) + replacement + result.slice(end);
	}
	return result;
}

async function redact(text: string, signal?: AbortSignal): Promise<string> {
	return mask(text, await scan(text, signal));
}

async function redactContent<T extends { type: string; text?: string }>(
	content: T[],
	signal?: AbortSignal,
): Promise<T[]> {
	try {
		return await Promise.all(
			content.map(async (block) => {
				if (block.type !== "text" || typeof block.text !== "string") return block;
				return { ...block, text: await redact(block.text, signal) };
			}),
		);
	} catch {
		// Never reveal output when the redactor itself is unavailable. Do not put
		// the scan error in the result: it can include the text being scanned.
		return [{ type: "text", text: WITHHELD_MESSAGE } as T];
	}
}

async function redactDetails(value: unknown, signal?: AbortSignal): Promise<unknown> {
	if (typeof value === "string") return redact(value, signal);
	if (value === null || typeof value !== "object") return value;

	// Scan a structured result as one JSON document. The previous recursive
	// Promise.all implementation spawned one Betterleaks process per string, so
	// a web-search response with many raw source fields could launch
	// hundreds of concurrent scanners and OOM a 4 GiB VM.
	try {
		const json = JSON.stringify(value);
		if (json === undefined) return value;
		return JSON.parse(await redact(json, signal));
	} catch {
		// Details are diagnostic metadata. Withhold them rather than risk exposing
		// an unscanned value if serialization or redaction cannot complete.
		return { _type: "redactionFailed" };
	}
}

function collectRedactedLines(
	original: Array<{ type: string; text?: string }>,
	redacted: Array<{ type: string; text?: string }>,
): { lines: RedactedLine[]; omittedLines: number } {
	const lines: RedactedLine[] = [];
	let omittedLines = 0;

	for (let blockIndex = 0; blockIndex < original.length; blockIndex++) {
		const before = original[blockIndex];
		const after = redacted[blockIndex];
		if (before?.type !== "text" || after?.type !== "text") continue;
		if (typeof before.text !== "string" || typeof after.text !== "string") continue;
		if (after.text === WITHHELD_MESSAGE) continue;

		const beforeLines = before.text.split("\n");
		const afterLines = after.text.split("\n");
		for (let lineIndex = 0; lineIndex < afterLines.length; lineIndex++) {
			if (beforeLines[lineIndex] === afterLines[lineIndex]) continue;
			if (lines.length >= MAX_NOTICE_LINES) {
				omittedLines++;
				continue;
			}
			const text = stripVTControlCharacters(afterLines[lineIndex] ?? "");
			lines.push({
				line: lineIndex + 1,
				text:
					text.length > MAX_NOTICE_LINE_LENGTH ? `${text.slice(0, MAX_NOTICE_LINE_LENGTH)}…` : text,
			});
		}
	}

	return { lines, omittedLines };
}

function toolSource(toolName: string, input: unknown): string {
	if (input && typeof input === "object" && "path" in input) {
		const path = (input as { path?: unknown }).path;
		if (typeof path === "string" && path.length > 0) return path;
	}
	return `${toolName} output`;
}

function serialize(value: unknown): string | undefined {
	try {
		return JSON.stringify(value);
	} catch {
		return undefined;
	}
}

export default function (pi: ExtensionAPI): void {
	pi.registerEntryRenderer(REDACTION_NOTICE_ENTRY, (entry, _options, theme) => {
		const notice = entry.data as RedactionNotice;
		const rendered = [theme.fg("error", theme.bold("⚠ Secret redacted"))];
		rendered.push(theme.fg("error", theme.bold(notice.source)));
		for (const line of notice.lines) {
			rendered.push(theme.fg("error", `  ${line.line.toString().padStart(4)} │ ${line.text}`));
		}
		if (notice.omittedLines > 0) {
			rendered.push(theme.fg("error", `  … ${notice.omittedLines} more redacted line(s)`));
		}
		if (notice.detailsRedacted) {
			rendered.push(theme.fg("error", "  Structured tool details were also redacted."));
		}
		return new Text(rendered.join("\n"), 0, 0);
	});

	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setStatus("secret-redactor", "secret redaction: active");
	});

	// Do not replace built-in tools here. The local visuals extension wraps
	// them to attach custom renderers and metadata; registering fresh SDK tools
	// under the same names discards those wrappers. tool_result is middleware,
	// so it redacts the final result from whichever implementation is active.
	pi.on("tool_result", async (event, ctx) => {
		// Search results are provider-produced public web content; skip the
		// expensive scanner entirely so source-heavy responses stay lightweight.
		if (event.toolName === "web_search") return undefined;

		try {
			const originalDetails = serialize(event.details);
			const [content, details] = await Promise.all([
				redactContent(event.content, ctx.signal),
				redactDetails(event.details, ctx.signal),
			]);
			const { lines, omittedLines } = collectRedactedLines(event.content, content);
			const redactedDetails = serialize(details);
			const detailsRedacted =
				originalDetails !== undefined &&
				redactedDetails !== undefined &&
				originalDetails !== redactedDetails &&
				redactedDetails !== serialize({ _type: "redactionFailed" });

			if (lines.length > 0 || detailsRedacted) {
				const source = await redact(toolSource(event.toolName, event.input), ctx.signal);
				pi.appendEntry(REDACTION_NOTICE_ENTRY, {
					source,
					lines,
					omittedLines,
					detailsRedacted,
				} satisfies RedactionNotice);
			}

			return { content, details };
		} catch {
			return {
				content: [{ type: "text", text: WITHHELD_MESSAGE }],
				details: { _type: "redactionFailed" },
			};
		}
	});
}
