/**
 * The chat the Web Desk has open, as a route is told it: `project` (the Desk's repo id, resolved on the Python side
 * with `rat.board.desk_chat`) and `chatId`. Routes that read "the chat" take these instead of the server's own
 * folder, which is the RAT checkout and not the user's chat.
 */
export function openChatOf(src: Record<string, unknown> | undefined | null): { project: string; chatId: string } {
  const s = src ?? {};
  const project = typeof s.project === 'string' ? s.project.trim().slice(0, 1024) : '';
  const chatId = typeof s.chatId === 'string' ? s.chatId.trim().slice(0, 128) : '';
  return { project, chatId };
}
