/**
 * What a workflow graph needs from a ComfyUI backend (node classes and model files) and how that
 * compares with the backend's `object_info`. Pure: the probe that fetches `object_info` lives in
 * `src/server/catalog/backend-probe.ts`.
 * @packageDocumentation
 */
import { z } from "zod";
import type { WorkflowGraph } from "./slots";

/**
 * The slice of a ComfyUI `object_info` entry the comparison reads. Each node class lists its inputs;
 * a loader's file input (`unet_name`, `ckpt_name`, `lora_name`, ...) is a combo whose options are the
 * model files that backend has.
 */
export const ObjectInfoEntrySchema = z
  .object({
    input: z
      .object({
        required: z.record(z.string(), z.unknown()).optional(),
        optional: z.record(z.string(), z.unknown()).optional(),
      })
      .passthrough()
      .optional(),
    /** Partner (API) nodes are flagged; they bill the Comfy account the key belongs to. */
    api_node: z.boolean().optional(),
  })
  .passthrough();
export const ObjectInfoSchema = z.record(z.string(), ObjectInfoEntrySchema);
export type ObjectInfo = z.infer<typeof ObjectInfoSchema>;

/** File names a graph passes to a loader input; anything with a model file extension counts. */
export const MODEL_FILE_PATTERN = /\.(safetensors|sft|gguf|pt|pth|bin|ckpt|onnx)$/i;

export interface ModelRequirement {
  node: string;
  classType: string;
  input: string;
  file: string;
}

export interface GraphRequirements {
  /** Every node class the graph uses, sorted. */
  nodes: string[];
  /** Every model file the graph names, with the node input that loads it. */
  models: ModelRequirement[];
}

/** The node classes and model files a workflow graph needs, in a stable order. */
export function graphRequirements(graph: WorkflowGraph): GraphRequirements {
  const nodes = new Set<string>();
  const models: ModelRequirement[] = [];
  for (const [node, entry] of Object.entries(graph)) {
    nodes.add(entry.class_type);
    for (const [input, value] of Object.entries(entry.inputs)) {
      if (typeof value === "string" && MODEL_FILE_PATTERN.test(value)) models.push({ node, classType: entry.class_type, input, file: value });
    }
  }
  models.sort((a, b) => a.file.localeCompare(b.file) || a.node.localeCompare(b.node, undefined, { numeric: true }));
  return { nodes: [...nodes].sort(), models };
}

/**
 * A combo input's options: the legacy `[["a", "b"], {...}]` shape and the newer
 * `["COMBO", { options: ["a", "b"] }]` shape both appear in `object_info`.
 */
export function comboOptions(spec: unknown): string[] | undefined {
  if (!Array.isArray(spec)) return undefined;
  if (Array.isArray(spec[0])) return spec[0].filter((value): value is string => typeof value === "string");
  const options = (spec[1] as { options?: unknown } | undefined)?.options;
  return Array.isArray(options) ? options.filter((value): value is string => typeof value === "string") : undefined;
}

export interface MissingRequirements {
  /** Node classes the backend does not have, sorted. */
  nodes: string[];
  /** Model files a loader on the backend does not list, sorted and unique. */
  models: string[];
  /** Partner (API) node classes the graph uses on this backend, sorted. */
  partnerNodes: string[];
}

/**
 * Compares a graph's needs with a backend's `object_info`. A missing node class is reported by name;
 * a model file is missing when the loader exists and its combo options do not include the file. A
 * loader input that is not a combo (some custom loaders take free text) cannot be checked and is not
 * reported. Models of a node class that is itself missing are not listed separately.
 */
export function compareRequirements(requirements: GraphRequirements, info: ObjectInfo): MissingRequirements {
  const nodes = requirements.nodes.filter((name) => !info[name]);
  const partnerNodes = requirements.nodes.filter((name) => info[name]?.api_node === true);
  const models = new Set<string>();
  for (const model of requirements.models) {
    const entry = info[model.classType];
    if (!entry) continue;
    const options = comboOptions(entry.input?.required?.[model.input] ?? entry.input?.optional?.[model.input]);
    if (options && !options.includes(model.file)) models.add(model.file);
  }
  return { nodes, models: [...models].sort(), partnerNodes };
}

// ---------------------------------------------------------------------------------------------
// A whole graph against a backend's object_info, input by input.

type InputSpec = [unknown, Record<string, unknown>?];

interface NodeInfo {
  input?: { required?: Record<string, InputSpec>; optional?: Record<string, InputSpec> };
  output?: string[];
}

function inputType(spec: InputSpec | undefined): string | undefined {
  if (!spec) return undefined;
  return Array.isArray(spec[0]) ? "COMBO" : typeof spec[0] === "string" ? spec[0] : undefined;
}

