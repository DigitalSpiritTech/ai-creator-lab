/**
 * Script tab: the beats table with editable fields saved through `save_script` as a new version,
 * version history with restore (`restore_document_version`), and planning shots for the current version.
 *
 * In a Microdrama series (D25) it is the episode's script: a choice of which episode's script is
 * open (or a new one), the episode's purposes, and on each beat who is in frame (up to two) and who
 * speaks, by name, with the rules explained on the beat before the save and the server's sentence
 * shown on the beat it names when a save is refused. A script is tied to its outlined episode by the
 * server's link (A49): a new episode's script is tied at its first save (`microdrama_link_script`),
 * a loose script can be tied from here or the Series tab, and planning a tied script plans that
 * episode with the outline's number and title (none is sent). An outlined episode's title is the
 * outline's, so its script shows it and offers no second title. An Ad's,
 * a Video's, and a Short's editor show no cast controls unless a beat already names a cast.
 * @packageDocumentation
 */
"use client";

import { ArrowDown, ArrowUp, FilePlus2, History, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useProject } from "@/components/project/project-context";
import { EmptyState, Notice } from "@/components/shell/page-header";
import { Button } from "@creator-lab/ui/button";
import { Input } from "@creator-lab/ui/input";
import { NativeSelect, NativeSelectOption } from "@creator-lab/ui/native-select";
import { Textarea } from "@creator-lab/ui/textarea";
import { callTool, errorMessage, getJson } from "@/lib/client/api";
import { plain } from "@/lib/client/plain";
import { planEpisodeInput, tieAfterFirstSave, tieScript as tieScriptTo } from "@/lib/client/episode-link";
import type { GenerationProposal } from "@/lib/client/types";
import type { BeatInput, Script } from "@creator-lab/core/domain/script";
import { type ContentPieceType, PIECE_LABELS, PURPOSES } from "@creator-lab/core/domain/content";
import { MAX_IN_FRAME } from "@creator-lab/core/domain/script";
import {
  type CastChoice,
  MICRODRAMA_COPY,
  castChoices,
  castName,
  checkBeatCast,
  episodeOfScript,
  linkChoices,
  namesCast,
  nextNumber,
  nextSpeaker,
  planChoices,
  refusedBeat,
  scriptChoiceLabel,
  seriesOf,
  toggleInFrame,
} from "@/lib/client/microdrama";
import { pieceTotals, pieceTypeOf, totalsProblem } from "@/lib/client/video";
import { beatList } from "@/lib/client/recording";
import { appPlugins } from "@/plugins/registry";
import { cn } from "@creator-lab/ui/utils";

/** A beat being edited; its cast (who is in frame, who speaks) rides along unchanged until the editor shows it (D25). */
type DraftBeat = Required<Omit<BeatInput, "notes" | "inFrame" | "speakerId">> & { notes: string } & Pick<BeatInput, "inFrame" | "speakerId">;

const BEAT_TYPES = ["talking", "broll", "textcard"] as const;
const AD_PURPOSES = ["hook", "problem", "reveal", "proof", "cta"] as const;
/** A Video's long-form structure adds intro, point, and outro beats. */
const VIDEO_PURPOSES = ["hook", "intro", "point", "problem", "reveal", "proof", "cta", "outro"] as const;

/**
 * The purposes offered for a beat: the Ad's five, the long-form set (a Video, a Short), or an
 * episode's (`PURPOSES.episode` from core), plus the beat's own if it is none of them.
 */
export function purposesFor(type: ContentPieceType, current: string): string[] {
  const base: readonly string[] = type === "ad" ? AD_PURPOSES : type === "episode" ? PURPOSES.episode : VIDEO_PURPOSES;
  return base.includes(current) ? [...base] : [...base, current];
}

function toDraft(script: Script): DraftBeat[] {
  return script.beats.map((beat) => ({
    type: beat.type,
    purpose: beat.purpose,
    spokenLine: beat.spokenLine,
    onScreenText: beat.onScreenText,
    visual: beat.visual,
    setting: beat.setting,
    productVisible: beat.productVisible,
    durationSeconds: beat.durationSeconds,
    notes: beat.notes,
    section: beat.section,
    ...(beat.inFrame ? { inFrame: beat.inFrame } : {}),
    ...(beat.speakerId ? { speakerId: beat.speakerId } : {}),
  }));
}

