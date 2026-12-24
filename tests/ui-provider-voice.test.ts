/**
 * D21: a Library character's hosted voice in the UI. The control shows the voice that is set (by
 * name, with Fish Audio as its provider) or a line that none is; it offers the stock Fish voices and
 * "Another Fish voice" with an id and a name; Set and Clear send `set_character_voice` and nothing
 * else (no proposal, no estimate); the server's refusal sentence lands at the field it names; a
 * conflict offers the latest version; and the assistant's call gets a toast on the Assets panel.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import type { ProviderVoice } from "@creator-lab/core/domain/library";
import { ProviderVoiceControl, ProviderVoiceView, type ProviderVoiceViewProps } from "@/components/references/provider-voice";
import { ApiError, isProposal } from "@/lib/client/api";
import { toolToastFor } from "@/lib/client/tool-toasts";
import type { ToastProject } from "@/lib/client/job-toasts";
import type { CharacterItem } from "@/lib/client/types";
import {
  NO_VOICE_ERROR,
  OTHER_VOICE,
  STOCK_VOICES,
  VOICE_COPY,
  describeVoice,
  initialVoiceDraft,
  setCharacterVoice,
  voiceError,
  voiceFromDraft,
  voiceRequest,
} from "@/lib/client/voices";
import { callTool as callServerTool, type ToolContext } from "@/server/tools";
import { appPlugins } from "@/plugins/panels";

const AVERY = randomUUID();
const PROJECT = randomUUID();
const SARAH = STOCK_VOICES.find((voice) => voice.label === "Sarah")!;
const PASTED: ProviderVoice = { provider: "fishaudio", id: "avery_lane-demo-01", label: "Avery (warm)" };

function avery(providerVoice: ProviderVoice | null, revision = 3): CharacterItem {
  return {
    id: AVERY,
    kind: "character",
    revision,
    bible: { name: "Avery Lane", references: { faceAssetId: null, bodyAssetId: null, wardrobeAssetIds: [], voiceAssetId: null, providerVoice } },
  } as unknown as CharacterItem;
}

const render = (voice: ProviderVoice | null) => renderToStaticMarkup(createElement(ProviderVoiceControl, { character: avery(voice), projectId: PROJECT, onSaved: () => undefined }));

function view(props: Partial<ProviderVoiceViewProps>): string {
  const noop = () => undefined;
  return renderToStaticMarkup(
    createElement(ProviderVoiceView, { voice: null, draft: initialVoiceDraft(null), error: NO_VOICE_ERROR, busy: false, onDraft: noop, onSave: noop, onClear: noop, onReload: noop, ...props }),
  );
}

/** The sentence the server sends for a bad id, from the tool's own input schema (it refuses before running). */
async function serverRefusal(voice: unknown): Promise<string> {
  const result = await callServerTool({} as ToolContext, "set_character_voice", { characterId: AVERY, voice });
  assert.equal(result.ok, false);
  return result.ok ? "" : result.failure.message;
}

describe("the stock voices", () => {
  test("the client's list is the recipes package's FISH_STOCK_VOICES, without bundling the package", () => {
    assert.deepEqual(STOCK_VOICES.map((voice) => ({ ...voice })), FISH_STOCK_VOICES.map((voice) => ({ ...voice })));
  });
});

