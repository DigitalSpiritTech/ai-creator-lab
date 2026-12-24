/**
 * Plain sentences for a series input the schema refuses (A49), in the words the rest of the tools
 * use and naming the field as a person would ("Episode 1 needs a title."), each with the field's
 * path in the tool's input so a form can place it. Used as the plugin tools' `explainInvalid`.
 * Pure.
 * @packageDocumentation
 */
import type { z } from "zod";
import { MAX_EPISODES } from "@creator-lab/core/domain/content";
import type { FieldProblem } from "@creator-lab/core/domain/failure";
import { MAX_CAST } from "./series";

type Issue = z.core.$ZodIssue;
type Path = (string | number)[];

/** What each field is, as a person names what is missing: "a title", "a hook (…)". */
const FIELD_WORDS: Record<string, string> = {
  logline: "a logline (the series in one sentence)",
  premise: "a premise (the situation, the stakes, and how a season runs)",
  title: "a title",
  hook: "a hook (what grabs the viewer in the first three seconds)",
  cliffhanger: "a cliffhanger (how it ends on an open question)",
  synopsis: "a synopsis",
  role: "a role (who the character is in the story)",
  characterId: "a character (its characterId)",
  scriptId: "a script (its scriptId)",
  episodeNumber: `an episode number from 1 to ${MAX_EPISODES}`,
  number: `a number from 1 to ${MAX_EPISODES}`,
  projectId: "a project (its projectId)",
  series: "the series document (a logline and a premise at least)",
  revision: "the revision you read",
};

/** The field's name as a sentence uses it after a possessive: "title", "logline". */
function fieldName(field: string): string {
  return field === "characterId" ? "character id" : field === "scriptId" ? "script id" : field === "projectId" ? "project id" : field === "episodeNumber" ? "episode number" : field;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_EPISODES;

function at(input: unknown, path: readonly PropertyKey[]): unknown {
  let value = input;
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

/** Who a path is about: "Episode 2", "Role 1 in the cast", "The series", "The episode". */
function subjectOf(path: Path, input: unknown, root: "series" | "episode", next?: number): { subject: string; field: string | undefined } {
  const inSeries = path[0] === "series";
  const rest = inSeries ? path.slice(1) : path;
  if (inSeries && rest[0] === "episodes" && typeof rest[1] === "number") {
    const number = at(input, ["series", "episodes", rest[1], "number"]);
    const subject = isNumber(number) ? `Episode ${number}` : `The outline's episode at position ${rest[1] + 1}`;
    return { subject, field: typeof rest[2] === "string" ? rest[2] : undefined };
  }
  if (inSeries && rest[0] === "cast" && typeof rest[1] === "number") return { subject: `Role ${rest[1] + 1} in the cast`, field: typeof rest[2] === "string" ? rest[2] : undefined };
  if (inSeries) return { subject: "The series", field: typeof rest[0] === "string" ? rest[0] : undefined };
  if (root === "episode") {
    const number = at(input, ["number"]);
    const subject = isNumber(number) ? `Episode ${number}` : next !== undefined ? `The new episode (episode ${next})` : "The episode";
    return { subject, field: typeof path[0] === "string" ? path[0] : undefined };
  }
  return { subject: "The request", field: typeof path[0] === "string" ? path[0] : undefined };
}

/** One issue as a plain sentence. */
function sentence(issue: Issue, input: unknown, root: "series" | "episode", next?: number): string {
  const path = issue.path.filter((key): key is string | number => typeof key !== "symbol");
  if (issue.code === "custom") return issue.message;
  const { subject, field } = subjectOf(path, input, root, next);
  const list = path[path.length - 1];
  if (issue.code === "too_big" && issue.origin === "array") {
    if (list === "cast") return `A series casts at most ${MAX_CAST} characters.`;
    if (list === "episodes") return `The outline has at most ${MAX_EPISODES} episodes.`;
  }
  if (issue.code === "unrecognized_keys") return `${subject} has ${issue.keys.length === 1 ? "a field" : "fields"} a series does not keep: ${issue.keys.join(", ")}.`;
  if (!field) return `${subject} is not in the shape a series takes.`;
  const words = FIELD_WORDS[field] ?? `a ${fieldName(field)}`;
  // "The premise is too long", "Episode 1's title is too long".
  const owner = subject === "The series" ? "The" : `${subject}'s`;
  const missing = (issue.code === "invalid_type" && at(input, path) === undefined) || (issue.code === "too_small" && issue.origin === "string");
  if (missing) return `${subject} needs ${words}.`;
  if (issue.code === "too_big" && issue.origin === "string") return `${owner} ${fieldName(field)} is too long: at most ${issue.maximum} characters.`;
  if (field === "number" || field === "episodeNumber" || field === "revision") return `${subject} needs ${words}.`;
  if (field === "characterId" || field === "scriptId" || field === "projectId") return `${owner} ${fieldName(field)} is not a valid id.`;
  return `${owner} ${fieldName(field)} is not valid: it needs ${words}.`;
}

/** The plain sentences for a refused input, one per field (the first issue of each path), in order. */
function explain(issues: readonly Issue[], input: unknown, root: "series" | "episode", next?: number): FieldProblem[] {
  const seen = new Set<string>();
  const problems: FieldProblem[] = [];
  for (const issue of issues) {
    const path = issue.path.filter((key): key is string | number => typeof key !== "symbol");
    const key = JSON.stringify(path);
    if (seen.has(key)) continue;
    seen.add(key);
    problems.push({ path, message: sentence(issue, input, root, next) });
  }
  return problems;
}

/** `microdrama_save_series`: paths start at the input's root (`["series", "episodes", 0, "title"]`). */
export function explainSeriesInput(issues: readonly Issue[], input: unknown): FieldProblem[] {
  return explain(issues, input, "series");
}

/**
 * `microdrama_add_episode` and `microdrama_link_script`: paths are the input's own fields
 * (`["title"]`). `next` (A53) is the number an added episode without one would get, so its
 * sentences name it ("The new episode (episode 4) needs a title.").
 */
export function explainEpisodeInput(issues: readonly Issue[], input: unknown, next?: number): FieldProblem[] {
  return explain(issues, input, "episode", next);
}
