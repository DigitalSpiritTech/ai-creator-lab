/**
 * The server's sentences in the UI's words. The tools write for the assistant as well as for a
 * person: they name the next tool call in parentheses ("(generate_clip with beatIndex 2)"), and some
 * name records by id ("(scriptId 3f1…)", "another read (9c2…)"). A person acts through the buttons,
 * so those parentheses are left out; every other word is kept as sent. Nothing here reads a
 * sentence to decide anything.
 * @packageDocumentation
 */

const TOOL_CALL = /\s*\((?:approve\b|[a-z]+_[a-z_]+\b)[^)]*\)/g;
const RECORD_ID = /\s*\((?:(?:scriptId|contentId|assetId|characterId)\s+)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)/g;

/** The sentence for a person: tool calls and record ids in parentheses left out. */
export function plain(message: string): string {
  return message
    .replace(TOOL_CALL, "")
    .replace(RECORD_ID, "")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
}
