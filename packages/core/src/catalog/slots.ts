/**
 * Slot sidecars: the map from semantic inputs (prompt, images, size, length, seed) to node inputs
 * of an API-format ComfyUI workflow, plus pure helpers to validate and apply them.
 * @packageDocumentation
 */
import { z } from "zod";
import { AspectRatioSchema, CapabilitySchema } from "./capabilities";
import { RecipeTagsSchema } from "./tags";

export const SlotBindingSchema = z
  .object({
    node: z.string().min(1).max(64),
    input: z.string().min(1).max(128),
    /** `image` and `audio` slots take a file the executor uploads; the others take a value. */
    kind: z.enum(["text", "number", "image", "audio"]).optional(),
  })
  .strict();
export type SlotBinding = z.infer<typeof SlotBindingSchema>;

export const SlotSchema = z.union([SlotBindingSchema, z.array(SlotBindingSchema).min(1).max(8)]);
export type Slot = z.infer<typeof SlotSchema>;

export const SlotLimitsSchema = z
  .object({
    sizes: z.array(z.tuple([z.number().int().positive(), z.number().int().positive()])).optional(),
    multipleOf: z.number().int().positive().optional(),
    aspectRatios: z.array(z.string()).optional(),
    length: z
      .object({
        default: z.number().int().positive(),
        rule: z.string().optional(),
        max: z.number().int().positive().optional(),
        /**
         * The frames must cover the requested seconds (rounded up to the rule, never down), and a
         * length past `max` is refused instead of cut: set where a supplied recording sets the
         * length and must not run past the video (`ltx-2.5-a2v`, `wan-2.2-s2v`).
         */
        cover: z.boolean().optional(),
      })
      .optional(),
    fps: z.number().positive().optional(),
    megapixelsPerReference: z.number().positive().optional(),
  })
  .passthrough();
export type SlotLimits = z.infer<typeof SlotLimitsSchema>;

export const SlotSidecarSchema = z.object({
  workflow: z.string().regex(/^[\w.-]+\.api\.json$/),
  capability: CapabilitySchema,
  openWeights: z.boolean().default(true),
  /** ISO date of the last real run that passed; null or absent until one has. */
  verified: z.iso.date().nullable().optional(),
  /**
   * The aspect ratios a logged real run passed at, for a workflow that brings its own verification
   * record; the curated catalog table (`WORKFLOW_META`) overrides it for the starter set.
   */
  verifiedAspectRatios: z.array(AspectRatioSchema).max(9).optional(),
  maxReferences: z.number().int().positive().optional(),
  outputNode: z.string().min(1),
  /**
   * For a transcription (`speech_to_text`): the node that saves the plain text, punctuation
   * included. `outputNode` is then the node that saves the word list with times.
   */
  textNode: z.string().min(1).max(64).optional(),
  /**
   * Partner (API) node classes the graph uses. Such a workflow runs on Comfy Cloud only (on any
   * other server it would bill the Comfy account signed in there, outside this app's budget), and
   * the Comfy key goes with the submission to authenticate them. Absent on open-weights graphs, so
   * their recipe snapshots stay as they were.
   */
  partnerNodes: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
  slots: z.record(z.string().regex(/^[A-Za-z][\w]*$/), SlotSchema),
  limits: SlotLimitsSchema.default({}),
  notes: z.string().optional(),
  /** Purposes such as `character_start`; the curated catalog table can override them. */
  tags: RecipeTagsSchema.optional(),
});
export type SlotSidecar = z.infer<typeof SlotSidecarSchema>;

/** The partner node classes a recipe's graph declares; empty for Router, mock, and open-weights recipes. */
export function recipePartnerNodes(recipe: { kind: string; sidecar?: { partnerNodes?: readonly string[] } }): string[] {
  return recipe.kind === "workflow" ? [...(recipe.sidecar?.partnerNodes ?? [])] : [];
}

/** API-format graph: node id to `{ class_type, inputs }`. */
export const WorkflowGraphSchema = z.record(
  z.string(),
  z.object({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()) }).passthrough(),
);
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

export type SlotValue = string | number | boolean | object;

/** The minimal surface `applySlots` writes to; the SDK `Workflow` satisfies it. */
export interface SlotTarget {
  setInput(nodeId: string, field: string, value: unknown): void;
}

/** Every binding of a slot, whether the sidecar wrote one or a list. */
export function slotBindings(slot: Slot): SlotBinding[] {
  return Array.isArray(slot) ? slot : [slot];
}

/** Names of the image slots in declaration order, for example `["image1", "image2"]`. */
export function imageSlotNames(sidecar: SlotSidecar): string[] {
  return Object.entries(sidecar.slots)
    .filter(([, slot]) => slotBindings(slot).some((binding) => binding.kind === "image"))
    .map(([name]) => name);
}

