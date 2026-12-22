/**
 * The offline pre-flight's fakes, shared by the Ad's (A50) and an episode's (A53) runs: a fake Comfy
 * client that records each submitted graph and its uploads and answers with exactly the frames the
 * graph asks for (each frame its own grey, so a frame is told by its pixels), speech-like MP3 as Fish
 * answers, and the frame tools that read a handover off the picture. Nothing here reaches a network.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { afterEach } from "node:test";
import { promisify } from "node:util";
import sharp from "sharp";
import type { WorkflowRecipe } from "@creator-lab/core/catalog";
import { ffmpegPath } from "@creator-lab/executors/media";
import type { CloudJobHandle, WorkflowClient, WorkflowHandle } from "@creator-lab/executors/workflow";

const run = promisify(execFile);

const cleanups: (() => unknown)[] = [];
/** Runs `cleanup` after the current test (each folder, each temporary store). */
export function afterTest(cleanup: () => unknown): void {
  cleanups.push(cleanup);
}
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

export async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "acl-preflight-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Speech-like MP3 at 44.1 kHz, as Fish answers: bursts of harmonics with silences between the lines. */
export async function fishAnswer(path: string, bursts: number[], gaps: number[]): Promise<Uint8Array> {
  const spans: string[] = [];
  let at = 0;
  bursts.forEach((burst, index) => {
    spans.push(`between(t,${at.toFixed(3)},${(at + burst).toFixed(3)})`);
    at += burst + (gaps[index] ?? 0);
  });
  const voice = "(sin(2*PI*180*t)+0.5*sin(2*PI*360*t)+0.3*sin(2*PI*720*t))*(0.6+0.4*sin(2*PI*4*t))";
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc='0.2*(${spans.join("+")})*${voice}':s=44100:d=${at.toFixed(3)}`, "-ac", "1", "-c:a", "libmp3lame", "-b:a", "192k", path]);
  return new Uint8Array(await readFile(path));
}

/** What the fake Comfy client saw of one submission. */
export interface Sent {
  cloudId: string;
  key: string;
  apiKey: string | undefined;
  graph: Record<string, { inputs: Record<string, unknown> }>;
  /** The files uploaded for it, kept (the executor removes its scratch copies after submit). */
  uploads: { path: string; kept: string; ext: string; bytes: number }[];
}

/** A slot's first binding (a slot may write several node inputs). */
export function one<T>(binding: T | T[]): T {
  return Array.isArray(binding) ? binding[0] : binding;
}

/** A fake Comfy client: records the graph and the uploads, and answers each job with an H.264 clip of exactly the frames the graph asks for. */
export class FakeComfy implements WorkflowClient {
  sent: Sent[] = [];
  private pending: { path: string }[] = [];
  private byId = new Map<string, Sent>();

  constructor(
    private readonly recipe: WorkflowRecipe,
    private readonly keep: string,
  ) {}

  workflows = {
    fromJson: (graph: Record<string, unknown>): WorkflowHandle => ({
      json: graph,
      setInput(nodeId: string, field: string, value: unknown) {
        (graph[nodeId] as { inputs: Record<string, unknown> }).inputs[field] = value;
      },
    }),
  };

  assets = {
    fromFile: (path: string) => {
      this.pending.push({ path });
      return { upload: path };
    },
  };

  async submit(workflow: WorkflowHandle, options: { idempotencyKey: string; apiKey?: string }): Promise<CloudJobHandle> {
    const cloudId = `cloud-${this.sent.length + 1}`;
    const uploads: Sent["uploads"] = [];
    // The SDK uploads during submit, while the executor's fitted copies still exist.
    for (const { path } of this.pending.splice(0)) {
      const kept = join(this.keep, `${cloudId}-${basename(path)}`);
      await copyFile(path, kept);
      uploads.push({ path, kept, ext: extname(path).toLowerCase(), bytes: (await stat(path)).size });
    }
    const sent: Sent = { cloudId, key: options.idempotencyKey, apiKey: options.apiKey, graph: structuredClone(workflow.json) as Sent["graph"], uploads };
    this.sent.push(sent);
    this.byId.set(cloudId, sent);
    return this.handle(cloudId, "queued");
  }

  jobs = { get: async (id: string): Promise<CloudJobHandle> => this.handle(id, "succeeded") };

  /** A slot's value in a submitted graph. */
  slot(sent: Sent, name: string): unknown {
    const binding = one(this.recipe.sidecar.slots[name]);
    return sent.graph[binding.node].inputs[binding.input];
  }

  private handle(id: string, status: string): CloudJobHandle {
    const sent = this.byId.get(id)!;
    const fps = this.recipe.sidecar.limits.fps!;
    return {
      id,
      status,
      error: null,
      queuePosition: null,
      metrics: undefined,
      getOutputs: (nodeId: string) =>
        status === "succeeded" && nodeId === this.recipe.sidecar.outputNode
          ? [
              {
                type: "output",
                contentType: "video/mp4",
                toFile: async (path: string) => {
                  const frames = Number(this.slot(sent, "length"));
                  const width = Number(this.slot(sent, "width"));
                  const height = Number(this.slot(sent, "height"));
                  // Every frame is one grey, three levels from the next (repeating every 53 frames), so a frame
                  // is told by its pixels: the handover frame, and where a segment sits in a stitch.
                  const frameGrey = `color=c=gray:size=16x16:rate=${fps},geq=lum='60+mod(N*3,159)':cb=128:cr=128,scale=${width}:${height}:flags=neighbor`;
                  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", frameGrey, "-frames:v", String(frames), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-f", "mp4", path]);
                  return path;
                },
              },
            ]
          : [],
      cancel: async () => undefined,
    };
  }
}

/** The mean absolute difference of two images' pixels, 0 to 255. */
export async function pixelDistance(a: string, b: string): Promise<number> {
  const [x, y] = await Promise.all([a, b].map((path) => sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  assert.equal(x.info.width, y.info.width);
  assert.equal(x.info.height, y.info.height);
  let sum = 0;
  for (let index = 0; index < x.data.length; index++) sum += Math.abs(x.data[index] - y.data[index]);
  return sum / x.data.length;
}

export async function frameOf(video: string, index: number, out: string): Promise<string> {
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-i", video, "-vf", `select=eq(n\\,${index})`, "-sws_flags", "accurate_rnd+full_chroma_int", "-fps_mode", "passthrough", "-frames:v", "1", "-update", "1", "-f", "image2", "-c:v", "png", out]);
  return out;
}
