/**
 * The cast at the top of a series' Assets tab (D25): every linked character with its role in the
 * series, its reference sheet state, and its voice (the hosted voice and the voice sample), with a
 * link to the character's section below (where its sheet is made and its voice chosen) and Unlink
 * (`unlink_library_item`). A character an episode's beats name cannot be unlinked; the server's
 * refusal shows next to that character's Unlink button.
 * @packageDocumentation
 */
"use client";

import { Unlink } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useProject } from "@/components/project/project-context";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { callTool, errorMessage } from "@/lib/client/api";
import { castVoiceText, characterAnchorId, seriesOf, sheetStateText } from "@/lib/client/microdrama";

export function CastOverview() {
  const { view } = useProject();
  const cast = view.cast ?? [];
  const roles = new Map((seriesOf(view)?.series.cast ?? []).map((entry) => [entry.characterId, entry.role]));
  if (!cast.length) return null;
  return (
    <ul className="space-y-2" aria-label="Cast" data-testid="cast-overview">
      {cast.map((member) => (
        <CastMember key={member.characterId} member={member} role={roles.get(member.characterId) ?? null} />
      ))}
    </ul>
  );
}

function CastMember({ member, role }: { member: NonNullable<ReturnType<typeof useProject>["view"]["cast"]>[number]; role: string | null }) {
  const { projectId, refresh } = useProject();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const button = useRef<HTMLButtonElement>(null);

  async function unlink() {
    setBusy(true);
    setError(null);
    try {
      await callTool("unlink_library_item", { projectId, itemId: member.characterId }, projectId);
      await refresh();
    } catch (cause) {
      setError(errorMessage(cause));
      // The button was disabled while the request ran; give focus back so the refusal is read next to it.
      requestAnimationFrame(() => button.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-wrap items-start gap-3 rounded-lg border p-3 text-xs" data-testid="cast-member">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <a href={`#${characterAnchorId(member.characterId)}`} className="rounded-sm text-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            {member.name}
          </a>
          {member.archived ? <Badge variant="destructive">Archived</Badge> : null}
          <Badge variant={member.sheet.state === "approved" ? "secondary" : "outline"}>{sheetStateText(member.sheet)}</Badge>
        </div>
        <p className="text-muted-foreground">{role ? `Role: ${role}` : "No role in the series yet (Series tab)."}</p>
        <p className="text-muted-foreground">Voice: {castVoiceText(member.voice)}</p>
        {member.wardrobe ? <p className="text-muted-foreground">Wardrobe: {member.wardrobe}</p> : null}
        {error ? <p id={errorId} className="text-destructive" role="alert">{error}</p> : null}
      </div>
      <Button ref={button} size="sm" variant="ghost" disabled={busy} onClick={() => void unlink()} aria-describedby={error ? errorId : undefined}>
        <Unlink /> Unlink {member.name}
      </Button>
    </li>
  );
}