/** The options of a dynamic combo (`format` on SaveVideo): its keys and the inputs each key adds. */
function dynamicOptions(spec: InputSpec | undefined): { key: string; inputs: Record<string, InputSpec> }[] {
  const options = (spec?.[1] as { options?: unknown } | undefined)?.options;
  if (!Array.isArray(options)) return [];
  return options
    .filter((option): option is { key: string; inputs?: { required?: Record<string, InputSpec>; optional?: Record<string, InputSpec> } } => typeof option === "object" && option !== null && "key" in option)
    .map((option) => ({ key: option.key, inputs: { ...(option.inputs?.required ?? {}), ...(option.inputs?.optional ?? {}) } }));
}

export interface GraphCheck {
  /** Anything that fails the backend's validation, which runs before billing. */
  errors: string[];
  /** Inputs the class does not declare, which ComfyUI ignores. */
  warnings: string[];
}

/**
 * What a backend's `object_info` says about a graph, node by node and input by input. Errors: an
 * unknown node class, a missing required input, a link to a missing node or output, a link whose
 * type does not fit the input, a combo value (a model file, a sampler) that is not among the
 * options, or a number outside its range; any of these fails Comfy Cloud's validation, which runs
 * before billing. Warnings: an input the class does not declare, which ComfyUI ignores. Upload
 * combos (LoadImage, LoadAudio) list only the account's own uploads and are not checked.
 *
 * Written for the B40 voice spike's graph and kept here so the starter workflows are checked by the
 * same rules offline (`tests/catalog-ltx-a2v.test.ts`).
 */
export function objectInfoCheck(graph: WorkflowGraph, info: Record<string, unknown>): GraphCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const [id, node] of Object.entries(graph)) {
    const entry = info[node.class_type] as NodeInfo | undefined;
    if (!entry) {
      errors.push(`node ${id}: ${node.class_type} is not on this backend`);
      continue;
    }
    const required = entry.input?.required ?? {};
    const optional = entry.input?.optional ?? {};
    const known: Record<string, InputSpec> = { ...required, ...optional };
    // A dynamic combo's chosen key adds its own inputs as "<name>.<input>".
    for (const [name, spec] of Object.entries(known)) {
      if (inputType(spec) !== "COMFY_DYNAMICCOMBO_V3") continue;
      const chosen = dynamicOptions(spec).find((option) => option.key === node.inputs[name]);
      if (!chosen) {
        if (name in node.inputs) errors.push(`node ${id} (${node.class_type}).${name}: ${JSON.stringify(node.inputs[name])} is not one of ${dynamicOptions(spec).map((option) => option.key).join(", ")}`);
        continue;
      }
      for (const [sub, subSpec] of Object.entries(chosen.inputs)) known[`${name}.${sub}`] = subSpec;
    }
    for (const name of Object.keys(required)) if (!(name in node.inputs)) errors.push(`node ${id} (${node.class_type}): missing required ${name}`);
    for (const [name, value] of Object.entries(node.inputs)) {
      const spec = known[name];
      if (!spec) {
        warnings.push(`node ${id} (${node.class_type}): no input named ${name}, so ComfyUI ignores it`);
        continue;
      }
      const wanted = inputType(spec);
      if (Array.isArray(value)) {
        const [from, slot] = value as [unknown, unknown];
        const source = typeof from === "string" ? graph[from] : undefined;
        const outputs = source ? (info[source.class_type] as NodeInfo | undefined)?.output : undefined;
        if (!source) errors.push(`node ${id}.${name}: links to missing node ${String(from)}`);
        else if (!outputs || typeof slot !== "number" || slot < 0 || slot >= outputs.length) errors.push(`node ${id}.${name}: ${source.class_type} has no output ${String(slot)}`);
        else if (wanted && wanted !== "*" && outputs[slot] !== "*" && !wanted.split(",").includes(outputs[slot])) errors.push(`node ${id}.${name}: takes ${wanted}, gets ${outputs[slot]} from ${source.class_type}`);
        continue;
      }
      const limits = spec[1] as { min?: number; max?: number; image_upload?: boolean; audio_upload?: boolean; options?: unknown } | undefined;
      // Combos list strings (model files) and sometimes numbers (CreateVideo's bit_depth: "auto", 8, 10).
      const raw = wanted === "COMBO" ? (Array.isArray(spec[0]) ? spec[0] : limits?.options) : undefined;
      const options = Array.isArray(raw) ? raw : undefined;
      const upload = !!limits?.image_upload || !!limits?.audio_upload;
      if (options && options.length && !upload && !options.includes(value)) errors.push(`node ${id} (${node.class_type}).${name}: ${JSON.stringify(value)} is not available`);
      if (typeof value === "number" && limits) {
        if (limits.min !== undefined && value < limits.min) errors.push(`node ${id} (${node.class_type}).${name}: ${value} is under ${limits.min}`);
        if (limits.max !== undefined && value > limits.max) errors.push(`node ${id} (${node.class_type}).${name}: ${value} is over ${limits.max}`);
      }
    }
  }
  return { errors, warnings };
}
