/**
 * What the proposal card's recipe selector lists (`recipe_options`): recipes available on the
 * configured backends for a capability, reference count, aspect ratio, and voice sample or hosted
 * voice, or for the
 * job behind a candidate.
 * @packageDocumentation
 */
import { z } from "zod";
import { AspectRatioSchema } from "@creator-lab/core/catalog";
import { CapabilitySchema } from "@creator-lab/core/domain/capability";
import { IdSchema } from "@creator-lab/core/domain/common";
import { callTool } from "@/server/tools";
import { parseId, parseQuery, route, toolContextFor, toolResponse, withStore } from "@/app/api/_lib/server";

export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  capability: CapabilitySchema.optional(),
  references: z.coerce.number().int().min(0).max(16).optional(),
  aspectRatio: AspectRatioSchema.optional(),
  assetId: IdSchema.optional(),
  voiceAssetId: IdSchema.optional(),
  refTextGiven: z.literal("1").transform(() => true).optional(),
  /** The hosted voice a voice-over is read in (the proposal's slots.voiceId); the tool checks it. */
  voiceId: z.string().trim().min(1).max(200).optional(),
});

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return route(async () => {
    const projectId = parseId((await params).id);
    const query = parseQuery(request, QuerySchema);
    return withStore(async (store) => toolResponse(await callTool(toolContextFor(store), "recipe_options", { projectId, ...query })));
  });
}
