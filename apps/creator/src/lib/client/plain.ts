/**
 * The server's sentences in the UI's words. The tools write for the assistant as well as for a
 * person: they name the next tool call in parentheses ("(generate_clip with beatIndex 2)"), and some
 * name records by id ("(scriptId 3f1…)", "another read (9c2…)") or a parameter ("(recipeId)"). A person acts through the buttons,
 * so those parentheses are left out; every other word is kept as sent. Nothing here reads a
 * sentence to decide anything.
 * @packageDocumentation
 */

const TOOL_CALL = /\s*\((?:approve\b|[a-z]+_[a-z_]+\b)[^)]*\)/g;
/** A bare parameter name in parentheses, "(recipeId)" or "(beatIndex 2)": one camelCase word (two or more lowercase letters first, so "(iPhone 15)" stays), with a value at most (D29). */
const PARAMETER = /\s*\((?:[a-z]{2,}[A-Z][A-Za-z]*)(?:\s+[\w-]+)?\)/g;
const RECORD_ID = /\s*\((?:(?:scriptId|contentId|assetId|characterId)\s+)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)/g;

/** The sentence for a person: tool calls, record ids, and parameter names in parentheses left out. */
export function plain(message: string): string {
  return message
    .replace(TOOL_CALL, "")
    .replace(RECORD_ID, "")
    .replace(PARAMETER, "")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
}
