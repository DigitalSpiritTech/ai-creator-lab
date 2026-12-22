/**
 * Toasts for what the assistant did in the chat, beside the generation toasts: a tool call that
 * saved something to look at (a script, the shots, a Short) gets a toast with a link to the panel
 * that shows it, and a proposal waiting for approval gets one with a Review button.
 *
 * Like the generation toasts, the shell names no content type: each content type registers its
 * tools' places from the app's composition file (`@/plugins/panels`). A tool with no place for the
 * project's content type, a tool that only reads, a failure, and the person's own panel clicks
 * (they never pass through the chat stream) get no toast.
 * @packageDocumentation
 */
import { type DocumentFocus, type JobToast, type ToastDestination, type ToastProject, toastSubject, toastTitle } from "@/lib/client/job-toasts";
import { summarizeTool } from "@/lib/client/tool-summary";
import type { GenerationProposal } from "@/lib/client/types";

/** Where one tool's result shows: a panel id, and optionally the toast's title for a plugin tool. */
export type ToolPlace = string | { panel: string; title?: string };

/** One content type's tool places, by tool name. */
export type ToolPlaces = Record<string, ToolPlace>;

const places = new Map<string, ToolPlaces>();

/** Registers where each content type's tools show their results; later entries for a tool win. */
export function registerToolPlaces(entries: Record<string, ToolPlaces>): void {
  for (const [contentTypeId, entry] of Object.entries(entries)) places.set(contentTypeId, { ...places.get(contentTypeId), ...entry });
}

/** The registered tool places of a content type. */
export function toolPlaces(contentTypeId: string): ToolPlaces {
  return places.get(contentTypeId) ?? {};
}

/** Tools that only read: never a toast, even when a content type places them. */
export function isReadOnlyTool(name: string): boolean {
  return name === "get_project_state" || name === "recipe_options" || name.startsWith("list_");
}

type Dict = Record<string, unknown>;
const dict = (value: unknown): Dict => (typeof value === "object" && value !== null ? (value as Dict) : {});
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const list = (value: unknown): unknown[] | undefined => (Array.isArray(value) ? value : undefined);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const DOCUMENT_LABELS: Record<string, string> = { brief: "brief", bible: "character bible", product: "product card", script: "script", edl: "edit decision list", piece: "copy" };

/** What a finished tool call says, in product words, and what its panel should select. */
interface ToolResult {
  title: string;
  /** The tool whose place to use, when it is not the tool itself (a restored script shows on the Script tab). */
  placeOf?: string;
  contentId?: string;
  beatIndex?: number;
  scriptId?: string;
  document?: DocumentFocus;
}

const RESULTS: Record<string, (input: Dict, output: Dict) => ToolResult> = {
  save_brief: () => ({ title: "Brief saved", document: { kind: "brief" } }),
  save_character_bible: (input, output) => {
    const character = dict(output.character);
    const name = str(dict(character.bible).name);
    const id = str(character.id);
    return { title: `Character bible saved${name ? `: ${name}` : ""}`, ...(id ? { document: { kind: "bible", id } } : {}) };
  },
  save_product: (input, output) => {
    const product = dict(output.product);
    const id = str(product.id);
    return { title: `Product card saved${str(product.name) ? `: ${str(product.name)}` : ""}`, ...(id ? { document: { kind: "product", id } } : {}) };
  },
  restore_document_version: (input, output) => {
    const kind = str(input.kind) ?? "brief";
    const subjectId = str(input.subjectId);
    const version = num(output.restoredFrom) ?? num(input.version);
    const title = `Restored ${version ? `version ${version}` : "an earlier version"} of the ${DOCUMENT_LABELS[kind] ?? "document"}`;
    if (kind === "script") return { title, placeOf: "save_script", ...(subjectId ? { scriptId: subjectId } : {}) };
    if (kind === "piece") return { title, ...(subjectId ? { contentId: subjectId } : {}) };
    const document: DocumentFocus | undefined = kind === "brief" ? { kind: "brief" } : subjectId && (kind === "bible" || kind === "product" || kind === "edl") ? { kind, id: subjectId } : undefined;
    return { title, ...(document ? { document } : {}) };
  },
  save_script: (input, output) => {
    const script = dict(output.script);
    const beats = list(script.beats) ?? list(input.beats) ?? [];
    const seconds = Math.round(beats.reduce<number>((sum, entry) => sum + (num(dict(entry).durationSeconds) ?? 0), 0));
    const id = str(script.id);
    const parts = [beats.length ? plural(beats.length, "beat") : "", seconds ? `${seconds} s` : ""].filter(Boolean).join(", ");
    return { title: `Script saved${parts ? `: ${parts}` : ""}`, ...(id ? { scriptId: id } : {}) };
  },
  plan_shots: (input, output) => {
    const shots = list(output.shots);
    const id = str(output.id);
    return { title: `Shots planned${shots ? `: ${plural(shots.length, "beat")}` : ""}`, ...(id ? { contentId: id } : {}) };
  },
  reset_shots: (input) => {
    const beatIndex = num(input.beatIndex);
    const contentId = str(input.contentId);
    return { title: beatIndex ? `Shots reset from beat ${beatIndex}` : "Shots reset", ...(contentId ? { contentId } : {}), ...(beatIndex ? { beatIndex } : {}) };
  },
  derive_short: (input, output) => {
    const content = dict(output.content);
    const beats = list(content.shots)?.length ?? list(input.picks)?.length;
    const id = str(content.id);
    return { title: `Short created${beats ? `: ${plural(beats, "beat")}` : ""}`, ...(id ? { contentId: id } : {}) };
  },
  set_cut_order: (input) => ({ title: "Clip order saved", ...(str(input.contentId) ? { contentId: str(input.contentId)! } : {}) }),
  save_edl: (input, output) => {
    const version = num(output.version);
    const drafted = !!input.draft || (!input.windows && !input.captions);
    return { title: `Edit decision list ${drafted ? "drafted" : "saved"}${version ? ` (version ${version})` : ""}`, ...(str(input.contentId) ? { contentId: str(input.contentId)! } : {}) };
  },
  start_quick_ad: (input, output) => {
    const id = str(dict(output.content).id);
    return { title: "Quick Ad started: the brief and a one-beat script are saved", ...(id ? { contentId: id } : {}) };
  },
  create_set: (input) => ({ title: `Set created${str(input.name) ? `: ${str(input.name)}` : ""}` }),
  link_library_item: () => ({ title: "Library item linked to the project" }),
  set_character_voice: (input, output) => {
    const name = str(dict(dict(output.character).bible).name);
    const whose = name ? `${name}'s voice` : "Voice";
    const references = dict(dict(dict(output.character).bible).references);
    const voice = "providerVoice" in references ? references.providerVoice : input.voice;
    const label = str(dict(voice).label);
    return { title: voice === null || voice === undefined ? `${whose} cleared` : `${whose} set${label ? ` to ${label} (Fish Audio)` : ""}` };
  },
};