function blankBeat(): DraftBeat {
  return {
    type: "broll",
    purpose: "proof",
    spokenLine: "",
    onScreenText: "",
    visual: "Close-up of the bottle on a bright kitchen counter by a window",
    setting: "",
    productVisible: true,
    durationSeconds: 5,
    notes: "",
    section: "",
  };
}

/**
 * An episode's first beat: a talking hook from the invented series in docs/PRODUCT.md, said by the
 * first character of the cast, alone in frame.
 */
export function episodeStarter(cast: readonly CastChoice[]): DraftBeat[] {
  const first = cast.find((member) => !member.archived);
  return [
    {
      type: "talking",
      purpose: "hook",
      spokenLine: "This key is not mine.",
      onScreenText: "",
      visual: `${first?.name ?? "Avery Lane"} holds up a brass key by the mailboxes`,
      setting: "Apartment hallway",
      productVisible: false,
      durationSeconds: 3,
      notes: "",
      section: "",
      ...(first ? { inFrame: [first.id], speakerId: first.id } : {}),
    },
  ];
}

/** A beat added to an episode: talking, the other character answering (shot and reverse shot), alone in frame. */
export function episodeBeatAfter(previous: DraftBeat | undefined, cast: readonly CastChoice[]): DraftBeat {
  const speaker = nextSpeaker(previous?.speakerId, cast);
  const name = speaker ? castName(cast, speaker) : null;
  return {
    type: "talking",
    purpose: "setup",
    spokenLine: "",
    onScreenText: "",
    visual: name ? `Reverse shot: ${name} answers` : "Reverse shot",
    setting: previous?.setting ?? "",
    productVisible: false,
    durationSeconds: 3,
    notes: "",
    section: "",
    ...(speaker ? { inFrame: [speaker], speakerId: speaker } : {}),
  };
}

const STARTER: DraftBeat[] = [
  {
    type: "talking",
    purpose: "hook",
    spokenLine: "I stopped buying iced coffee on the way to work.",
    onScreenText: "Cold for 24 hours",
    visual: "Avery Lane at a bright kitchen counter, holding the bottle toward camera",
    setting: "Bright kitchen counter by a window",
    productVisible: true,
    durationSeconds: 5,
    notes: "",
    section: "",
  },
];

