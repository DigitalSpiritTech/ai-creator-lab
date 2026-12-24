/**
 * A Library character's hosted voice (D21): the voice that is set, by name and provider, a choice
 * of the stock Fish Audio voices or another Fish voice by its id and a name, and Clear. Choosing a
 * voice calls `set_character_voice`, which generates nothing and spends nothing, so there is no
 * proposal card and no estimate. A refusal from the server shows at the field it names; a conflict
 * (the character changed underneath) offers to load the latest version.
 * @packageDocumentation
 */
"use client";

import { useId, useState } from "react";
import { Button } from "@creator-lab/ui/button";
import { Input } from "@creator-lab/ui/input";
import { NativeSelect, NativeSelectOption } from "@creator-lab/ui/native-select";
import { ApiError, errorMessage } from "@/lib/client/api";
import {
  NO_VOICE_ERROR,
  OTHER_VOICE,
  STOCK_VOICES,
  VOICE_COPY,
  VOICE_PROVIDER_LABELS,
  type VoiceDraft,
  type VoiceError,
  initialVoiceDraft,
  setCharacterVoice,
  voiceError,
  voiceFromDraft,
} from "@/lib/client/voices";
import type { CharacterItem } from "@/lib/client/types";
import type { ProviderVoice } from "@creator-lab/core/domain/library";

export interface ProviderVoiceControlProps {
  character: CharacterItem;
  /** The project page's id, so the call goes through that project's tool route. */
  projectId?: string | null;
  /** Reloads the character after a change (the project view's `refresh`, the Library page's `load`). */
  onSaved: () => Promise<void> | void;
}

/** The stateful control; the draft starts over when the saved voice changes (after a save or a reload). */
export function ProviderVoiceControl({ character, projectId, onSaved }: ProviderVoiceControlProps) {
  const voice = character.bible.references.providerVoice;
  const saved = voice ? `${voice.provider}:${voice.id}:${voice.label}` : "none";
  const [draft, setDraft] = useState<VoiceDraft>(() => initialVoiceDraft(voice));
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    setDraft(initialVoiceDraft(voice));
  }
  const [error, setError] = useState<VoiceError>(NO_VOICE_ERROR);
  const [busy, setBusy] = useState(false);

  async function send(next: ProviderVoice | null) {
    setBusy(true);
    setError(NO_VOICE_ERROR);
    try {
      await setCharacterVoice(character.id, character.revision, next, projectId);
      await onSaved();
    } catch (cause) {
      setError(voiceError(errorMessage(cause), cause instanceof ApiError ? cause.status : undefined));
    } finally {
      setBusy(false);
    }
  }

  async function reload() {
    setError(NO_VOICE_ERROR);
    await onSaved();
  }

  return (
    <ProviderVoiceView
      voice={voice}
      draft={draft}
      error={error}
      busy={busy}
      onDraft={(next) => {
        setDraft(next);
        if (error !== NO_VOICE_ERROR && !error.conflict) setError(NO_VOICE_ERROR);
      }}
      onSave={() => void send(voiceFromDraft(draft))}
      onClear={() => void send(null)}
      onReload={() => void reload()}
    />
  );
}

export interface ProviderVoiceViewProps {
  voice: ProviderVoice | null;
  draft: VoiceDraft;
  error: VoiceError;
  busy: boolean;
  onDraft: (draft: VoiceDraft) => void;
  onSave: () => void;
  onClear: () => void;
  onReload: () => void;
}

/**
 * What the control draws for a voice, a draft, and a refusal; no state of its own. Nothing is
 * disabled while a save runs (`aria-disabled` and a guard instead), so keyboard focus stays where
 * the person left it; Clear with no voice set is `aria-disabled` and stays reachable.
 */
