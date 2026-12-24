import { z } from "zod";

export const FailureCodeSchema = z.enum(["not_found", "conflict", "storage", "provider", "invalid", "budget"]);
export type FailureCode = z.infer<typeof FailureCodeSchema>;

/**
 * One field a refused input names: where it is in the tool's input (`path`, the keys and list
 * positions from the input's root, as the schema reads them) and the plain sentence about it, so a
 * form can place the sentence on that field.
 */
export const FieldProblemSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
});
export type FieldProblem = z.infer<typeof FieldProblemSchema>;

/** Typed, safe failure every service and tool throws across the HTTP boundary. */
export const ServiceFailureSchema = z.object({
  code: FailureCodeSchema,
  message: z.string(),
  /** The fields a refused input names, one sentence each; present only where a tool explains its input that way. */
  fields: z.array(FieldProblemSchema).optional(),
});
export type ServiceFailure = z.infer<typeof ServiceFailureSchema>;

/** An Error that carries a safe, user-facing failure and still parses as a ServiceFailure. */
export class ServiceError extends Error {
  readonly code: FailureCode;
  readonly fields?: FieldProblem[];

  constructor(code: FailureCode, message: string, fields?: FieldProblem[]) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    if (fields?.length) this.fields = fields;
  }
}

/** Throws a typed failure; use for expected, user-facing errors. */
export function fail(code: FailureCode, message: string): never {
  throw new ServiceError(code, message);
}

/** Throws an "invalid" failure naming fields: the sentences joined as the message, each with its path. */
export function failFields(fields: FieldProblem[]): never {
  throw new ServiceError("invalid", fields.map((field) => field.message).join(" "), fields);
}

/** Maps an unknown exception to a known failure, or a generic storage failure. */
export function toFailure(error: unknown): ServiceFailure {
  const known = ServiceFailureSchema.safeParse(error);
  return known.success
    ? { code: known.data.code, message: known.data.message, ...(known.data.fields?.length ? { fields: known.data.fields } : {}) }
    : { code: "storage", message: "Something went wrong while saving your work." };
}