describe("the voice control's states", () => {
  test("no voice: a plain line, the stock voices to choose from, and Clear disabled", () => {
    const html = render(null);
    assert.match(html, new RegExp(VOICE_COPY.heading));
    assert.match(html, /No hosted voice set\./);
    for (const voice of STOCK_VOICES) assert.match(html, new RegExp(`<option[^>]*value="${voice.id}"[^>]*>${voice.label} \\(Fish Audio\\)</option>`));
    assert.match(html, /<option[^>]*value="other">Another Fish voice<\/option>/);
    assert.match(html, /<button[^>]*aria-disabled="true"[^>]*>Clear<\/button>/);
    assert.doesNotMatch(html, /Fish voice id/, "the id field shows only for another voice");
    assert.match(html, /Lines are read in this voice\. Choosing one spends nothing\./);
    assert.match(html, /The voice sample is a different thing/);
    assert.doesNotMatch(html, /credit|estimate|\$/i, "choosing a voice shows no cost");
  });

  test("a stock voice: its name and provider, chosen in the list, Clear enabled", () => {
    const html = render(SARAH);
    assert.match(html, /<span class="font-medium">Sarah<\/span> <span[^>]*>· Fish Audio<\/span>/);
    assert.match(html, new RegExp(`<option[^>]*value="${SARAH.id}" selected="">`));
    assert.match(html, /<button(?![^>]*(?:aria-disabled="|\sdisabled=))[^>]*type="button"[^>]*>Clear<\/button>/);
    assert.equal(describeVoice(SARAH), "Sarah (Fish Audio)");
  });

  test("a pasted voice: its name, Another Fish voice chosen, the id and name filled in", () => {
    const html = render(PASTED);
    assert.match(html, /<span class="font-medium">Avery \(warm\)<\/span>/);
    assert.match(html, /<option[^>]*value="other" selected="">Another Fish voice<\/option>/);
    assert.match(html, /<label for="[^"]+"[^>]*>Fish voice id<\/label>/);
    assert.match(html, /value="avery_lane-demo-01"/);
    assert.match(html, /<label for="[^"]+"[^>]*>Name<\/label>/);
    assert.match(html, /value="Avery \(warm\)"/);
  });

  test("every control has a visible label tied to it", () => {
    const html = view({ draft: { choice: OTHER_VOICE, id: "", label: "" } });
    for (const label of [VOICE_COPY.choose, VOICE_COPY.idLabel, VOICE_COPY.nameLabel]) {
      const id = new RegExp(`<label for="([^"]+)"[^>]*>${label}</label>`).exec(html)?.[1];
      assert.ok(id, `a label for ${label}`);
      assert.match(html, new RegExp(`id="${id}"`), `${label} labels a control`);
    }
  });
});

describe("what choosing sends", () => {
  type Call = { url: string; method: string; body: unknown };
  async function withFetch(respond: () => Response, work: (calls: Call[]) => Promise<void>): Promise<void> {
    const original = globalThis.fetch;
    const calls: Call[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return respond();
    }) as typeof fetch;
    try {
      await work(calls);
    } finally {
      globalThis.fetch = original;
    }
  }

  test("a stock voice, a pasted voice, and Clear each send set_character_voice with the revision seen, on the project's route", async () => {
    const character = { character: avery(SARAH, 4) };
    await withFetch(() => Response.json(character), async (calls) => {
      const output = await setCharacterVoice(AVERY, 3, voiceFromDraft(initialVoiceDraft(null)), PROJECT);
      await setCharacterVoice(AVERY, 3, voiceFromDraft({ choice: OTHER_VOICE, id: "  avery_lane-demo-01 ", label: " Avery (warm) " }), PROJECT);
      await setCharacterVoice(AVERY, 3, null, PROJECT);
      await setCharacterVoice(AVERY, 5, null);
      assert.deepEqual(calls, [
        { url: `/api/projects/${PROJECT}/tools/set_character_voice`, method: "POST", body: { characterId: AVERY, voice: { ...STOCK_VOICES[0] }, revision: 3 } },
        { url: `/api/projects/${PROJECT}/tools/set_character_voice`, method: "POST", body: { characterId: AVERY, voice: PASTED, revision: 3 } },
        { url: `/api/projects/${PROJECT}/tools/set_character_voice`, method: "POST", body: { characterId: AVERY, voice: null, revision: 3 } },
        { url: "/api/tools/set_character_voice", method: "POST", body: { characterId: AVERY, voice: null, revision: 5 } },
      ]);
      assert.equal(isProposal(output), false, "the answer is the character, not a proposal to gate");
    });
  });

  test("choosing a stock voice ignores a half-typed pasted id", () => {
    assert.deepEqual(voiceFromDraft({ choice: SARAH.id, id: "junk", label: "junk" }), SARAH);
    assert.deepEqual(voiceRequest(AVERY, undefined, null), { characterId: AVERY, voice: null });
  });

  test("a refused id comes back as an ApiError carrying the server's sentence", async () => {
    const message = await serverRefusal({ ...PASTED, id: "not an id" });
    await withFetch(() => Response.json({ error: message }, { status: 400 }), async () => {
      await assert.rejects(setCharacterVoice(AVERY, 3, { ...PASTED, id: "not an id" }, PROJECT), (error: unknown) => error instanceof ApiError && error.status === 400 && error.message === message);
    });
  });
});

describe("refusals at their field", () => {
  test("a bad id: the server's sentence, without marks or path, at the id field", async () => {
    const error = voiceError(await serverRefusal({ ...PASTED, id: "not an id" }), 400);
    assert.match(error.id ?? "", /^A voice id is 1 to 64 letters, digits, underscores, or hyphens, with no spaces/);
    assert.equal(error.label, null);
    assert.equal(error.general, null);
    const html = view({ draft: { choice: OTHER_VOICE, id: "not an id", label: "Avery" }, error });
    const field = /<input[^>]*value="not an id"[^>]*>/.exec(html)?.[0] ?? "";
    assert.match(field, /aria-invalid="true"/);
    const describedBy = /aria-describedby="([^"]+)"/.exec(field)?.[1];
    assert.ok(describedBy);
    assert.match(html, new RegExp(`<p id="${describedBy}" role="alert"[^>]*>A voice id is 1 to 64`), "the sentence is announced and tied to the field");
    assert.doesNotMatch(html, /✖|→ at/);
  });

  test("a missing name lands at the name field", async () => {
    const error = voiceError(await serverRefusal({ ...PASTED, label: "  " }), 400);
    assert.equal(error.label, "Give the voice a name, such as Sarah.");
    const html = view({ draft: { choice: OTHER_VOICE, id: PASTED.id, label: "  " }, error });
    assert.match(html, /<input[^>]*aria-invalid="true"[^>]*aria-describedby="[^"]+-label-error"[^>]*value="  "/);
  });

  test("a conflict asks for the latest version with a button", () => {
    const error = voiceError("The character changed since you last read it. Read it again before saving.", 409);
    assert.equal(error.conflict, true);
    const html = view({ voice: SARAH, draft: initialVoiceDraft(SARAH), error });
    assert.match(html, /role="alert"[^>]*>.*Load the latest version, then choose the voice again\./);
    assert.match(html, /<button[^>]*>Load the latest version<\/button>/);
  });

  test("any other refusal shows with the control", () => {
    const html = view({ error: voiceError("This Library item could not be found.", 404) });
    assert.match(html, /<p id="[^"]+" role="alert"[^>]*>This Library item could not be found\.<\/p>/);
  });
});

describe("the assistant's call", () => {
  function project(contentTypeId: string): ToastProject {
    return {
      view: { contents: [], pieces: [], characters: [{ item: { id: AVERY, bible: { name: "Avery Lane" } } }], products: [], scripts: [], assets: [] },
      contentTypeId,
      registry: appPlugins,
    } as unknown as ToastProject;
  }

  test("set and clear get a toast that names the voice and goes to Assets", () => {
    for (const type of ["ad", "video"]) {
      const set = toolToastFor("set_character_voice", { characterId: AVERY, voice: SARAH }, { character: avery(SARAH) }, project(type), "turn-1");
      assert.equal(set?.title, "Avery Lane's voice set to Sarah (Fish Audio)");
      assert.equal(set?.destination?.panelTitle, "Assets");
      assert.equal(set?.tone, "ok");
      const cleared = toolToastFor("set_character_voice", { characterId: AVERY, voice: null }, { character: avery(null) }, project(type), "turn-2");
      assert.equal(cleared?.title, "Avery Lane's voice cleared");
    }
  });
});