/** Slots that take an uploaded audio file (a voice sample for text to speech). */
export function audioSlotNames(sidecar: SlotSidecar): string[] {
  return Object.entries(sidecar.slots)
    .filter(([, slot]) => slotBindings(slot).some((binding) => binding.kind === "audio"))
    .map(([name]) => name);
}

/**
 * Checks that every slot names a node and input that exist in the graph and that the output node exists.
 * Returns human-readable problems; an empty list means the sidecar matches.
 */
export function sidecarProblems(sidecar: SlotSidecar, graph: WorkflowGraph): string[] {
  const problems: string[] = [];
  if (!graph[sidecar.outputNode]) problems.push(`Output node ${sidecar.outputNode} is missing.`);
  if (sidecar.textNode !== undefined && !graph[sidecar.textNode]) problems.push(`Text node ${sidecar.textNode} is missing.`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const partner of sidecar.partnerNodes ?? []) {
    if (!classes.has(partner)) problems.push(`Partner node ${partner} is not in the graph.`);
  }
  for (const [name, slot] of Object.entries(sidecar.slots)) {
    for (const binding of slotBindings(slot)) {
      const node = graph[binding.node];
      if (!node) {
        problems.push(`Slot ${name}: node ${binding.node} is missing.`);
      } else if (!(binding.input in node.inputs)) {
        problems.push(`Slot ${name}: node ${binding.node} has no input ${binding.input}.`);
      } else if (binding.kind === "image" && node.class_type !== "LoadImage") {
        problems.push(`Slot ${name}: image slots must bind a LoadImage node, not ${node.class_type}.`);
      } else if (binding.kind === "audio" && node.class_type !== "LoadAudio") {
        problems.push(`Slot ${name}: audio slots must bind a LoadAudio node, not ${node.class_type}.`);
      }
    }
  }
  return problems;
}

/** Reads the value a slot currently holds in the graph (its first binding), for defaults such as width. */
export function slotDefault(sidecar: SlotSidecar, graph: WorkflowGraph, name: string): unknown {
  const slot = sidecar.slots[name];
  if (!slot) return undefined;
  const [first] = slotBindings(slot);
  return graph[first.node]?.inputs[first.input];
}

/**
 * Writes slot values into a workflow. Unknown slot names are rejected so a typo never silently drops an input.
 * Image values are expected to be already resolved to asset handles by the caller.
 */
export function applySlots(target: SlotTarget, sidecar: SlotSidecar, values: Record<string, SlotValue | undefined>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const slot = sidecar.slots[name];
    if (!slot) throw new Error(`The workflow has no slot named ${name}.`);
    for (const binding of slotBindings(slot)) {
      if (binding.kind !== "image" && binding.kind !== "audio" && typeof value === "object") throw new Error(`Slot ${name} takes a plain value.`);
      target.setInput(binding.node, binding.input, value);
    }
  }
}

/**
 * Snaps a frame count to a model's rule such as LTX's 8n+1, Wan's 4n+1 or MiniMax H3's 17n+5,
 * never above `max` (the longest single chunk a model makes) when one is given.
 */
export function snapLength(frames: number, rule?: string, max?: number): number {
  const match = rule?.match(/^(\d+)n\+(\d+)$/);
  const wanted = max !== undefined ? Math.min(frames, max) : frames;
  if (!match) return Math.max(1, Math.round(wanted));
  const k = Number(match[1]);
  const c = Number(match[2]);
  const snapped = Math.max(c, Math.round((wanted - c) / k) * k + c);
  return max !== undefined && snapped > max ? snapped - k : snapped;
}

/**
 * The fewest frames under a model's rule that last at least `seconds` at `fps`: LTX 2.5 audio to
 * video at 24 fps and 8n+1 makes 65 frames for 2.6 s and 121 for 5 s. No limit is applied here; the
 * caller refuses a count past the model's (a recording is never cut).
 */
export function coveringLength(seconds: number, fps: number, rule?: string): number {
  // Slack for a length given in whole milliseconds, so 65 / 24 s (2.708) is still 65 frames and not
  // 73, and 121 / 24 s (5.042) is 121 and not 129.
  const wanted = Math.max(1, Math.ceil(seconds * fps - (0.0005 * fps + 1e-6)));
  const match = rule?.match(/^(\d+)n\+(\d+)$/);
  if (!match) return wanted;
  const k = Number(match[1]);
  const c = Number(match[2]);
  return Math.max(c, Math.ceil((wanted - c) / k) * k + c);
}
