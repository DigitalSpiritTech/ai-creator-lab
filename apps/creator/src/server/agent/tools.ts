/**
 * The tools the assistant is offered: the A4 roster with descriptions written for the model (what
 * the tool does, when to call it, one short example). Names and input schemas come unchanged from
 * the registry; internal tools such as `submit_proposal` are never offered.
 * @packageDocumentation
 */
import type { Tool as AnthropicTool } from "@anthropic-ai/sdk/resources/messages";
import { MAX_BEATS, MAX_SECONDS } from "@creator-lab/core/domain/content";
import { READ_THEN_CLIP } from "@creator-lab/content-microdrama/assistant";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { AGENT_TOOLS, agentToolsFor, toolsToJsonSchema } from "@/server/tools";

const PROPOSAL_NOTE = "Returns a proposal (recipe, prompt, references, count, estimated cost); nothing is generated until the user approves it on the card.";

/** Model-facing descriptions, keyed by tool name. Every roster tool has one. */
export const AGENT_TOOL_DESCRIPTIONS: Record<string, string> = {
  get_project_state: [
    "Read the whole project: brief, linked character with this project's wardrobe and sheet, product card, scripts, the ad's shots, active assets, and running jobs.",
    "The system prompt already carries a summary; call this when you need exact ids or details it leaves out.",
    'Example: the user says "use the second one" and you need the candidate asset ids.',
  ].join(" "),
  save_brief: [
    "Save the project brief: productSummary (what is sold), audience (who buys it), platforms (where it runs), tone. Replaces the previous brief.",
    "Use the user's own words. Call as soon as you have all four, offering defaults for any the user skipped.",
    'Example: "Ridgeline bottle for commuters on TikTok, warm" gives all four fields.',
  ].join(" "),
  save_character_bible: [
    "Create a Library character from a bible, or revise one (pass characterId and its revision). visualCore is one dense sentence under 60 words that starts every image prompt.",
    "With projectId the character is linked to this project; with wardrobe, that outfit is recorded for the project's reference sheet.",
    "To reuse a Library character in this project, pass its characterId, projectId, and its bible copied exactly; never change identity fields unless the user asked.",
    'Example: after the user confirms the bible draft, save it with projectId and the wardrobe they picked.',
  ].join(" "),
  propose_candidates: [
    `Propose a generation from your own prompt, sent to the model as written (it is not rewritten when the recipe changes). ${PROPOSAL_NOTE}`,
    "Use it only for manual or one-off generations the step tools do not cover; the face lock, body reference, sheet, product photos, stills, and clips have their own tools, which write the prompt in each model's style.",
    'Example: the user asks for a loose square image of the bottle on a gym bench for a social post.',
  ].join(" "),
  select_reference: [
    "Lock a character's face or body reference to the candidate the user picked, bump the bible version, and archive the other candidates for that slot. The face must be locked before the body. Slot voice sets the uploaded recording voice-overs are cloned from (archiveSiblings false).",
    'Example: the user says "the second face, that\'s her", so pass slot face and that asset id.',
  ].join(" "),
  generate_face_candidates: [
    `Propose the face lock for a linked character from its bible with the standard face prompt (count 4 by default). ${PROPOSAL_NOTE}`,
    "Prefer it over propose_candidates for the face lock; the prompt and target are built for you.",
    "Example: the bible is saved and no face is locked, so call it with the projectId and characterId.",
  ].join(" "),
  generate_body_reference: [
    `Propose full-body candidates for a linked character from its locked face with the standard athleticwear prompt (count 2 by default). ${PROPOSAL_NOTE}`,
    "Prefer it over propose_candidates for the body reference; the prompt, reference, and target are built for you.",
    "Example: the face is locked and no body is, so call it with the projectId and characterId.",
  ].join(" "),
  generate_reference_sheet: [
    `Propose this project's character reference sheet from the locked face and body in the project's wardrobe (pass wardrobe to record it first). ${PROPOSAL_NOTE}`,
    'Example: face and body are locked and the user chose "olive utility jacket over a white tee".',
  ].join(" "),
  generate_product_images: [
    `Propose product photo candidates for a linked product from its appearance line, never its name (count 2 by default; an optional setting says where it stands). ${PROPOSAL_NOTE}`,
    "The user approves one on the product card in the workspace, which adds it to the card's images.",
    'Example: the card has "dark green steel bottle, black cap" as appearance and no photo, so call it with the projectId and productId.',
  ].join(" "),
  save_product: [
    "Create or update (pass productId) the Library product card: name, appearance, link, allowedClaims, imageAssetIds. With projectId it is linked to this project. Only claims saved here may appear in a script.",
    "Always fill appearance (shape, color, material, cap or lid, size cues, no brand text) from what the user said, or ask them one question for it first: stills and clips describe the product by appearance only, never by name.",
    "Save claims in the user's words; never add one they did not give.",
    'Example: "keeps drinks cold 24 hours, fits a cup holder, dishwasher safe" becomes three allowedClaims, and "dark green steel bottle, black cap" becomes the appearance.',
  ].join(" "),
  save_script: [
    "Save a 15 to 30 second script as ordered beats (talking, broll, textcard), or a new version (pass scriptId and baseVersion). Every beat carries the creator's line in spokenLine: said on camera on a talking beat, read as a voice-over on b-roll and text cards. A line holds at most 3 words per second of the beat (2.5 is a natural pace); on-screen text is at most two lines of six words.",
    "mode replace (default) is the whole script; append (scriptId, baseVersion) adds beats after the existing ones; replace_from (scriptId, baseVersion, fromBeat n) replaces beat n onward (none drops them). title is always required; limits apply to the result.",
    "Editing a beat's visual withdraws that beat's approved still and clip; editing a talking beat's line or any beat's length withdraws its clip; editing any line withdraws that beat's voice-over.",
    'Example: the user approves the beat outline, so save it; when they change beat 3\'s line, save a new version.',
  ].join(" "),
  plan_shots: [
    "Create the Ad for a script (one shot per beat), or with contentId bring an existing Ad up to the script's newest version, keeping approvals for unchanged beats.",
    "Example: right after the first script is saved, or after a script revision.",
  ].join(" "),
  compose_still: [
    `Propose start-frame candidates for one beat; the tool writes the prompt from the sheet (or face and body), the product photo, and the beat. ${PROPOSAL_NOTE}`,
    "Example: the Ad exists and beat 1 has no approved still.",
  ].join(" "),
  refine_still: [
    `Propose a text-guided edit of one image that is close but not right; the result lands with the original. ${PROPOSAL_NOTE}`,
    'Example: "the bottle label is blurry" on a still the user otherwise likes.',
  ].join(" "),
  generate_clip: [
    `Propose a clip for one beat from its approved still, at the beat's length; talking beats carry the spoken line for synchronized audio, b-roll is ambient sound only (its voice-over is a separate step). Mode speech lip-syncs a talking beat to its approved voice recording instead (one cloned voice across the ad, 4.8 s at most). ${PROPOSAL_NOTE}`,
    "Example: beat 2's still was just approved.",
  ].join(" "),
  extract_voice_sample: [
    "Set the character's voice sample, which every voice-over is cloned from: the audio of the first approved talking clip (or of clipAssetId). generate_voice_over does this on its own when no sample is set, so call it only when the user wants a different clip's voice. An uploaded recording is set with select_reference, slot voice.",
    'Example: "use the voice from beat 3\'s clip instead".',
  ].join(" "),
  generate_voice_over: [
    `Propose a voice recording: one beat's line (beatIndex), or with read true (and contentId) the read: every line of the Ad in beat order as one recording. The voice: a recipeId you pass, the project's preference, the character's hosted voice (Fish Audio on Comfy Router, with a Comfy key; no sample), then the voice cloned from the character's voice sample. A b-roll or text card beat's recording is mixed over its clip at export, a talking beat's drives generate_clip mode speech, an approved read drives generate_take. If the sample does not suit a cloning recipe, leave recipeId out, repeat the card's reason, offer a refusal's fix. ${PROPOSAL_NOTE}`,
    "Once per b-roll or text card beat with a line; with read true before a recording when the character has a hosted voice.",
    "Example: Avery's hosted voice is Sarah and the user chose the recording, so pass contentId and read true.",
  ].join(" "),
  approve: [
    "Approve the candidate the user chose: a beat's still, clip (needs an approved still), or voice-over (kind still, clip, or voice, with contentId and beatIndex); the Ad's talking recording (kind take, contentId, assetId); the read (kind read, contentId, assetId; refused when a line changed since it was read, so make a new read); or this project's reference sheet. The other candidates are archived. Never to move a step along: only for the candidate the user chose.",
    'Example: "the read sounds right" gives kind read, the contentId, and the read\'s asset id.',
  ].join(" "),
  archive_asset: [
    "Move an asset to the Archive (restorable) with a short reason, or restore it with restore true. Approved references cannot be archived.",
    'Example: the user rejects all four face candidates, so archive each with reason "rejected: too formal".',
  ].join(" "),
  delete_asset_everywhere: [
    "Permanently delete a file and break every reference to it. Only after the user typed an explicit confirmation in this conversation; never as a cleanup step. Prefer archive_asset.",
    'Example: the user says "yes, delete it everywhere" after you listed what breaks.',
  ].join(" "),
  assemble_ad: [
    "Join the approved clips in order into the final 1080 x 1920 MP4 with the on-screen text burned in (captions false to skip, mute true to drop audio) and approved voice-overs mixed over their clips, and save it as an export. Every beat needs an approved clip first; a beat with a line and no approved voice-over exports with ambient sound only.",
    "strategy take_cutaways instead keeps the approved talking recording whole with its own sound and cuts the b-roll clips in at the edit decision list's windows (each window's beat needs an approved clip; talking beats need none); exporting again after an EDL edit regenerates nothing.",
    "Example: all clips are approved and the user asks for the final ad.",
  ].join(" "),
  list_assets: ["List assets, newest first, filtered by project, kind, state, or recipe.", 'Example: the user asks "what did I archive?"'].join(" "),
  list_recipes: [
    "List recipes for a capability with verified, open-weights, cost hint, and whether they can run now.",
    'Example: the user asks for a cheaper or open-weights way to make the stills.',
  ].join(" "),
  link_library_item: [
    "Attach an existing Library character, product, or set to this project without changing it (the bible version stays the same). Use it to reuse a character from an earlier project; its face and body then work as references here.",
    'Example: the user says "use Avery again for this launch", so link Avery\'s itemId to this project.',
  ].join(" "),
  unlink_library_item: [
    "Detach a Library item from this project; the item stays in the Library. Refused while an approved still or clip was made from its images.",
    'Example: the user picked the wrong product for this project and nothing is approved with it yet.',
  ].join(" "),
  archive_library_item: [
    "Archive a Library character, product, or set so it is hidden from new selections, or restore it with restore true. Its assets and links are kept.",
    'Example: the user retires an old product and wants it out of the list.',
  ].join(" "),
  create_set: [
    "Create a Library set (a location) with a name, notes, and reference image asset ids; with projectId it is linked here. Beats whose setting names the set get its image as a location reference in stills.",
    'Example: the user uploads a photo of their kitchen and calls it "bright kitchen counter".',
  ].join(" "),
  set_cut_order: [
    "Set the order the approved clips play in the export: pass every shot id of the ad exactly once. assemble_ad uses this order.",
    'Example: the user wants the product reveal before the problem beat.',
  ].join(" "),
  reset_shots: [
    "Regenerate from here: withdraw the approved still and clip of beat fromBeatIndex and every later beat (candidates stay); then compose new stills for the first one.",
    'Example: the user says "redo everything from beat 3", so reset from beat 3 and propose its stills.',
  ].join(" "),
  list_document_versions: [
    "List every saved version of one document, oldest first: kind brief (subjectId is the project id), bible or product (the Library item id), script (the script id), or edl (the Ad's id). Each version shows who saved it, assistant or user, and current marks the one in use.",
    'Example: the user asks "what did the brief say before I changed it?", so list the brief\'s versions.',
  ].join(" "),
  restore_document_version: [
    "Restore an earlier version of a document as its newest version; later steps read it at once. A restored bible keeps the locked face, body, and voice; a restored script withdraws approvals the way an edit would, so say which beats need new approvals.",
    'Example: the user says "go back to the bible from before the hair change", so list the bible\'s versions and restore that one.',
  ].join(" "),
  set_recipe_preference: [
    "Make one recipe this project's choice for a capability from now on (recipeId null clears it and the Settings default applies again). A recipeId passed on a single tool call still wins. Nothing is generated.",
    "Call list_recipes for the capability first to get the id. Stills with references are image_edit; face locks and product photos from text are text_to_image; clips are image_to_video.",
    'Example: "use Nano Banana for product shots from now on" gives capability image_edit and the Nano Banana Pro edit recipe id.',
  ].join(" "),
  regenerate_with: [
    `Propose the same generation as an existing candidate with another recipe: same shot spec, references, and destination, the prompt rewritten in that model's style, no re-brief. ${PROPOSAL_NOTE}`,
    'Example: the user rejects beat 4\'s still and says "try that one with GPT Image", so pass its assetId and the GPT Image recipe id.',
  ].join(" "),
  start_quick_ad: [
    "Start a Quick Ad from two lines: what is sold (productSummary) and who it is for (audience). Saves the brief, a one-beat four-second talking script, and the Ad in quick mode; nothing is generated.",
    "Then three approvals, each the user's: the frame (compose_still with count 1), the talking clip (generate_clip), the export (assemble_ad). With a Comfy key the frame and clip default to hosted models on Comfy Router, so leave recipeId out unless the user picked a model. Pass spokenLine or onScreenText only when the user gave them.",
    'Example: "quick ad: Ridgeline 32 oz bottle keeps drinks cold 24 hours, for commuters on TikTok" gives productSummary "Ridgeline 32 oz bottle keeps drinks cold 24 hours" and audience "Commuters, on TikTok".',
  ].join(" "),
  generate_take: [
    `Propose the Ad's full talking recording for a recording with cutaways: one continuous clip from the first talking beat's approved still, every line in order (60 s at most). With an approved read it follows the read: speech to video as long as the read, cut at its pauses, the read itself as its sound (LTX 2.5 audio to video by default); a stale read is refused. Without one it carries the video model's own voice (the card says so when the character has a hosted voice), chained in segments when longer than one run and priced as a whole.`,
    "A recipeId naming an image_to_video recipe makes it in the model's own voice even with a read approved: the card says the read is not used, and the read stays approved. Otherwise leave recipeId out unless the user named a model. Approve with kind take.",
    `${PROPOSAL_NOTE} Example: the read is approved and the user chose one continuous delivery.`,
  ].join(" "),
  transcribe_take: [
    `Propose a transcription of the approved talking recording with word timestamps, so the beats can be placed on it; then save_edl drafts the edit decision list. Leave recipeId out. When no transcription recipe can run it is refused with what each is waiting for: say so, do not call it again, and offer the clip-per-beat build. ${PROPOSAL_NOTE}`,
    "Example: the recording is approved and not transcribed yet.",
  ].join(" "),
  save_edl: [
    "Draft the Ad's edit decision list from the recording's transcript (draft true, or the first save), or save edited windows ({ beatIndex, start, end } in seconds on the recording, b-roll and text card beats only) and captions ({ start, end, text }). Each save is a new version; nothing is generated. The user reviews it in the Documents tab (the edit list). Each beat in a window needs an approved clip, then assemble_ad with strategy take_cutaways.",
    'Example: the user says "start the dishwasher shot two seconds later", so save the windows with that window moved by 2 s and export again.',
  ].join(" "),
  derive_short: [
    "Make a vertical Short (9:16, at most 12 beats and 60 s) in this project from beats of a horizontal Video: sourceContentId is the Video, picks are { beatIndex, path, focusX? } in the Short's order. Nothing is generated by deriving.",
    "path reframe crops the Video's approved clip to 9:16 at export (free, softer on small sources); upscale crops it and proposes a video upscale to 1080 x 1920 (credits, keeps the performance and voice); regenerate needs only the approved still and recomposes a new vertical frame and clip (credits). Without focusX the crop centers on the subject found in the still.",
    'Example: the user agrees to "the hook as an upscale, beat 9 reframed, beat 14 regenerated", so pass those three picks and a title.',
  ].join(" "),
  set_reframe: [
    "Move the 9:16 crop of a reframed beat in a Short: contentId is the Short, focusX from 0 (left edge) to 1 (right edge), 0.5 the center. Also sets a crop on a Short beat whose approved clip is still horizontal but has none. Refused on a vertical clip and on a Video's beats. Nothing is generated.",
    'Example: the user says "beat 2 cuts off her hand on the right", so move its focusX a little right.',
  ].join(" "),
  set_character_voice: [
    'Set the hosted voice a Library character\'s lines are read in: voice { provider: "fishaudio", id, label }; voice null clears it. Nothing is generated or spent; the bible and the voice sample stay as they are.',
    `Stock voices: ${FISH_STOCK_VOICES.map((voice) => `${voice.label} (id ${voice.id})`).join(", ")}. Any other id must be a Fish Audio voice id the user gave you, copied exactly, with the name they call it as label. Never make up, guess, or alter an id.`,
    'Example: the user says "use Sarah for Avery", so pass Sarah\'s id above with label Sarah.',
  ].join(" "),
};

