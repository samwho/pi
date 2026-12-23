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
	/** Raw scanner output; never log it. */
	match: { full: string; value: string };
};

type ScanReport = {
	schema_version: string;
	findings: Finding[];
	scan: { state: string };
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
				// Keep match.value so only the secret is masked, not its surrounding syntax.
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
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.on("error", reject);
		// Handle EPIPE if the scanner closes stdin before reading all input.
		child.stdin.on("error", reject);
		child.on("close", (code) => {
			if (code !== 0) {
				reject(new Error(`betterleaks exited with code ${code}`));
				return;
			}
			try {
				const report = JSON.parse(stdout) as ScanReport;
				if (
					report.schema_version !== "1" ||
					report.scan?.state !== "complete" ||
					!Array.isArray(report.findings)
				) {
					throw new Error("Unexpected scan report");
				}
				resolve(report.findings);
			} catch {
				reject(new Error("betterleaks returned an invalid or incomplete report"));
			}
		});
		child.stdin.end(text);
	});
}

function mask(text: string, findings: Finding[]): string {
	if (findings.length === 0) return text;

	let offset = 0;
	const lines = text.split("\n").map((line) => {
		const info = { offset, bytes: Buffer.from(line) };
		offset += line.length + 1;
		return info;
	});
	function offsetAt(line: number, byteOffset: number): number {
		const info = lines[line - 1];
		if (
			!info ||
			!Number.isInteger(byteOffset) ||
			byteOffset < 0 ||
			byteOffset > info.bytes.length ||
			(info.bytes[byteOffset] & 0xc0) === 0x80
		) {
			throw new Error("Invalid finding location");
		}
		return info.offset + info.bytes.subarray(0, byteOffset).toString("utf8").length;
	}

	const ranges = findings.map(({ location, match }) => {
		// Betterleaks uses 1-based UTF-8 byte columns with an inclusive end.
		const start = offsetAt(location.start_line, location.start_column - 1);
		const end = offsetAt(location.end_line, location.end_column);
		if (end <= start || !match.full || !match.value) throw new Error("Invalid finding");

		// Narrow only an exact source match with an unambiguous secret. For a
		// decoded finding, the reported range covers the encoded source instead.
		if (text.slice(start, end) === match.full) {
			const index = match.full.indexOf(match.value);
			if (index !== -1 && index === match.full.lastIndexOf(match.value)) {
				return { start: start + index, end: start + index + match.value.length };
			}
		}
		return { start, end };
	});

	let result = text;
	for (const { start, end } of ranges) {
		// Preserve line breaks and UTF-16 offsets, even for overlapping findings.
		result =
			result.slice(0, start) +
			result.slice(start, end).replace(/[^\r\n]/g, "*") +
			result.slice(end);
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
