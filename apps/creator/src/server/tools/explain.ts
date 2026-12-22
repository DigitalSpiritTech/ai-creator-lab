/**
 * Plain sentences for refusals the core tools' schemas make in a series (A53), each with the
 * field's path so a form can place it: more people in a beat's frame than it shows, and an episode
 * number past the series' last. Each explainer answers only the refusals it knows; any other leaves
 * the schema's text in place (an empty answer), as before. Pure.
 * @packageDocumentation
 */
import type { z } from "zod";
import { MAX_EPISODES } from "@creator-lab/core/domain/content";
import type { FieldProblem } from "@creator-lab/core/domain/failure";
import { MAX_IN_FRAME } from "@creator-lab/core/domain/script";

type Issue = z.core.$ZodIssue;

const pathOf = (issue: Issue) => issue.path.filter((key): key is string | number => typeof key !== "symbol");

/** The sentences for every issue, or none when any issue is one this explainer does not know. */
function all(issues: readonly Issue[], one: (issue: Issue) => FieldProblem | undefined): FieldProblem[] {
  const problems: FieldProblem[] = [];
  for (const issue of issues) {
    const problem = one(issue);
    if (!problem) return [];
    if (!problems.some((entry) => JSON.stringify(entry.path) === JSON.stringify(problem.path))) problems.push(problem);
  }
  return problems;
}

/** `save_script`: a beat with more characters in frame than a beat shows. */
export function explainScriptInput(issues: readonly Issue[], input: unknown): FieldProblem[] {
  return all(issues, (issue) => {
    const path = pathOf(issue);
    if (issue.code !== "too_big" || issue.origin !== "array" || path[0] !== "beats" || typeof path[1] !== "number" || path[2] !== "inFrame" || path.length !== 3) return undefined;
    const beats = (input as { beats?: { inFrame?: unknown[] }[] } | null)?.beats;
    const count = beats?.[path[1]]?.inFrame?.length ?? MAX_IN_FRAME + 1;
    const extra = count - MAX_IN_FRAME === 1 ? `the ${ordinal(count)}` : "the others";
    return { path, message: `Beat ${path[1] + 1} has ${count} characters in frame; a beat shows at most ${MAX_IN_FRAME}. Take one out of inFrame, or give ${extra} their own beat.` };
  });
}

/** `plan_shots`: an episode number outside 1 to 99. */
export function explainPlanInput(issues: readonly Issue[], input: unknown): FieldProblem[] {
  return all(issues, (issue) => {
    const path = pathOf(issue);
    if (path.length !== 1 || path[0] !== "episodeNumber" || (issue.code !== "too_big" && issue.code !== "too_small")) return undefined;
    const asked = (input as { episodeNumber?: unknown } | null)?.episodeNumber;
    const which = typeof asked === "number" ? `Episode ${asked}` : "That episode";
    return { path, message: `${which} cannot be planned: a series has episodes 1 to ${MAX_EPISODES}.` };
  });
}

function ordinal(n: number): string {
  return ["zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"][n] ?? `${n}th`;
}
