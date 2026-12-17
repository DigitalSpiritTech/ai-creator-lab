/**
 * The comparison report (`index.html` in the run folder): one self-contained page that opens from
 * disk with no external resources. Audio players side by side per voice, transcripts whose words
 * seek the player and light up as it plays, word errors against the known script, images side by
 * side at one size with a click for full size, and model, measured seconds and cost (marked as a
 * ceiling when it is not a measurement). Every string from a provider or a file name is escaped. A
 * blind listening switch hides which provider made each voice. Pure; the runner writes the file.
 * @packageDocumentation
 */
import type { WordErrors } from "./compare-plan";

export interface ReportCost {
  credits: number | null;
  /** `measured`: Router's credits header. `ceiling`: the most it could have cost, not a measurement. */
  kind: "measured" | "ceiling";
}

interface Base {
  callId: string;
  status: string;
  /** Wall-clock seconds from submit to saved output. */
  wallSeconds: number | null;
  cost: ReportCost;
}

export interface ReportImage extends Base {
  group: "t2i" | "edit";
  recipeId: string;
  model: string;
  path: string | null;
  width: number | null;
  height: number | null;
}

export interface ReportVoice extends Base {
  provider: string;
  voiceName: string;
  gender: string;
  model: string;
  audio: string | null;
  durationSeconds: number | null;
}

export interface ReportWord {
  text: string;
  start: number;
  end: number;
}

export interface ReportTranscript extends Base {
  sttProvider: string;
  sttModel: string;
  inputLabel: string;
  /** The voice provider of the input, shown before `inputLabel` and hidden in blind mode; null for the ad. */
  inputProvider: string | null;
  audio: string | null;
  text: string;
  words: ReportWord[];
  reference: string | null;
  errors: WordErrors | null;
  rawPath: string | null;
}

export interface ReportData {
  run: string;
  generatedAt: string;
  /** Set for the dry run's sample: every output is a placeholder, and the page says so. */
  placeholder: boolean;
  script: string;
  imagePrompt: string;
  images: ReportImage[];
  voices: ReportVoice[];
  transcripts: ReportTranscript[];
  balance: { before: number | null; after: number | null } | null;
  notes: string[];
}

/** Escapes text for HTML element content and quoted attribute values. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A relative path from the run folder, safe in a `src` attribute: no scheme, no parent steps. */
export function safeRelative(path: string | null): string | null {
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.split(/[\\/]/).includes("..")) return null;
  return path.split("/").map(encodeURIComponent).join("/");
}

function cost(value: ReportCost): string {
  if (value.credits === null) return "not known";
  return value.kind === "measured" ? `${value.credits.toFixed(2)} credits (measured)` : `up to ${value.credits.toFixed(2)} credits (ceiling, not measured)`;
}

function seconds(value: number | null): string {
  return value === null ? "not measured" : `${value.toFixed(1)} s`;
}

function provider(name: string, slot: string): string {
  return `<span class="provider-name">${escapeHtml(name)}</span><span class="blind-name" data-slot="${escapeHtml(slot)}">hidden</span>`;
}

function audio(path: string | null, id: string): string {
  const src = safeRelative(path);
  return src ? `<audio id="${escapeHtml(id)}" controls preload="metadata" src="${escapeHtml(src)}"></audio>` : `<p class="missing">No audio.</p>`;
}

function meta(entry: Base, extra: string[] = []): string {
  return `<dl class="meta">${[...extra, `<dt>Status</dt><dd>${escapeHtml(entry.status)}</dd>`, `<dt>Time</dt><dd>${escapeHtml(seconds(entry.wallSeconds))}</dd>`, `<dt>Cost</dt><dd>${escapeHtml(cost(entry.cost))}</dd>`].join("")}</dl>`;
}

function imageCard(image: ReportImage): string {
  const src = safeRelative(image.path);
  const picture = src
    ? `<button class="thumb" type="button" data-full="${escapeHtml(src)}" aria-label="Show ${escapeHtml(image.model)} full size"><img src="${escapeHtml(src)}" alt="${escapeHtml(image.model)}"></button>`
    : `<div class="thumb missing">No image</div>`;
  const size = image.width && image.height ? `${image.width}x${image.height}` : "unknown";
  return `<figure class="card">${picture}<figcaption><strong>${escapeHtml(image.model)}</strong>${meta(image, [`<dt>Recipe</dt><dd>${escapeHtml(image.recipeId)}</dd>`, `<dt>Size</dt><dd>${escapeHtml(size)}</dd>`])}</figcaption></figure>`;
}

function voiceCard(voice: ReportVoice, index: number): string {
  return `<article class="card voice-card">
<h4>${provider(voice.provider, `voice-${index}`)} <span class="provider-name">${escapeHtml(voice.voiceName)}</span></h4>
${audio(voice.audio, `voice-${voice.callId}`)}
${meta(voice, [`<dt>Voice</dt><dd>${escapeHtml(voice.gender)}</dd>`, `<dt>Model</dt><dd><span class="provider-name">${escapeHtml(voice.model)}</span><span class="blind-name-static">hidden</span></dd>`, `<dt>Length</dt><dd>${escapeHtml(seconds(voice.durationSeconds))}</dd>`])}
</article>`;
}