export function ScriptTab() {
  const { projectId, view, refresh, notify, propose, selectedContentId, focusedDocument } = useProject();
  const scripts = view.scripts;
  const projectPieceType = pieceTypeOf(appPlugins.contentTypeForApp(view.project.appId)?.pieceType);
  const series = projectPieceType === "episode";
  const cast = useMemo(() => castChoices(view), [view]);
  // Opens on the script a toast's link names, else the script of the piece chosen on the Shots or
  // Export tab, else the newest Ad's or Video's (a Short's own script is a cut of its Video's),
  // else the newest script. In a series, the Series tab can ask for a new episode's script.
  // A new episode's script asked for earlier and saved since opens as that script, not as a new one.
  const outlineView = useMemo(() => view.outline ?? [], [view.outline]);
  const scriptEpisodes = useMemo(() => view.scriptEpisodes ?? [], [view.scriptEpisodes]);
  /** The script the server has tied to an outlined episode, if any. */
  const scriptOfEpisode = (number: number) => outlineView.find((entry) => entry.number === number)?.scriptId ?? null;
  const asked = series ? focusedDocument?.newEpisode : undefined;
  const written = asked ? scriptOfEpisode(asked.number) : null;
  const linked = focusedDocument?.scriptId && scripts.some((entry) => entry.id === focusedDocument.scriptId) ? focusedDocument.scriptId : written;
  const [scriptId, setScriptId] = useState<string | null>(
    linked ?? (view.contents.find((entry) => entry.id === selectedContentId) ?? view.contents.find((entry) => entry.type !== "short"))?.scriptId ?? scripts[0]?.id ?? null,
  );
  /** A new episode script being written (in a series), with the outline episode it is for. */
  const [composing, setComposing] = useState<{ number: number | null; title: string | null } | null>(() => (asked && !written ? { number: asked.number, title: asked.title } : null));
  const script = composing ? null : (scripts.find((entry) => entry.id === scriptId) ?? scripts[0] ?? null);
  const starter = useMemo(() => (series ? episodeStarter(cast) : STARTER), [series, cast]);
  const [title, setTitle] = useState(
    script?.title ?? (composing && asked ? asked.title : series ? `Episode ${nextNumber(seriesOf(view)?.series ?? null, view.episodes ?? [])}` : projectPieceType === "video" ? "Ridgeline 32 oz, first video" : "Ridgeline 32 oz, first ad"),
  );
  const [beats, setBeats] = useState<DraftBeat[]>(script ? toDraft(script) : composing ? [...starter] : starter);
  const [baseVersion, setBaseVersion] = useState(script?.version);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error" | "warn"; text: string } | null>(null);
  const [versions, setVersions] = useState<Script[] | null>(null);
  /** The server's refusal of the last save, on the beat it names (a series' script). */
  const [refusal, setRefusal] = useState<{ beat: number; text: string } | null>(null);
  const [planNumber, setPlanNumber] = useState<number | null>(null);

  /** Starts a new episode script, for an outlined episode (tied to it at the first save) or loose. */
  function compose(target: { number: number; title: string } | null) {
    setComposing({ number: target?.number ?? null, title: target?.title ?? null });
    setTitle(target?.title ?? `Episode ${nextNumber(seriesOf(view)?.series ?? null, view.episodes ?? [])}`);
    setBeats(episodeStarter(cast));
    setBaseVersion(undefined);
    setVersions(null);
    setMessage(null);
    setRefusal(null);
  }

  // The Series tab's link asks for a script (or a new episode's) while this tab is already open.
  const [focusNonce, setFocusNonce] = useState(focusedDocument?.nonce);
  if (focusedDocument && focusedDocument.nonce !== focusNonce) {
    setFocusNonce(focusedDocument.nonce);
    if (focusedDocument.scriptId && scripts.some((entry) => entry.id === focusedDocument.scriptId)) {
      setComposing(null);
      setScriptId(focusedDocument.scriptId);
    } else if (series && focusedDocument.newEpisode) {
      // The episode's script by the server's link, else a new one tied to it at its first save.
      const existing = scriptOfEpisode(focusedDocument.newEpisode.number);
      if (existing) {
        setComposing(null);
        setScriptId(existing);
      } else compose(focusedDocument.newEpisode);
    }
  }

  // Reload the draft when the saved script changes underneath (a new version from the assistant).
  const savedKey = script ? `${script.id}:${script.version}` : "none";
  const [loadedKey, setLoadedKey] = useState(savedKey);
  if (savedKey !== loadedKey) {
    setLoadedKey(savedKey);
    if (script) {
      setTitle(script.title);
      setBeats(toDraft(script));
      setBaseVersion(script.version);
      setVersions(null);
      setRefusal(null);
    }
  }

  const content = useMemo(() => (script ? view.contents.find((entry) => entry.scriptId === script.id) : undefined), [script, view.contents]);
  // A saved piece knows its kind; before shots are planned, the project's content type says it.
  const pieceType: ContentPieceType = content?.type ?? projectPieceType;
  const totals = pieceTotals(pieceType, beats);
  const problem = totalsProblem(pieceType, totals);
  const chapters = pieceType === "video";
  // Who is in frame and who speaks: always in an episode, elsewhere only when a beat already names them.
  const castControls = pieceType === "episode" || beats.some(namesCast);
  const castChecks = castControls ? beats.map((beat, index) => checkBeatCast(pieceType, beat, index + 1, cast)) : [];
  const castBlocked = castChecks.findIndex((check) => check.problem !== null);
  const dirty = !script || JSON.stringify(toDraft(script)) !== JSON.stringify(beats) || title !== script.title;
  const outline = seriesOf(view)?.series ?? null;
  const nextPlanned = nextNumber(outline, view.episodes ?? []);
  const plan = series && script && !content ? planChoices(script.id, outlineView, scriptEpisodes, nextPlanned) : null;
  const planAs = plan?.linked ?? (planNumber !== null && plan?.choices.some((choice) => choice.number === planNumber) ? planNumber : (plan?.preferred ?? nextPlanned));
  /** The outlined episode this script is (or will be at its first save) tied to, whose title is the outline's. */
  const tiedTo = series ? (composing ? (composing.number !== null && composing.title !== null ? { number: composing.number, title: composing.title } : null) : script ? episodeOfScript(script.id, outlineView, scriptEpisodes) : null) : null;
  const outlinedTitle = tiedTo?.title ?? null;

  function update(index: number, patch: Partial<DraftBeat>) {
    setBeats((current) => current.map((beat, position) => (position === index ? { ...beat, ...patch } : beat)));
    if (refusal?.beat === index + 1) setRefusal(null);
  }

  function move(index: number, by: number) {
    setBeats((current) => {
      const next = [...current];
      const [beat] = next.splice(index, 1);
      next.splice(index + by, 0, beat);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    setMessage(null);
    setRefusal(null);
    try {
      const result = await callTool<{ script: Script; change: { stillInvalidated: number[]; clipInvalidated: number[]; voiceInvalidated: number[] } | null }>(
        "save_script",
        { projectId, scriptId: script?.id, baseVersion: script ? baseVersion : undefined, title: title.trim(), beats },
        projectId,
      );
      const tieTo = !script && composing?.number && composing.title !== null ? composing.number : null;
      setComposing(null);
      setScriptId(result.script.id);
      const lost = result.change ? [...new Set([...result.change.stillInvalidated, ...result.change.clipInvalidated, ...result.change.voiceInvalidated])].sort((a, b) => a - b) : [];
      const saved = `Saved version ${result.script.version}.${lost.length ? ` ${beatList(lost)} need${lost.length === 1 ? "s" : ""} new approvals.` : ""}`;
      // A new episode's script is tied to its outlined episode at its first save, by the server's link.
      const tie = tieTo !== null ? await tieAfterFirstSave(projectId, tieTo, result.script) : null;
      setMessage({ tone: lost.length || (tie && !tie.ok) ? "warn" : "ok", text: tie ? `${saved} ${tie.text}` : saved });
      await refresh();
    } catch (cause) {
      const text = errorMessage(cause);
      const beat = castControls ? refusedBeat(text) : null;
      if (beat !== null && beat >= 1 && beat <= beats.length) {
        setRefusal({ beat, text });
        setMessage({ tone: "error", text: `Not saved: beat ${beat} needs a change. The reason is on the beat.` });
      } else {
        setMessage({ tone: "error", text });
      }
    } finally {
      setBusy(false);
    }
  }

  async function planShots() {
    if (!script) return;
    setBusy(true);
    try {
      // A tied script plans as its episode (the server reads the link); a loose one names its number.
      // The title is never sent: an outlined episode takes the outline's.
      const episode = series && !content ? planEpisodeInput(plan, planAs) : {};
      await callTool("plan_shots", { projectId, scriptId: script.id, contentId: content?.id, ...episode }, projectId);
      await refresh();
      setPlanNumber(null);
      setMessage({ tone: "ok", text: content ? "Shots updated to the current script." : series ? `Episode ${planAs} planned: one shot per beat. Open the Shots tab.` : "Shots planned: one per beat. Open the Shots tab." });
    } catch (cause) {
      if (series) setMessage({ tone: "error", text: errorMessage(cause) });
      else notify("error", errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  /** Ties a loose script to the outlined episode chosen in the plan control (`microdrama_link_script`). */
  async function tieScript() {
    if (!script) return;
    setBusy(true);
    try {
      await tieScriptTo(projectId, planAs, script.id);
      await refresh();
      setMessage({ tone: "ok", text: MICRODRAMA_COPY.linked(planAs) });
    } catch (cause) {
      // The server's sentence, beside the choice, in the UI's words.
      setMessage({ tone: "error", text: plain(errorMessage(cause)) });
    } finally {
      setBusy(false);
    }
  }

  /** Withdraws approvals from this beat on, then opens the beat's compose proposal at the gate. */
  async function regenerateFrom(beatIndex: number) {
    if (!content) return;
    if (!window.confirm(`Withdraw the approved stills and clips of beat ${beatIndex} and every later beat? Candidates stay.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const { resetBeats } = await callTool<{ resetBeats: number[] }>("reset_shots", { contentId: content.id, fromBeatIndex: beatIndex }, projectId);
      propose(await callTool<GenerationProposal>("compose_still", { contentId: content.id, beatIndex }, projectId), "workspace");
      setMessage({
        tone: "ok",
        text: `${resetBeats.length ? `Approvals withdrawn for beats ${resetBeats.join(", ")}.` : "No approvals to withdraw."} New stills for beat ${beatIndex} wait for your approval in Chat.`,
      });
      await refresh();
    } catch (cause) {
      setMessage({ tone: "error", text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  }

  async function restoreVersion(version: number) {
    if (!script) return;
    if (!window.confirm(`Restore version ${version} as the newest version? Beats whose visual, line, or length differ lose their approvals.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await callTool<{ document: { version: number }; change: { stillInvalidated: number[]; clipInvalidated: number[]; voiceInvalidated: number[] } | null }>(
        "restore_document_version",
        { kind: "script", subjectId: script.id, version },
        projectId,
      );
      const lost = result.change ? [...new Set([...result.change.stillInvalidated, ...result.change.clipInvalidated, ...result.change.voiceInvalidated])].sort((a, b) => a - b) : [];
      setMessage({
        tone: lost.length ? "warn" : "ok",
        text: `Restored version ${version} as version ${result.document.version}.${lost.length ? ` ${beatList(lost)} need${lost.length === 1 ? "s" : ""} new approvals.` : ""}`,
      });
      await refresh();
    } catch (cause) {
      setMessage({ tone: "error", text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  }

  async function loadVersions() {
    if (!script) return;
    try {
      setVersions((await getJson<{ versions: Script[] }>(`/api/scripts/${script.id}/versions`)).versions);
    } catch (cause) {
      setMessage({ tone: "error", text: errorMessage(cause) });
    }
  }

  if (!script && !composing && scripts.length === 0 && beats === starter && !busy) {
    return (
      <div className="space-y-4">
        {series ? (
          <EmptyState title="No episode script yet">Ask the assistant to write the first episode from the series outline, or start from a single beat and edit it here.</EmptyState>
        ) : (
          <EmptyState title="No script yet">Ask the assistant to write one from the brief, or start from a single beat and edit it here.</EmptyState>
        )}
        <Button variant="outline" onClick={() => (series ? compose(linkChoices(outlineView)[0] ?? null) : setBeats([...STARTER]))}>
          <Plus /> Write a script by hand
        </Button>
      </div>
    );
  }

  /** "Episode 1: The key", "… (shots not planned)", or "Draft (no episode)", from the server's link. */
  const scriptLabel = (entry: Script) => {
    const tied = scriptEpisodes.find((candidate) => candidate.scriptId === entry.id);
    return tied ? scriptChoiceLabel(tied, outlineView, view.contents) : entry.title;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {series ? (
          <>
            <NativeSelect
              value={composing ? "new" : (script?.id ?? "new")}
              onChange={(event) => {
                if (event.target.value === "new") compose(null);
                else {
                  setComposing(null);
                  setScriptId(event.target.value);
                }
              }}
              aria-label="Episode script"
            >
              {scripts.map((entry) => (
                <NativeSelectOption key={entry.id} value={entry.id}>{scriptLabel(entry)}</NativeSelectOption>
              ))}
              {composing || !scripts.length ? <NativeSelectOption value="new">New episode script</NativeSelectOption> : null}
            </NativeSelect>
            {!composing && scripts.length ? (
              <Button size="sm" variant="ghost" onClick={() => compose(null)}>
                <FilePlus2 /> New episode script
              </Button>
            ) : null}
          </>
        ) : scripts.length > 1 ? (
          <NativeSelect value={script?.id} onChange={(event) => setScriptId(event.target.value)} aria-label="Script">
            {scripts.map((entry) => (
              <NativeSelectOption key={entry.id} value={entry.id}>{entry.title}</NativeSelectOption>
            ))}
          </NativeSelect>
        ) : null}
        {outlinedTitle !== null && tiedTo ? (
          // An outlined episode has one title, the outline's: shown here, renamed on the Series tab.
          <span className="text-sm font-medium" data-testid="episode-title">
            {MICRODRAMA_COPY.scriptFor(tiedTo.number, outlinedTitle)}
          </span>
        ) : (
          <Input value={title} onChange={(event) => setTitle(event.target.value)} className="max-w-sm" aria-label="Script title" maxLength={120} />
        )}
        {script ? <span className="text-xs text-muted-foreground">Version {script.version}</span> : <span className="text-xs text-muted-foreground">Not saved</span>}
        <div className={series ? "ml-auto flex flex-wrap items-center gap-2" : "ml-auto flex gap-2"}>
          {script ? (
            <Button size="sm" variant="ghost" onClick={() => void loadVersions()}>
              <History /> History
            </Button>
          ) : null}
          <Button
            size="sm"
            onClick={() => void save()}
            disabled={busy || !dirty || !title.trim() || problem !== null || castBlocked >= 0}
            title={problem ?? (castBlocked >= 0 ? `Beat ${castBlocked + 1}: ${castChecks[castBlocked].problem}` : undefined)}
          >
            <Save /> Save {script ? "new version" : "script"}
          </Button>
          {script && plan && plan.linked === null ? (
            <>
              <NativeSelect size="sm" value={String(planAs)} onChange={(event) => setPlanNumber(Number(event.target.value))} aria-label="Plan as episode">
                {plan.choices.map((choice) => (
                  <NativeSelectOption key={choice.number} value={String(choice.number)}>
                    {choice.title !== null ? `Episode ${choice.number}: ${choice.title}` : `Episode ${choice.number} (not in the outline)`}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {plan.choices.find((choice) => choice.number === planAs)?.title != null ? (
                <Button size="sm" variant="outline" onClick={() => void tieScript()} disabled={busy}>
                  {MICRODRAMA_COPY.linkButton(planAs)}
                </Button>
              ) : null}
            </>
          ) : null}
          {script ? (
            <Button size="sm" variant="outline" onClick={() => void planShots()} disabled={busy || dirty || (content?.scriptVersion === script.version)}>
              {content ? (content.scriptVersion === script.version ? "Shots are current" : `Update shots to v${script.version}`) : plan ? `Plan shots as episode ${planAs}` : "Plan shots"}
            </Button>
          ) : null}
        </div>
      </div>
      {tiedTo && outlinedTitle !== null ? (
        <p className="text-xs text-muted-foreground" data-testid="episode-link-note">
          {composing ? MICRODRAMA_COPY.composingFor(tiedTo.number, outlinedTitle) : MICRODRAMA_COPY.renameInOutline}
        </p>
      ) : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {castBlocked >= 0 && !refusal ? <Notice tone="warn">Before saving, beat {castBlocked + 1} needs a change: {castChecks[castBlocked].problem}</Notice> : null}
      {versions ? (
        <div className="rounded-lg border p-3 text-xs">
          <div className="mb-2 font-medium">Versions</div>
          <ul className="space-y-1">
            {versions.map((version) => (
              <li key={version.version} className="flex items-center gap-2">
                <span>v{version.version} · {version.beats.length} beats · {new Date(version.updatedAt).toLocaleString()}</span>
                {version.version !== script?.version ? (
                  <>
                    <Button size="xs" variant="ghost" onClick={() => { setBeats(toDraft(version)); setTitle(version.title); }}>
                      Load into editor
                    </Button>
                    <Button size="xs" variant="ghost" disabled={busy} onClick={() => void restoreVersion(version.version)}>
                      <RotateCcw /> Restore
                    </Button>
                  </>
                ) : <span className="text-muted-foreground">current</span>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-muted-foreground">Restore saves an older version as the newest one, withdrawing approvals the way the same edit would. Load into editor lets you change it first.</p>
        </div>
      ) : null}
      <div className="overflow-x-auto rounded-lg border">
        <table className={cn("w-full text-left text-xs", castControls ? (chapters ? "min-w-[1240px]" : "min-w-[1080px]") : chapters ? "min-w-[1060px]" : "min-w-[900px]")}>
          <thead className="bg-muted/50 text-muted-foreground">
            <tr>
              <th className="p-2">#</th>
              {chapters ? <th className="p-2">Chapter</th> : null}
              <th className="p-2">Type and purpose</th>
              {castControls ? <th className="p-2">{MICRODRAMA_COPY.castColumn}</th> : null}
              <th className="p-2">Line (on camera, or voice-over on b-roll)</th>
              <th className="p-2">On-screen text</th>
              <th className="p-2">Visual and setting</th>
              <th className="p-2">Length</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {beats.map((beat, index) => (
              <tr key={index} className="border-t align-top">
                <td className="p-2 font-medium">{index + 1}</td>
                {chapters ? (
                  <td className="p-2">
                    <Input
                      value={beat.section}
                      onChange={(event) => update(index, { section: event.target.value })}
                      placeholder={index === 0 ? "Intro" : "Continues"}
                      aria-label={`Beat ${index + 1} chapter`}
                      title="A title here starts a new chapter at this beat"
                      maxLength={80}
                      className="h-7 min-w-28 text-xs"
                    />
                  </td>
                ) : null}
                <td className="min-w-28 space-y-1 p-2">
                  <NativeSelect size="sm" value={beat.type} onChange={(event) => update(index, { type: event.target.value as DraftBeat["type"] })} aria-label={`Beat ${index + 1} type`}>
                    {BEAT_TYPES.map((type) => <NativeSelectOption key={type} value={type}>{type === "broll" ? "b-roll" : type === "textcard" ? "text card" : type}</NativeSelectOption>)}
                  </NativeSelect>
                  <NativeSelect size="sm" value={beat.purpose} onChange={(event) => update(index, { purpose: event.target.value as DraftBeat["purpose"] })} aria-label={`Beat ${index + 1} purpose`}>
                    {purposesFor(pieceType, beat.purpose).map((purpose) => <NativeSelectOption key={purpose} value={purpose}>{purpose}</NativeSelectOption>)}
                  </NativeSelect>
                  {pieceType === "episode" ? null : (
                    <label className="flex items-center gap-1 text-muted-foreground">
                      <input type="checkbox" checked={beat.productVisible} onChange={(event) => update(index, { productVisible: event.target.checked })} /> product visible
                    </label>
                  )}
                </td>
                {castControls ? (
                  <td className="p-2">
                    <BeatCastControls
                      beatNumber={index + 1}
                      beat={beat}
                      cast={cast}
                      check={castChecks[index]}
                      refusal={refusal?.beat === index + 1 ? refusal.text : null}
                      onChange={(patch) => update(index, patch)}
                    />
                  </td>
                ) : null}
                <td className="p-2"><Textarea rows={3} value={beat.spokenLine} onChange={(event) => update(index, { spokenLine: event.target.value })} aria-label={`Beat ${index + 1} line`} placeholder={beat.type === "talking" ? "Said on camera" : "Voice-over"} className="min-w-40 text-xs" /></td>
                <td className="p-2"><Textarea rows={3} value={beat.onScreenText} onChange={(event) => update(index, { onScreenText: event.target.value })} aria-label={`Beat ${index + 1} on-screen text`} className="min-w-32 text-xs" /></td>
                <td className="space-y-1 p-2">
                  <Textarea rows={3} value={beat.visual} onChange={(event) => update(index, { visual: event.target.value })} aria-label={`Beat ${index + 1} visual`} className="min-w-48 text-xs" />
                  <Input value={beat.setting} onChange={(event) => update(index, { setting: event.target.value })} placeholder="Setting" aria-label={`Beat ${index + 1} setting`} className="h-7 text-xs" />
                </td>
                <td className="p-2">
                  <Input type="number" min={1} max={15} step={0.5} value={beat.durationSeconds} onChange={(event) => update(index, { durationSeconds: Number(event.target.value) })} aria-label={`Beat ${index + 1} length in seconds`} className="h-7 w-16 text-xs" />
                </td>
                <td className="p-2">
                  <div className="flex flex-col gap-1">
                    <Button size="icon-xs" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move beat ${index + 1} up`}><ArrowUp /></Button>
                    <Button size="icon-xs" variant="ghost" disabled={index === beats.length - 1} onClick={() => move(index, 1)} aria-label={`Move beat ${index + 1} down`}><ArrowDown /></Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy || dirty || !content || content.scriptVersion !== script?.version}
                      onClick={() => void regenerateFrom(index + 1)}
                      aria-label={`Regenerate from beat ${index + 1}`}
                      title="Regenerate from here"
                    >
                      <RotateCcw />
                    </Button>
                    <Button size="icon-xs" variant="ghost" disabled={beats.length === 1} onClick={() => setBeats((current) => current.filter((_, position) => position !== index))} aria-label={`Remove beat ${index + 1}`}><Trash2 /></Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" onClick={() => setBeats((current) => [...current, pieceType === "episode" ? episodeBeatAfter(current.at(-1), cast) : blankBeat()])} disabled={beats.length >= totals.maxBeats}>
          <Plus /> Add beat
        </Button>
        <span className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"} data-testid="script-totals">
          {PIECE_LABELS[pieceType]}: {totals.text}
        </span>
      </div>
      {problem ? <Notice tone="warn">{problem}</Notice> : null}
      {chapters ? (
        <p className="text-xs text-muted-foreground">
          A chapter title on a beat starts a new chapter there. The export lists them as YouTube chapters when there are at least three, each 10 s or longer.
        </p>
      ) : null}
      {pieceType === "episode" ? (
        <p className="text-xs text-muted-foreground">
          Each beat shows at most {MAX_IN_FRAME} people. A talking beat needs a speaker, and the speaker must be in frame; a b-roll or text card line is read as a voice-over by whoever you choose. Changing who is in frame withdraws the beat&apos;s still and clip; changing the speaker withdraws a talking beat&apos;s clip.
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Editing a beat&apos;s visual withdraws its approved still and clip; editing only the spoken line or length withdraws only the clip.
      </p>
    </div>
  );
}

/**
 * Who is in frame (a checkbox per cast member, at most two) and who speaks (a choice by name) on one
 * beat. The rule that bites shows under the controls before the save, and the server's sentence
 * when a save was refused for this beat; both are tied to the controls with `aria-describedby`.
 */
export function BeatCastControls({
  beatNumber,
  beat,
  cast,
  check,
  refusal,
  onChange,
}: {
  beatNumber: number;
  beat: Pick<DraftBeat, "type" | "inFrame" | "speakerId">;
  cast: readonly CastChoice[];
  check: { problem: string | null; note: string | null };
  refusal: string | null;
  onChange(patch: Pick<DraftBeat, "inFrame" | "speakerId">): void;
}) {
  const id = useId();
  const problemId = `${id}-problem`;
  const refusalId = `${id}-refusal`;
  const described = [check.problem || check.note ? problemId : null, refusal ? refusalId : null].filter(Boolean).join(" ") || undefined;
  const inFrame = beat.inFrame ?? [];
  const first = cast.find((member) => !member.archived);
  // Archived characters stay listed only while the beat names them, so they can be taken out.
  const choices = cast.filter((member) => !member.archived || inFrame.includes(member.id) || beat.speakerId === member.id);
  const invalid = check.problem !== null || refusal !== null;
  return (
    <div className="min-w-44 space-y-2" data-testid="beat-cast">
      <fieldset className="space-y-1" aria-describedby={described}>
        <legend className="text-muted-foreground">
          {MICRODRAMA_COPY.inFrame} <span className="sr-only">on beat {beatNumber}</span>
          {inFrame.length === MAX_IN_FRAME ? <span className="ml-1 rounded-sm border px-1 text-[11px]">{MICRODRAMA_COPY.twoInFrame}</span> : null}
        </legend>
        {choices.length === 0 ? <p className="text-muted-foreground">Link a character on the Assets tab first.</p> : null}
        {choices.map((member) => {
          const checked = inFrame.includes(member.id);
          return (
            <label key={member.id} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && inFrame.length >= MAX_IN_FRAME}
                onChange={(event) => onChange({ inFrame: toggleInFrame(beat.inFrame, member.id, event.target.checked), speakerId: beat.speakerId })}
                aria-label={`${member.name} in frame on beat ${beatNumber}`}
              />
              {member.name}
            </label>
          );
        })}
        {inFrame.length === 0 && beat.type === "talking" && first ? <p className="text-[11px] text-muted-foreground">None ticked: {first.name}, the first of the cast.</p> : null}
      </fieldset>
      <div className="space-y-1">
        <label htmlFor={`${id}-speaker`} className="block text-muted-foreground">
          {MICRODRAMA_COPY.speaks} <span className="sr-only">on beat {beatNumber}</span>
        </label>
        <NativeSelect
          id={`${id}-speaker`}
          size="sm"
          value={beat.speakerId ?? ""}
          onChange={(event) => onChange({ inFrame: beat.inFrame, speakerId: event.target.value || undefined })}
          aria-describedby={described}
          aria-invalid={invalid || undefined}
        >
          <NativeSelectOption value="">{MICRODRAMA_COPY.noSpeaker}</NativeSelectOption>
          {choices.map((member) => <NativeSelectOption key={member.id} value={member.id}>{member.name}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      {check.problem || check.note ? (
        <p id={problemId} className={check.problem ? "text-destructive" : "text-muted-foreground"}>{check.problem ?? check.note}</p>
      ) : null}
      {refusal ? <p id={refusalId} className="text-destructive" role="alert">{refusal}</p> : null}
    </div>
  );
}
