import { z } from "zod";
import type { AssertionResult, SanitizedAttempt } from "../core/types.js";

export const ScenarioReportSchema = z.object({
  source: z.string(),
  scenario: z.string(),
  seed: z.string().optional(),
  status: z.enum(["passed", "failed", "error"]),
  runId: z.string().optional(),
  startedAt: z.string().optional(),
  durationMs: z.number().int().nonnegative(),
  deliveries: z.number().int().nonnegative(),
  attempts: z.array(z.object({
    deliveryIndex: z.number().int().nonnegative(),
    eventId: z.string(),
    attempt: z.number().int().positive(),
    outcome: z.enum(["response", "timeout", "network_error", "aborted"]),
    status: z.number().int().optional(),
    durationMs: z.number().int().nonnegative(),
    ambiguous: z.boolean(),
    headers: z.record(z.string(), z.string()),
  }).strict()),
  assertions: z.array(z.object({ name: z.string(), status: z.enum(["passed", "failed"]), message: z.string().optional() }).strict()),
  rerunCommand: z.string().optional(),
  error: z.object({ code: z.string(), message: z.string() }).strict().optional(),
}).strict();

export const CliReportSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.enum(["passed", "failed", "error"]),
  scenarios: z.array(ScenarioReportSchema),
}).strict();

export type ScenarioReport = z.infer<typeof ScenarioReportSchema>;
export type CliReport = z.infer<typeof CliReportSchema>;

export interface ScenarioRunRecord {
  readonly source: string;
  readonly scenario: string;
  readonly seed?: string;
  readonly status: ScenarioReport["status"];
  readonly durationMs: number;
  readonly deliveries: number;
  readonly attempts: readonly SanitizedAttempt[];
  readonly assertions: readonly AssertionResult[];
  readonly runId?: string;
  readonly startedAt?: string;
  readonly rerunCommand?: string;
  readonly error?: { readonly code: string; readonly message: string };
}

export function makeCliReport(records: readonly ScenarioRunRecord[]): CliReport {
  const status = records.some((record) => record.status === "error")
    ? "error"
    : records.some((record) => record.status === "failed") ? "failed" : "passed";
  return CliReportSchema.parse({ schemaVersion: 1, status, scenarios: records });
}

/** Recursively clone and sanitize only JSON-like reporter data. */
export function redactReportValue(value: unknown, redact: (value: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactReportValue(item, redact));
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) result[redact(key)] = redactReportValue((value as Record<string, unknown>)[key], redact);
    return result;
  }
  return value;
}

export function serializeCliReport(report: CliReport): string {
  return `${JSON.stringify(CliReportSchema.parse(report), null, 2)}\n`;
}

export function formatTerminalReport(records: readonly ScenarioRunRecord[], quiet: boolean, color: boolean): string {
  const paint = (text: string, code: string): string => color ? `\u001b[${code}m${text}\u001b[0m` : text;
  const lines: string[] = [];
  for (const record of records) {
    if (quiet && record.status === "passed") continue;
    const label = record.status === "passed" ? paint("PASS", "32") : record.status === "failed" ? paint("FAIL", "31") : paint("ERROR", "31");
    lines.push(`${label} ${record.scenario}${record.seed === undefined ? "" : ` (seed: ${record.seed})`}`);
    if (record.error !== undefined) lines.push(`  ${record.error.code}: ${record.error.message}`);
    for (const assertion of record.assertions) {
      if (assertion.status === "failed") lines.push(`  ${assertion.name}${assertion.message === undefined ? "" : `: ${assertion.message}`}`);
    }
    const finalAttempts = new Map<number, SanitizedAttempt>();
    for (const attempt of record.attempts) finalAttempts.set(attempt.deliveryIndex, attempt);
    const responseCount = [...finalAttempts.values()].filter((attempt) => attempt.outcome === "response").length;
    const timeoutCount = [...finalAttempts.values()].filter((attempt) => attempt.outcome === "timeout").length;
    const networkErrorCount = [...finalAttempts.values()].filter((attempt) => attempt.outcome === "network_error").length;
    const abortedCount = [...finalAttempts.values()].filter((attempt) => attempt.outcome === "aborted").length;
    const assertionFailures = record.assertions.filter((assertion) => assertion.status === "failed").length;
    lines.push(`  ${record.deliveries} deliveries: ${responseCount} responses, ${timeoutCount} timeouts, ${networkErrorCount} network errors, ${abortedCount} aborted, ${record.assertions.length} assertions (${assertionFailures} failed)`);
    if (record.rerunCommand !== undefined) lines.push(`\nRerun: ${record.rerunCommand}`);
  }
  const failures = records.filter((record) => record.status === "failed").length;
  const errors = records.filter((record) => record.status === "error").length;
  const passed = records.filter((record) => record.status === "passed").length;
  lines.push(`Summary: ${passed} passed, ${failures} failed, ${errors} errors`);
  return `${lines.join("\n")}\n`;
}