function errorsLine(transcript: ReportTranscript): string {
  if (!transcript.errors) return transcript.reference ? "" : `<p class="note">No known script for this recording; compare the two transcripts with each other.</p>`;
  const e = transcript.errors;
  return `<p class="errors"><strong>${e.errors}</strong> word error${e.errors === 1 ? "" : "s"} against ${e.referenceWords} script words (${e.substitutions} substituted, ${e.deletions} missing, ${e.insertions} extra)</p>`;
}

function transcriptCard(transcript: ReportTranscript, index: number): string {
  const playerId = `stt-${transcript.callId}`;
  const words = transcript.words.length
    ? transcript.words.map((word) => `<button type="button" class="word" data-start="${word.start}" data-end="${word.end}" title="${word.start.toFixed(2)} to ${word.end.toFixed(2)} s">${escapeHtml(word.text)}</button>`).join(" ")
    : `<span class="missing">No word times.</span>`;
  // `inputLabel` names the recording without its provider ("female read"); the provider is hidden in blind mode.
  const label = transcript.inputProvider ? `the ${provider(transcript.inputProvider, `input-${index}`)} ${escapeHtml(transcript.inputLabel)}` : escapeHtml(transcript.inputLabel);
  return `<article class="card transcript" data-player="${escapeHtml(playerId)}">
<h4>${escapeHtml(transcript.sttProvider)} <small>${escapeHtml(transcript.sttModel)}</small></h4>
<p class="note">Hears: ${label}</p>
${audio(transcript.audio, playerId)}
${errorsLine(transcript)}
<p class="words">${words}</p>
<details><summary>Plain text</summary><p>${escapeHtml(transcript.text)}</p></details>
${transcript.rawPath && safeRelative(transcript.rawPath) ? `<p class="note"><a href="${escapeHtml(safeRelative(transcript.rawPath))}">Raw JSON as returned</a></p>` : ""}
${meta(transcript)}
</article>`;
}

const STYLE = `
:root { color-scheme: light dark; --fg: #1d1d1f; --bg: #fafaf8; --card: #ffffff; --line: #d8d8d2; --accent: #2f5d8a; --hi: #ffe08a; }
@media (prefers-color-scheme: dark) { :root { --fg: #ececea; --bg: #161616; --card: #1f1f1f; --line: #3a3a38; --accent: #8ab4e0; --hi: #6b5a17; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 1280px; padding: 24px; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); }
h1 { font-size: 1.6rem; margin: 0 0 4px; } h2 { margin-top: 40px; border-bottom: 1px solid var(--line); padding-bottom: 4px; } h3 { margin-top: 28px; } h4 { margin: 0 0 8px; }
.banner { border: 2px solid #b5651d; background: #fff4e5; color: #5a3000; padding: 12px 16px; border-radius: 8px; font-weight: 600; }
@media (prefers-color-scheme: dark) { .banner { background: #3a2a14; color: #ffd9a8; } }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin: 0; }
.thumb { display: block; width: 100%; aspect-ratio: 9 / 16; padding: 0; border: 0; background: #0000000d; cursor: zoom-in; border-radius: 6px; overflow: hidden; }
.thumb img { width: 100%; height: 100%; object-fit: contain; display: block; }
.thumb.missing { display: grid; place-items: center; cursor: default; color: #888; }
audio { width: 100%; margin: 6px 0; }
.meta { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; font-size: 0.9rem; margin: 8px 0 0; } .meta dt { color: #777; } .meta dd { margin: 0; }
.word { font: inherit; border: 0; background: none; color: inherit; padding: 1px 2px; border-radius: 3px; cursor: pointer; }
.word:hover, .word:focus-visible { outline: 1px solid var(--accent); }
.word.playing { background: var(--hi); }
.words { line-height: 1.9; }
.note, small { color: #777; } .missing { color: #999; font-style: italic; }
.errors strong { font-size: 1.2rem; }
.script { border-left: 4px solid var(--accent); padding: 4px 12px; margin: 8px 0; }
.blind-name, .blind-name-static { display: none; }
body.blind .provider-name { display: none; } body.blind .blind-name, body.blind .blind-name-static { display: inline; }
.controls { position: sticky; top: 0; background: var(--bg); padding: 8px 0; border-bottom: 1px solid var(--line); z-index: 1; }
#overlay { position: fixed; inset: 0; background: #000d; display: none; align-items: center; justify-content: center; cursor: zoom-out; z-index: 2; }
#overlay.open { display: flex; } #overlay img { max-width: 96vw; max-height: 96vh; }
table { border-collapse: collapse; } td, th { border: 1px solid var(--line); padding: 4px 8px; text-align: left; }
`;

