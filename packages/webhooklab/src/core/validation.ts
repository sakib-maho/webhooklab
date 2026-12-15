import { z } from "zod";

export const EventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  created: z.number().int().nonnegative().optional(),
  data: z.unknown(),
}).strict();

const RetrySchema = z.object({
  maxAttempts: z.number().int().min(1).max(10),
  delaysMs: z.array(z.number().int().min(0).max(60_000)).max(9),
  on: z.array(z.enum(["timeout", "network_error", "status_5xx"])).min(1),
}).strict();

const SignatureMutationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("wrong_secret") }).strict(),
  z.object({ kind: z.literal("changed_body") }).strict(),
  z.object({ kind: z.literal("missing_header") }).strict(),
  z.object({ kind: z.literal("malformed_header") }).strict(),
  z.object({ kind: z.literal("stale_timestamp"), ageMs: z.number().int().positive().max(86_400_000) }).strict(),
]);

const DeliverySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("single"), provider: z.string().min(1), event: EventSchema, path: z.string().optional(), timeoutMs: z.number().int().min(1).max(120_000).optional(), retry: RetrySchema.optional(), signature: SignatureMutationSchema.optional() }).strict(),
  z.object({ kind: z.literal("duplicate"), provider: z.string().min(1), event: EventSchema, count: z.number().int().min(1).max(10_000), concurrency: z.number().int().min(1).max(10_000).optional(), path: z.string().optional(), timeoutMs: z.number().int().min(1).max(120_000).optional(), retry: RetrySchema.optional(), signature: SignatureMutationSchema.optional() }).strict(),
  z.object({ kind: z.literal("sequence"), provider: z.string().min(1), events: z.array(EventSchema).min(1).max(10_000), order: z.array(z.number().int().nonnegative()), path: z.string().optional(), timeoutMs: z.number().int().min(1).max(120_000).optional(), retry: RetrySchema.optional(), signature: SignatureMutationSchema.optional() }).strict(),
]);

const AssertionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("state"),
    name: z.string().min(1),
    adapter: z.string().min(1),
    run: z.custom<(...args: never[]) => unknown>((value) => typeof value === "function"),
    timeoutMs: z.number().int().min(1).max(120_000).optional(),
    intervalMs: z.number().int().min(1).max(10_000).optional(),
    eventually: z.object({ timeoutMs: z.number().int().min(1).max(120_000), intervalMs: z.number().int().min(1).max(10_000) }).strict().optional(),
  }).strict(),
  z.object({
    kind: z.literal("response"),
    name: z.string().min(1),
    expectedStatus: z.number().int().min(100).max(599),
  }).strict(),
]);

export const ScenarioSchema = z.object({
  name: z.string().min(1),
  seed: z.union([z.string(), z.number()]).optional(),
  deliveries: z.array(DeliverySchema).min(1).max(10_000),
  assertions: z.array(AssertionSchema).max(1_000).optional(),
}).strict();

export const ConfigSchema = z.object({
  target: z.object({
    baseUrl: z.string().url(),
    allowRemote: z.boolean().optional(),
    followRedirects: z.boolean().optional(),
    defaultTimeoutMs: z.number().int().min(1).max(120_000).optional(),
  }).strict(),
  providers: z.record(z.string(), z.unknown()),
  state: z.record(z.string(), z.unknown()).optional(),
  maxDeliveries: z.number().int().min(1).max(100_000).optional(),
  maxConcurrency: z.number().int().min(1).max(1_000).optional(),
  secretRegistry: z.unknown().optional(),
}).strict();

/** Parse untrusted plain config data with strict unknown-key rejection. */
export function parseConfig(input: unknown): z.infer<typeof ConfigSchema> {
  const result = ConfigSchema.safeParse(input);
  if (!result.success) throw new Error("Configuration is invalid");
  return result.data;
}
