/**
 * The 9:16 assembly plans the golden fixture (`tests/fixtures/assembly/plans-9x16.json`) was
 * recorded from, before 16:9 output existed. The format test rebuilds them and compares every
 * filter graph, argument list, and summary byte for byte, so vertical output never changes.
 */
import { planCutaways } from "@/server/assembly/cutaway";
import { planAssembly } from "@/server/assembly/graph";

const FONT = "/fonts/caption.ttf";

type Golden = { args: string[]; filterGraph: string; summary: string };

export function goldenPlans(): Record<string, Golden> {
  const pick = ({ args, filterGraph, summary }: Golden): Golden => ({ args, filterGraph, summary });
  return {
    mixed: pick(
      planAssembly(
        [
          { source: "video", path: "a.mp4", hasAudio: true, frames: 48, caption: "Fits the cup holder.", width: 1088, height: 1904, speech: true },
          { source: "video", path: "b.mp4", hasAudio: false, frames: 36, caption: "Warm by noon: 100% true", width: 160, height: 90, voice: { path: "b.wav", durationSeconds: 1.9 } },
          { source: "still", path: "c.png", hasAudio: false, frames: 24, caption: "", width: 720, height: 1280 },
          { source: "video", path: "d.mp4", hasAudio: true, frames: 60, caption: "Keeps drinks cold twenty four hours", voice: { path: "d.wav", durationSeconds: 1 } },
        ],
        { mute: false, fontPath: FONT, output: "out.mp4" },
      ),
    ),
    muted: pick(
      planAssembly(
        [
          { source: "video", path: "a.mp4", hasAudio: true, frames: 48, caption: "One.", width: 720, height: 1280 },
          { source: "still", path: "b.png", hasAudio: false, frames: 24, caption: "Two.", width: 1080, height: 1350 },
        ],
        { mute: true, fontPath: FONT, output: "out.mp4" },
      ),
    ),
    uncaptioned: pick(planAssembly([{ source: "video", path: "a.mp4", hasAudio: true, frames: 96, caption: "Ignored without a font." }], { mute: false, output: "out.mp4" })),
    cutaways: pick(
      planCutaways(
        { path: "take.mp4", frames: 192, width: 720, height: 1280, audio: "copy" },
        [
          { beatIndex: 4, source: "still", path: "b.png", width: 90, height: 160, startFrame: 154, endFrame: 192 },
          { beatIndex: 2, source: "video", path: "a.mp4", width: 720, height: 1280, startFrame: 53, endFrame: 103 },
        ],
        [{ start: 0.3, end: 2.2, text: "Fits the cup holder." }],
        { fontPath: FONT, output: "out.mp4" },
      ),
    ),
  };
}