const SCRIPT = `
(function () {
  var overlay = document.getElementById("overlay");
  var big = overlay.querySelector("img");
  document.querySelectorAll(".thumb[data-full]").forEach(function (button) {
    button.addEventListener("click", function () { big.src = button.getAttribute("data-full"); overlay.classList.add("open"); });
  });
  overlay.addEventListener("click", function () { overlay.classList.remove("open"); big.removeAttribute("src"); });
  document.addEventListener("keydown", function (event) { if (event.key === "Escape") overlay.click(); });
  document.querySelectorAll(".transcript").forEach(function (card) {
    var player = document.getElementById(card.getAttribute("data-player"));
    var words = Array.prototype.slice.call(card.querySelectorAll(".word"));
    words.forEach(function (word) {
      word.addEventListener("click", function () {
        if (!player) return;
        player.currentTime = Number(word.getAttribute("data-start"));
        player.play();
      });
    });
    if (!player) return;
    player.addEventListener("timeupdate", function () {
      var t = player.currentTime;
      words.forEach(function (word) {
        var on = t >= Number(word.getAttribute("data-start")) && t < Number(word.getAttribute("data-end"));
        word.classList.toggle("playing", on);
      });
    });
  });
  var toggle = document.getElementById("blind");
  var groups = Array.prototype.slice.call(document.querySelectorAll(".voice-group"));
  var original = groups.map(function (group) { return Array.prototype.slice.call(group.children); });
  toggle.addEventListener("change", function () {
    document.body.classList.toggle("blind", toggle.checked);
    groups.forEach(function (group, index) {
      var cards = original[index].slice();
      if (toggle.checked) {
        for (var i = cards.length - 1; i > 0; i -= 1) { var j = Math.floor(Math.random() * (i + 1)); var swap = cards[i]; cards[i] = cards[j]; cards[j] = swap; }
      }
      cards.forEach(function (card, position) {
        group.appendChild(card);
        card.querySelectorAll(".blind-name").forEach(function (label) { label.textContent = "Voice " + String.fromCharCode(65 + position); });
      });
    });
    document.querySelectorAll(".transcript .blind-name").forEach(function (label) { label.textContent = "a voice"; });
  });
})();
`;

/** The whole page. */
export function renderReport(data: ReportData): string {
  const t2i = data.images.filter((image) => image.group === "t2i");
  const edit = data.images.filter((image) => image.group === "edit");
  const female = data.voices.filter((voice) => voice.gender === "female");
  const male = data.voices.filter((voice) => voice.gender === "male");
  const balance = data.balance
    ? `<p>Balance before ${escapeHtml(data.balance.before?.toFixed(2) ?? "not read")} credits, after ${escapeHtml(data.balance.after?.toFixed(2) ?? "not read")}${data.balance.before !== null && data.balance.after !== null ? `, delta ${escapeHtml((data.balance.before - data.balance.after).toFixed(2))} (measured, whole run)` : ""}.</p>`
    : "";
  const section = (title: string, body: string, empty: boolean) => (empty ? "" : `<h2>${escapeHtml(title)}</h2>${body}`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; media-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeHtml(`Model comparison, ${data.run}`)}</title>
<style>${STYLE}</style>
</head>
<body>
${data.placeholder ? `<p class="banner">PLACEHOLDER REPORT from the dry run. Nothing here was generated by a model: the images are labeled placeholders, the audio is silence, and the word times are evenly spaced. It shows the layout only.</p>` : ""}
<h1>Model comparison</h1>
<p class="note">Run ${escapeHtml(data.run)}, written ${escapeHtml(data.generatedAt)}.</p>
${balance}
${data.notes.map((note) => `<p class="note">${escapeHtml(note)}</p>`).join("")}
<div class="controls"><label><input type="checkbox" id="blind"> Blind listening: hide which provider made each voice and shuffle the order</label></div>
${section(
  "Images",
  `<p>The same beat for the invented persona, rendered in each model's prompt style, 9:16.</p><details><summary>The beat</summary><p class="script">${escapeHtml(data.imagePrompt)}</p></details>
<h3>From text</h3><div class="grid">${t2i.map(imageCard).join("")}</div>
<h3>Edit from the reference sheet and the product photo</h3><div class="grid">${edit.map(imageCard).join("")}</div>`,
  data.images.length === 0,
)}
${section(
  "Voices",
  `<p class="script">${escapeHtml(data.script)}</p>
<h3>Female</h3><div class="grid voice-group">${female.map((voice, index) => voiceCard(voice, index)).join("")}</div>
<h3>Male</h3><div class="grid voice-group">${male.map((voice, index) => voiceCard(voice, index + female.length)).join("")}</div>`,
  data.voices.length === 0,
)}
${section(
  "Transcription",
  `<p>Both models hear the same recordings. Click a word to play from it; the word lights up as it plays. Errors count against the known script (spelled numbers match digits).</p><div class="grid">${data.transcripts.map(transcriptCard).join("")}</div>`,
  data.transcripts.length === 0,
)}
<div id="overlay" role="dialog" aria-label="Full size image"><img alt="Full size"></div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