function placeOf(contentTypeId: string, tool: string): { panel: string; title?: string } | undefined {
  const place = toolPlaces(contentTypeId)[tool];
  if (!place) return undefined;
  return typeof place === "string" ? { panel: place } : place;
}

/**
 * The toast for one assistant tool call that finished, or null when it gets none (read-only, no
 * place for this content type). `turn` names the assistant turn: the same tool called again in that
 * turn replaces its toast instead of adding one.
 */
export function toolToastFor(name: string, input: unknown, output: unknown, project: ToastProject, turn: string, callId = `${turn}:${name}`): JobToast | null {
  if (isReadOnlyTool(name) || !project.contentTypeId) return null;
  const type = project.registry.contentType(project.contentTypeId);
  if (!type) return null;
  const inputDict = dict(input);
  const outputDict = dict(output);
  const result = RESULTS[name]?.(inputDict, outputDict);
  const place = placeOf(type.id, result?.placeOf ?? name) ?? (result?.placeOf ? placeOf(type.id, name) : undefined);
  if (!place) return null;
  const panel = type.panels.find((entry) => entry.id === place.panel);
  if (!panel) return null;
  const title = place.title ?? result?.title ?? summarizeTool(name, input, output, "ok").title;
  const contentId = result?.contentId ?? (result?.scriptId ? project.view.contents.find((entry) => entry.scriptId === result.scriptId && entry.type !== "short")?.id : undefined);
  const destination: ToastDestination = {
    panelId: panel.id,
    panelTitle: panel.title,
    ...(contentId ? { contentId } : {}),
    ...(result?.beatIndex ? { beatIndex: result.beatIndex } : {}),
    ...(result?.scriptId ? { scriptId: result.scriptId } : {}),
    ...(result?.document ? { document: result.document } : {}),
  };
  return { key: `tool:${turn}:${name}`, tone: "ok", kind: "tool", title, count: 1, sources: [callId], destination };
}

/**
 * The toast for a proposal waiting in the chat: "4 stills for beat 2 are waiting for your approval",
 * with Review going to its card.
 */
export function proposalToastFor(proposal: Pick<GenerationProposal, "id" | "target" | "count">, project: ToastProject): JobToast {
  const subject = toastSubject(proposal.target, project);
  return {
    key: `proposal:${proposal.id}`,
    tone: "waiting",
    kind: "proposal",
    title: toastTitle(subject, proposal.count, "waiting"),
    count: proposal.count,
    sources: [proposal.id],
    destination: null,
    review: proposal.id,
  };
}

/** The proposals in the chat still waiting for a click: not stored history, not auto-approved, not decided or dismissed. */
export function waitingProposals<P extends { proposal: { id: string }; source: string }>(
  items: readonly P[],
  autoApproves: (source: P["source"]) => boolean,
  settled: ReadonlySet<string>,
): P[] {
  return items.filter((item) => item.source !== "history" && !autoApproves(item.source) && !settled.has(item.proposal.id));
}

/** The DOM id of a proposal card in the chat, for the Review button. */
export function proposalCardId(proposalId: string): string {
  return `proposal-card-${proposalId}`;
}
