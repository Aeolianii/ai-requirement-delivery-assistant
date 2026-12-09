import { z } from "zod";
import type { Card } from "../src/contracts.ts";

const line = z.string().trim().min(1).max(2400);
const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const acceptance = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auto"), command: line.max(400) }),
  z.object({ type: z.literal("manual"), steps: line }),
]);
export const cardSchema = z
  .object({
    scope: line,
    exclusions: line,
    verification: line.optional(),
    steps: z.array(line).min(1).max(12),
    criteria: z.array(line).min(1).max(24),
    acceptance: z.array(acceptance).max(24).optional(),
    setup: z.literal("npm ci --ignore-scripts").optional(),
    preview: z
      .object({
        port: z.number().int().min(1).max(65535).optional(),
        portEnv: z.literal("PORT").optional(),
      })
      .optional(),
  })
  .superRefine((card, ctx) => {
    if (card.acceptance && card.acceptance.length !== card.criteria.length)
      ctx.addIssue({
        code: "custom",
        path: ["acceptance"],
        message: "每项验收标准都应对应一个检查方式。",
      });
  });

export const inspectSchema = z.object({
  path: z.string().trim().min(1).max(4096),
});
export const createSchema = z.object({
  repo: inspectSchema.extend({
    base: commit,
  }),
  title: z.string().trim().min(1).max(800),
});
export const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message"), text: line }),
  z.object({
    kind: z.literal("edit"),
    card: cardSchema,
    version: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("confirm"),
    version: z.number().int().positive(),
  }),
  z.object({ kind: z.literal("retry") }),
  z.object({ kind: z.literal("repair"), commit, text: line }),
  z.object({ kind: z.literal("start-preview"), commit }),
  z.object({ kind: z.literal("stop-preview") }),
  z.object({ kind: z.literal("cancel") }),
  z.object({
    kind: z.literal("manual"),
    criterion: z.number().int().min(0),
    pass: z.boolean(),
    note: z.string().trim().max(2400).optional(),
  }),
]);

export class Problem extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success)
    throw new Problem(400, "请求字段无效，请检查必填项和格式。");
  return result.data;
}

export function criteriaFor(card: Card): NonNullable<Card["acceptance"]> {
  return (
    card.acceptance ??
    card.criteria.map((criterion) => ({
      type: "manual",
      steps: [card.verification, "逐项操作并核对预期：" + criterion]
        .filter(Boolean)
        .join("\n"),
    }))
  );
}
