/**
 * The requests that tie a series' script to its outlined episode (D26, on A49's link): saving a new
 * episode's script and tying it at that first save, tying a loose script, and the plan request,
 * which names no title (an outlined episode's title is the outline's) and, for a tied script, no
 * number either (the server reads the link). The panels call these; the tests call them against
 * the real tools.
 * @packageDocumentation
 */
import { MICRODRAMA_TOOLS } from "@creator-lab/content-microdrama";
import type { Script } from "@creator-lab/core/domain/script";
import { callTool, errorMessage } from "@/lib/client/api";
import { MICRODRAMA_COPY } from "@/lib/client/microdrama";
import { plain } from "@/lib/client/plain";

type Call = typeof callTool;

/** Ties a script to an outlined episode (`microdrama_link_script`); `scriptId` null unties it. */
export function tieScript(projectId: string, episodeNumber: number, scriptId: string | null, call: Call = callTool): Promise<unknown> {
  return call(MICRODRAMA_TOOLS.linkScript, { projectId, episodeNumber, scriptId }, projectId);
}

/** What a save says about the tie: made, or the server's sentence for why not. */
export type TieOutcome = { ok: true; text: string } | { ok: false; text: string };

/**
 * After a new episode's script is saved for the first time, ties it to the outlined episode it was
 * written for. The script stays saved when the tie is refused; the sentence says why, as sent.
 */
export async function tieAfterFirstSave(projectId: string, episodeNumber: number, script: Pick<Script, "id">, call: Call = callTool): Promise<TieOutcome> {
  try {
    await tieScript(projectId, episodeNumber, script.id, call);
    return { ok: true, text: MICRODRAMA_COPY.linked(episodeNumber) };
  } catch (cause) {
    return { ok: false, text: `Not tied to episode ${episodeNumber}: ${plain(errorMessage(cause))}` };
  }
}

/**
 * The episode fields of a `plan_shots` request in a series: none for a tied script (the server
 * plans the linked number and titles it from the outline), the chosen number for a loose one, and
 * never a title.
 */
export function planEpisodeInput(plan: { linked: number | null } | null, planAs: number): { episodeNumber?: number } {
  return plan && plan.linked === null ? { episodeNumber: planAs } : {};
}
