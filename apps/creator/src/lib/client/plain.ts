/**
 * The server's sentences in the UI's words. The tools write for the assistant as well as for a
 * person: they name the next tool call in parentheses ("(generate_clip with beatIndex 2)"), and some
 * name records by id ("(scriptId 3f1…)", "another read (9c2…)") or a parameter ("(recipeId)"). A
 * person acts through the buttons, so those parentheses are left out. A few sentences name the tool
 * outside parentheses ("Use generate_clip with beatIndex 1 instead."); those known forms are said
 * as the button a person would press (D31). Every other word is kept as sent. Nothing here reads a
 * sentence to decide anything.
 * @packageDocumentation
 */

/** The tools' own forms outside parentheses, said for a person (D31): the episode's doors and "Make one". */
const SAID_FOR_A_PERSON: readonly [RegExp, string][] = [
  [/\bUse generate_clip with beatIndex (\d+) instead\./g, "Make beat $1's clip on the Shots tab instead."],
  [/\bUse generate_voice_over with beatIndex (\d+) instead\./g, "Make beat $1's read or voice-over on the Shots tab instead."],
  [/\bMake one with generate_voice_over and beatIndex (\d+)\./g, "Make one for beat $1 on the Shots tab."],
  [/\bbeat (\d+)'s inFrame\b/g, "beat $1's characters in frame"],
  [/\bset its speakerId to\b/g, "set who speaks to"],
];
/** "(archive_asset with restore true, or on the Archive page)": the tool call left out, the words kept (D31). */
const TOOL_OR_WORDS = /\((?:approve\b|[a-z]+_[a-z_]+\b)[^,()]*, or ([^()]+)\)/g;
const TOOL_CALL = /\s*\((?:approve\b|[a-z]+_[a-z_]+\b)[^)]*\)/g;
/** A bare parameter name in parentheses, "(recipeId)" or "(beatIndex 2)": one camelCase word (two or more lowercase letters first, so "(iPhone 15)" stays), with a value at most (D29). */
const PARAMETER = /\s*\((?:[a-z]{2,}[A-Z][A-Za-z]*)(?:\s+[\w-]+)?\)/g;
/** "with generate_voice_over and beatIndex 3" after a verb, outside parentheses (D30): any other tool call a sentence ends on. */
const WITH_TOOL = /\s+with [a-z]+_[a-z_]+(?: and [a-z]{2,}[A-Z][A-Za-z]* [\w-]+)?(?=[\s.,;])/g;
const RECORD_ID = /\s*\((?:(?:scriptId|contentId|assetId|characterId)\s+)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)/g;

/** The sentence for a person: tool calls, record ids, and parameter names in parentheses left out, and the tools' known forms outside them said as the buttons. */
export function plain(message: string): string {
  let said = message;
  for (const [form, words] of SAID_FOR_A_PERSON) said = said.replace(form, words);
  return said
    .replace(TOOL_OR_WORDS, "($1)")
    .replace(TOOL_CALL, "")
    .replace(RECORD_ID, "")
    .replace(PARAMETER, "")
    .replace(WITH_TOOL, "")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
}