export function ProviderVoiceView({ voice, draft, error, busy, onDraft, onSave, onClear, onReload }: ProviderVoiceViewProps) {
  const base = useId();
  const ids = { heading: `${base}-heading`, explain: `${base}-explain`, choice: `${base}-choice`, id: `${base}-id`, label: `${base}-label`, idError: `${base}-id-error`, labelError: `${base}-label-error`, error: `${base}-error` };
  const other = draft.choice === OTHER_VOICE;
  // A sentence about a field that is not on screen (a stock voice was chosen) shows with the control.
  const idError = other ? error.id : null;
  const labelError = other ? error.label : null;
  const general = [error.general, other ? null : error.id, other ? null : error.label].filter(Boolean).join(" ") || null;
  const fieldProps = (message: string | null, messageId: string) => (message ? { "aria-invalid": true as const, "aria-describedby": messageId } : {});

  return (
    <section className="space-y-2 rounded-lg border border-dashed p-3" data-testid="provider-voice" aria-labelledby={ids.heading}>
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 id={ids.heading} className="text-xs font-medium">{VOICE_COPY.heading}</h3>
        <p className="text-xs" data-testid="provider-voice-current" aria-live="polite">
          {voice ? (
            <>
              <span className="font-medium">{voice.label}</span> <span className="text-muted-foreground">{`· ${VOICE_PROVIDER_LABELS[voice.provider]}`}</span>
            </>
          ) : (
            <span className="text-muted-foreground">{VOICE_COPY.none}</span>
          )}
        </p>
      </div>
      <p id={ids.explain} className="text-[11px] text-muted-foreground">{VOICE_COPY.explain}</p>
      <form
        className="flex flex-wrap items-start gap-2"
        aria-labelledby={ids.heading}
        aria-describedby={ids.explain}
        aria-busy={busy || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onSave();
        }}
      >
        <div className="space-y-1">
          <label htmlFor={ids.choice} className="block text-xs font-medium">{VOICE_COPY.choose}</label>
          <NativeSelect id={ids.choice} size="sm" value={draft.choice} onChange={(event) => onDraft({ ...draft, choice: event.target.value })}>
            {STOCK_VOICES.map((entry) => (
              <NativeSelectOption key={entry.id} value={entry.id}>{`${entry.label} (${VOICE_PROVIDER_LABELS[entry.provider]})`}</NativeSelectOption>
            ))}
            <NativeSelectOption value={OTHER_VOICE}>{VOICE_COPY.other}</NativeSelectOption>
          </NativeSelect>
        </div>
        {other ? (
          <>
            <div className="w-72 max-w-full space-y-1">
              <label htmlFor={ids.id} className="block text-xs font-medium">{VOICE_COPY.idLabel}</label>
              <Input
                id={ids.id}
                value={draft.id}
                onChange={(event) => onDraft({ ...draft, id: event.target.value })}
                className="h-7 font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                placeholder="933563129e564b19a115bedd57b7406a"
                {...fieldProps(idError, ids.idError)}
              />
              {idError ? <p id={ids.idError} role="alert" className="text-xs text-destructive">{idError}</p> : null}
            </div>
            <div className="w-40 space-y-1">
              <label htmlFor={ids.label} className="block text-xs font-medium">{VOICE_COPY.nameLabel}</label>
              <Input
                id={ids.label}
                value={draft.label}
                onChange={(event) => onDraft({ ...draft, label: event.target.value })}
                className="h-7 text-xs"
                autoComplete="off"
                maxLength={60}
                placeholder="Sarah"
                {...fieldProps(labelError, ids.labelError)}
              />
              {labelError ? <p id={ids.labelError} role="alert" className="text-xs text-destructive">{labelError}</p> : null}
            </div>
          </>
        ) : null}
        <div className="flex gap-2 self-end">
          <Button type="submit" size="sm" aria-disabled={busy || undefined} className="aria-disabled:opacity-50">{VOICE_COPY.save}</Button>
          <Button type="button" size="sm" variant="outline" aria-disabled={busy || !voice || undefined} className="aria-disabled:opacity-50" onClick={() => voice && !busy && onClear()}>
            {VOICE_COPY.clear}
          </Button>
        </div>
      </form>
      {error.conflict ? (
        <div id={ids.error} role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <span>This character changed since the page loaded it. Load the latest version, then choose the voice again.</span>
          <Button type="button" size="sm" variant="outline" onClick={onReload}>{VOICE_COPY.reload}</Button>
        </div>
      ) : general ? (
        <p id={ids.error} role="alert" className="text-xs text-destructive">{general}</p>
      ) : null}
    </section>
  );
}