/**
 * Descriptions that differ in one content type's projects, so a Video's (or a Microdrama episode's)
 * script, shots, and export read in its own terms, and a plugin's own tools are described for the model. Each content type's tool list stays the same from turn to turn (cached).
 */
export const CONTENT_TYPE_TOOL_DESCRIPTIONS: Record<string, Record<string, string>> = {
  video: {
    save_script: [
      "Save the Video's script as ordered beats (talking, broll, textcard), or a new version (pass scriptId and baseVersion): at most 64 beats and 600 s in total, each beat up to 15 s. The first beat of each chapter carries section, the chapter's title. Every beat carries the creator's line in spokenLine (on camera on talking beats, a voice-over on b-roll and text cards), at most 3 words per second of the beat; on-screen text is at most two lines of six words.",
      "mode replace (default) is the whole script; append (scriptId, baseVersion) adds beats after the existing ones; replace_from (scriptId, baseVersion, fromBeat n) replaces beat n onward. Never resend saved beats; title is always required; a Short's script takes replace only. Editing a visual withdraws that beat's still and clip; editing a talking line or a length withdraws its clip.",
      "Example: the user approves the outline, so save the whole script in one call; on request, chapter 1 with replace, then each chapter with append.",
    ].join(" "),
    plan_shots: [
      "Create the horizontal 16:9 Video for a script (one shot per beat), or with contentId bring the Video up to the script's newest version, keeping approvals for unchanged beats.",
      "Example: the script's last chapter is saved and the user is ready to make the shots.",
    ].join(" "),
    compose_still: [
      `Propose start-frame candidates for one beat of the Video (16:9) or of a Short (9:16); the tool writes the prompt from the sheet (or face and body), the product photo, and the beat. On a Short's regenerated beat it recomposes the Video's approved still as a vertical frame. ${PROPOSAL_NOTE}`,
      "Example: the Video exists and beat 1 has no approved still.",
    ].join(" "),
    assemble_ad: [
      "Join a piece's approved clips in order into its export, with the on-screen text burned in (captions false to skip, mute true to drop audio) and approved voice-overs mixed over their clips: the Video at 1920 x 1080 with YouTube chapter lines from its sections, a Short at 1080 x 1920 with reframed beats cropped around their focus. Every beat needs an approved clip first.",
      "Example: every clip of the Short is approved and the user asks for its export, so pass the Short's contentId.",
    ].join(" "),
  },
  // A Microdrama series (C21; the outline link and the length as made, C23). generate_voice_over and
  // generate_clip come from the plugin's one block (READ_THEN_CLIP in
  // @creator-lab/content-microdrama/assistant), which MCP clients also read.
  episode: {
    get_project_state: [
      "Read the series: the cast with each character's face, body, sheet, and voice (and the voice a read would be made in), the Library characters not linked yet (with their ids), the series document and its outline with each episode's linked script, each episode's beats with who is in frame and who speaks, every read and clip with what it was made for, each episode's length as planned and as made, the approvals, saved scripts, and exports.",
      "The project state block already carries this; call it when you need it fresh or an id it leaves out.",
    ].join(" "),
    link_library_item: [
      "Attach a Library character (or set) to this series without changing it, so it can be cast and its references used: itemId from the project state's Library characters. Only a character the user asked for by name; never to get past a refusal, and never a guessed id.",
      'Example: the user says "Jonah is in this one too", and the project state lists Jonah Pike with his characterId.',
    ].join(" "),
    save_script: [
      `Save an episode's script as ordered beats (talking, broll, textcard), or a new version (scriptId and baseVersion): at most ${MAX_BEATS.episode} beats and ${MAX_SECONDS.episode} s; purposes hook, setup, conflict, reveal, twist, cliffhanger; title the outline's episode title (an episode has that one title). Then link it to its outlined episode (microdrama_link_script) before plan_shots. Lines hold at most 3 words per second of the beat (2.5 is natural); onScreenText is subtitles, at most two lines of six words; productVisible false.`,
      "Each beat names who is in frame (inFrame: one or two linked characterIds, listed left to right as they stand in the frame) and who speaks its line (speakerId). A talking beat must name its speaker, and the speaker must be in its inFrame; on b-roll or a text card the speaker's line is an off-screen voice-over; a silent reaction is b-roll with the listener in inFrame and no line; an insert has no inFrame. Ids only from the project state.",
      "A refusal names the beat and the fix in plain words (a talking beat with no speaker, a speaker not in frame, a character not linked): fix that beat and save again, or ask the user; never link someone to get past it. Editing a visual or who is in frame withdraws that beat's still and clip; a line or speaker change withdraws a talking beat's clip and its read (a b-roll beat's voice-over); a length change only its clip.",
      'Example beat: { "type": "talking", "purpose": "conflict", "spokenLine": "Then whose door does it open?", "inFrame": [<Avery\'s id>, <Jonah\'s id>], "speakerId": <Avery\'s id>, "visual": "Avery on the left, Jonah on the right in the hallway, the key held up between them.", "setting": "apartment hallway", "durationSeconds": 4 }.',
    ].join(" "),
    plan_shots: [
      "Make an episode from its saved script, after microdrama_link_script tied it to its episode in the outline: projectId and scriptId, with episodeNumber and title left out (the outline numbers and titles it); one shot per beat, vertical 9:16. episodeNumber (its number in the series outline) is only for a script not linked yet. A number or a title that disagrees with the outline is refused: leave them out, link the script to the episode it is for, or rename the episode in the outline (microdrama_save_series). With contentId instead, bring that episode up to its script's newest version, keeping approvals for unchanged beats (an episode keeps its number).",
      "Example: episode 2's script was just saved and linked to episode 2, so pass projectId and its scriptId only.",
    ].join(" "),
    compose_still: [
      `Propose start-frame candidates for one beat of an episode: contentId and beatIndex. The tool composes it from the beat's cast: each character in frame from their own reference sheet (or face and body) in this series' wardrobe, in inFrame order, left to right; on a two-shot the prompt says which image is which person, who speaks, and that the listener's mouth stays closed; a single shows its speaker looking just off camera at the other person, never into the lens unless the beat's visual asks for it (a confession to camera). ${PROPOSAL_NOTE}`,
      "Refused in plain words when the still needs more reference images than any runnable recipe takes: approve a sheet for the character who has only a face and body, or show one person. Neither two people in one still nor a single talking just off camera has been made on a real account yet; say so on the first of each.",
      "Example: episode 1 is planned and beat 1 (Avery alone) has no approved still.",
    ].join(" "),
    generate_voice_over: `${READ_THEN_CLIP.tools.generate_voice_over} ${PROPOSAL_NOTE}`,
    generate_clip: `${READ_THEN_CLIP.tools.generate_clip} ${PROPOSAL_NOTE}`,
    approve: [
      "Approve the candidate the user chose for one beat of an episode: kind still, clip (needs an approved still), or voice (a talking beat's read, or a b-roll voice-over; a read that no longer matches the beat's line or speaker is refused, so propose a new one), with contentId, beatIndex, and assetId; or kind sheet for a character's reference sheet in this series (projectId, characterId, assetId). The other candidates are archived.",
      "A clip not made from the beat's approved, matching read is refused (make it again from that read).",
      "Only for the candidate the user chose in this conversation; never to move a step along, never your own pick, never because they asked to skip listening or looking.",
      'Example: "the second read of beat 3 is Jonah" gives kind voice, the contentId, beatIndex 3, and that read\'s asset id.',
    ].join(" "),
    assemble_ad: [
      "Export an episode: its approved clips joined in order into a 1080 x 1920 MP4 with the on-screen text burned in and the approved voice-overs mixed over their beats. Pass the episode's contentId; strategy component (an episode has no recording with cutaways). Every beat needs an approved clip first, and it is refused while a talking beat's clip is flagged (not made from the beat's approved, matching read; the project state names the beats).",
      "Example: every clip of episode 1 is approved and the user asks for it.",
    ].join(" "),
    microdrama_save_series: [
      "Save the series document: the first save creates it; each later save (pass the revision you read) is a new version that replaces the whole document, so send every field and every episode you keep. logline: one sentence. premise: the situation, the stakes, how a season runs. cast: each linked character's role by characterId (only linked characters, ids from the project state). episodes: number, title, hook (the first three seconds), cliffhanger (the open question it ends on), and an optional one-line synopsis. Nothing is generated.",
      "Each episode's linked script is kept, and a planned episode stays in the outline (leaving it out is refused). This is the one way to rename an episode: change its title here and its planned episode takes the new title.",
      "Example: the user approves the draft, so save it with both roles and three episodes; later, \"call episode 2 The door\" saves the same document with that title.",
    ].join(" "),
    microdrama_add_episode: [
      "Add one episode to the outline as a new version of the series document: title, hook (what grabs the viewer in the first three seconds; from episode 2 on it picks up the previous episode's cliffhanger), cliffhanger (the open question it ends on), and an optional synopsis; with scriptId when its script is already saved, which links it at once. It takes the next number unless number is given (a number already outlined is refused); nothing is generated. Then its script (save_script) and its link (microdrama_link_script) if it has neither, and plan_shots with the scriptId.",
      "Example: episode 1 is exported and the user wants the next one.",
    ].join(" "),
    set_character_voice: [
      AGENT_TOOL_DESCRIPTIONS.set_character_voice,
      "In a series one character's sound is in one voice: a new or cleared hosted voice makes every approved read and off-screen voice-over in the old hosted voice out of date, across the episodes; setting a hosted voice also makes those cloned from the voice sample out of date, except clones made in place of that same voice; clearing it leaves the clones as they are. The clips made from those reads go with them; the project state's Cast lines count them. Say so and ask once before calling.",
    ].join(" "),
    propose_candidates: [
      AGENT_TOOL_DESCRIPTIONS.propose_candidates,
      "In a series it never makes a beat's read or voice-over (generate_voice_over) or a talking beat's clip from a read or any audio (generate_clip): the server refuses those cards. It is still for what the user asks for in their own prompt: a beat's still from text or images (compose_still is the usual way), a clip from images alone (image to video, or first and last frames; on a talking beat that is the video model's own voice), and loose images such as a series poster. An episode's slot never takes text to video, references to video, an upscale, or a video as input.",
    ].join(" "),
    extract_voice_sample: [
      AGENT_TOOL_DESCRIPTIONS.extract_voice_sample,
      "In a series, pass characterId; a clip must be of a beat that character speaks (another character's beat, b-roll, a text card, or a loose clip is refused).",
    ].join(" "),
    archive_library_item: [
      AGENT_TOOL_DESCRIPTIONS.archive_library_item,
      "In a series, the project's first character reads the off-screen lines of beats that name no speaker: archiving it hands them to the next linked character and makes their voice-overs out of date (the Cast lines say which). Say so and ask once before calling.",
    ].join(" "),
    unlink_library_item: [
      AGENT_TOOL_DESCRIPTIONS.unlink_library_item,
      "In a series, the project's first character reads the off-screen lines of beats that name no speaker: unlinking it hands them to the next linked character and makes their voice-overs out of date (the Cast lines say which). Say so and ask once before calling.",
    ].join(" "),
    microdrama_link_script: [
      "Tie a saved script to its episode in the series outline: projectId, episodeNumber (the outline's number), scriptId (save_script's), and the revision you read. Do it after save_script and before plan_shots, which then numbers and titles the episode from the outline. scriptId null unties it. Nothing is generated.",
      "One script per episode and one episode per script. Refused in plain words: an episode already linked to another script (untie it first with scriptId null, only once the user agrees), a script already planned as another episode (link it to that one, or write this episode its own script), an episode planned from another script, a script linked to two episodes, a script not of this series, or a number not in the outline (add the episode first). Tell the user what the outline holds and what you suggest.",
      "Example: episode 2's script was just saved, so pass episodeNumber 2 and its scriptId, then plan_shots with that scriptId.",
    ].join(" "),
  },
};

/**
 * The `tools` array for the assistant, with model-facing descriptions: the whole roster, or with a
 * content type the tools offered in its projects (`agentToolsFor`), described in that content
 * type's terms where they differ. Plugin tools keep their own descriptions.
 */
export function agentTools(contentTypeId?: string): AnthropicTool[] {
  const tools = contentTypeId === undefined ? AGENT_TOOLS : agentToolsFor(contentTypeId);
  const own = contentTypeId === undefined ? undefined : CONTENT_TYPE_TOOL_DESCRIPTIONS[contentTypeId];
  return toolsToJsonSchema(tools).map((tool) => ({ ...tool, description: own?.[tool.name] ?? AGENT_TOOL_DESCRIPTIONS[tool.name] ?? tool.description }));
}

/** Names the assistant may call (in a project of `contentTypeId`); anything else is refused without running. */
export function agentToolNames(contentTypeId?: string): Set<string> {
  return new Set((contentTypeId === undefined ? AGENT_TOOLS : agentToolsFor(contentTypeId)).map((tool) => tool.name));
}
