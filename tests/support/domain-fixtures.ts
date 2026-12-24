/**
 * Test fixtures built on the invented example persona and product from docs/PRODUCT.md.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssetKind, AssetMime } from "@creator-lab/core/domain/asset";
import type { CharacterBibleFields, ProductFields } from "@creator-lab/core/domain/library";
import { createJob, advanceJob, type GenerationTarget, type Job, type JobInput } from "@creator-lab/core/domain/job";
import { MOCK_RECIPES } from "@creator-lab/recipes/defaults";

// The mock recipes are hidden from real installs; the test suite opts in.
process.env.MOCK_RECIPES = "1";
import { createProject, type Project } from "@creator-lab/core/domain/project";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { commitJobOutputs } from "@/server/media/commit";
import { type Store, openStore } from "@/server/store";

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "creator-lab-"));
}

/** Opens a store in a fresh temporary directory; `cleanup` closes it and removes the directory. */
export function tempStore(): { store: Store; dir: string; cleanup: () => void } {
  const dir = tempDir();
  const store = openStore(dir);
  return {
    store,
    dir,
    cleanup: () => {
      try {
        store.close();
      } catch {
        // Already closed by the test.
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function clock(start = 1_760_000_000_000): () => number {
  let time = start;
  return () => {
    time += 1000;
    return time;
  };
}

export function averyBible(): CharacterBibleFields {
  return {
    name: "Avery Lane",
    ageRange: "early 30s",
    look: {
      face: "Warm oval face with light freckles across the nose",
      hair: "Dark shoulder-length hair, usually tied back",
      skin: "Light olive with natural texture",
      eyes: "Hazel",
      distinguishingDetails: "Small silver hoop earrings",
    },
    build: "Average height, athletic and relaxed",
    wardrobeDefaults: ["Oatmeal knit sweater and jeans", "Olive utility jacket over a white tee"],
    voice: {
      style: "Speaks like a friend recommending something, never hype",
      pace: "Unhurried with natural pauses",
      phrasesUsed: ["Honestly", "I checked"],
      phrasesAvoided: ["You won't believe"],
    },
    vibe: ["warm", "direct", "grounded"],
    backstory: "Commutes forty minutes each way and lives out of her car on busy days. Tries things before she talks about them.",
    boundaries: ["No claims about health outcomes", "No competitor names"],
    visualCore:
      "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings.",
  };
}

/** The invented second character (docs/PRODUCT.md): Avery's neighbor across the hall in "The Spare Key". */
export function jonahBible(): CharacterBibleFields {
  return {
    name: "Jonah Pike",
    ageRange: "late 30s",
    look: {
      face: "Long face with a trimmed brown beard",
      hair: "Short brown hair",
      skin: "Fair with a light tan",
      eyes: "Gray",
      distinguishingDetails: "A faded green field jacket",
    },
    build: "Tall and lanky, leans on door frames",
    wardrobeDefaults: ["Faded green field jacket over a gray henley"],
    voice: {
      style: "Dry and unhurried, says less than he knows",
      pace: "Slow, with long pauses",
      phrasesUsed: ["Not mine"],
      phrasesAvoided: [],
    },
    vibe: ["dry", "unhurried", "watchful"],
    backstory: "Lives across the hall from Avery. Keeps to himself and notices everything.",
    boundaries: [],
    visualCore: "Jonah Pike, a man in his late 30s with a long face, a trimmed brown beard, short brown hair, gray eyes, and a faded green field jacket.",
  };
}

/** How the invented Ridgeline bottle looks; image prompts use this, never the name. */
export const RIDGELINE_APPEARANCE = "a matte dark green 32 oz insulated steel bottle with a black screw cap";

/** The invented Ridgeline product card from docs/PRODUCT.md. */
export function ridgelineProduct(imageAssetIds: string[] = []): ProductFields {
  return {
    name: "Ridgeline 32 oz insulated bottle",
    appearance: RIDGELINE_APPEARANCE,
    link: "https://example.com/ridgeline",
    allowedClaims: ["Keeps drinks cold 24 hours", "Fits a car cup holder", "Dishwasher safe"],
    imageAssetIds,
  };
}

export function ridgelineBeats(): BeatInput[] {
  return [
    {
      type: "talking",
      purpose: "hook",
      spokenLine: "I stopped buying bottled water the day this fit my cup holder.",
      onScreenText: "Fits the cup holder.",
      visual: "Avery in the driver's seat holding the Ridgeline bottle, morning light.",
      setting: "a car interior",
      productVisible: true,
    },
    {
      type: "broll",
      purpose: "problem",
      onScreenText: "Warm by noon.",
      visual: "Hands pulling a warm plastic bottle from a hot car console.",
      setting: "a car interior",
    },
    {
      type: "talking",
      purpose: "proof",
      spokenLine: "Twenty-four hours later it was still cold. I checked.",
      onScreenText: "Cold 24 hours.",
      visual: "Avery at a kitchen counter, bottle open, condensation.",
      setting: "a bright kitchen counter by a window",
      productVisible: true,
    },
    {
      type: "broll",
      purpose: "proof",
      onScreenText: "Dishwasher safe.",
      visual: "The bottle going into a dishwasher rack.",
      setting: "a bright kitchen counter by a window",
      productVisible: true,
    },
  ];
}

export function seedProject(store: Store, now: () => number, name = "Bottle launch, October"): Project {
  return store.projects.create(createProject({ name }, randomUUID(), now()));
}

const MIME_FOR: Record<AssetKind, AssetMime> = {
  image: "image/png",
  sheet: "image/png",
  storyboard: "image/svg+xml",
  video: "video/mp4",
  export: "video/mp4",
  audio: "audio/flac",
  transcript: "application/json",
};

/**
 * Runs a fake job through the real state machine and atomic commit, producing `count` outputs.
 * Bytes are placeholders; nothing here decodes them.
 */
export async function generateAssets(
  store: Store,
  now: () => number,
  options: {
    projectId: string;
    target?: GenerationTarget;
    kind?: AssetKind;
    count?: number;
    inputs?: JobInput[];
    /** For a video: whether it has a sound track (default true; false is a silent clip). */
    hasAudio?: boolean;
  },
): Promise<{ job: Job; assetIds: string[] }> {
  const kind = options.kind ?? "image";
  const count = options.count ?? 1;
  const capability = kind === "video" || kind === "storyboard" ? "image_to_video" : kind === "audio" ? "text_to_speech" : options.inputs?.length ? "image_edit" : "text_to_image";
  const created = createJob(
    {
      id: randomUUID(),
      requestId: randomUUID(),
      projectId: options.projectId,
      // The project's owner, as a real run's job is (A36: a reference is checked against its owner).
      ownerId: store.projects.get(options.projectId)?.ownerId,
      request: {
        recipe: MOCK_RECIPES.find((recipe) => recipe.capability === capability)!,
        input: { prompt: "Avery Lane portrait", images: [] },
        inputs: options.inputs ?? [],
        target: options.target ?? { kind: "loose" },
      },
    },
    now(),
  );
  let job = store.jobs.add(created).job;
  for (const status of ["submitting", "running", "retrieving"] as const) {
    const next = advanceJob(job, { status, providerRef: "mock-ref" }, now());
    if (!store.jobs.transition(job, next)) throw new Error("transition lost");
    job = next;
  }
  const outputs = Array.from({ length: count }, (_, index) => ({
    bytes: new TextEncoder().encode(`${kind}-${job.id}-${index}`),
    mime: MIME_FOR[kind],
    kind,
    width: kind === "audio" ? 0 : 1080,
    height: kind === "audio" ? 0 : 1920,
    audio: kind === "audio" ? { durationSeconds: 3.2, codec: "flac" } : undefined,
    video:
      kind === "video" || kind === "export"
        ? {
            durationSeconds: 5,
            frameRate: 24,
            frameCount: 121,
            hasAudio: options.hasAudio ?? true,
            posterPng: new TextEncoder().encode(`poster-${index}`),
          }
        : undefined,
  }));
  const result = await commitJobOutputs(store, job, outputs, { now: now(), newId: randomUUID });
  return { job: result.job, assetIds: result.assets.map((asset) => asset.id) };
}
