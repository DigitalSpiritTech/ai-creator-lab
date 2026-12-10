/**
 * The empty chat's example line per content type. The shell knows only the Ad's line (the default);
 * other content types register theirs from the app's composition file (`@/plugins/panels`), so
 * the chat panel never names a plugin.
 * @packageDocumentation
 */

/** The Ad's line, also used for any content type without one of its own. */
export const AD_CHAT_HINT =
  "Tell the assistant what you are selling, who buys it, where the ad runs, and the tone. For example: “A 32 oz insulated bottle for commuters, for TikTok, warm and direct like Avery Lane.”";

const hints = new Map<string, string>();

/** Registers example lines by content type id; a later registration for the same id wins. */
export function registerChatHints(entries: Record<string, string>): void {
  for (const [contentTypeId, hint] of Object.entries(entries)) hints.set(contentTypeId, hint);
}

/** The empty chat's example for a project's content type. */
export function chatHint(contentTypeId: string | undefined): string {
  return (contentTypeId && hints.get(contentTypeId)) || AD_CHAT_HINT;
}
