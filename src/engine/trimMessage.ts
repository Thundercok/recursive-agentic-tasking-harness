/** What the Desk says after /trim, true to what rat did (rat/handoff.py trim_chat). */
export function trimResultMessage(data: { saved?: number; tokens_before?: number }): string {
  const saved = Math.max(0, Math.round(Number(data.saved) || 0));
  if (saved > 0) return `Trimmed ${saved} tokens.`;
  // rat changed nothing: no summary turn, and the agent's session was kept.
  const size = Math.max(0, Math.round(Number(data.tokens_before) || 0));
  return `Nothing to trim: the chat is already small (~${size} tokens), so it was left as it was.`;
}
