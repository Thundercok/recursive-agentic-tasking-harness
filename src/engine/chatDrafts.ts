/** What is typed in the message box but not sent, by the chat it is for. */
export type ChatDrafts = Readonly<Record<string, string>>;

/** The box when it answers no chat: its text becomes a new step. */
export const NEW_TASK = '';

export function setDraft(drafts: ChatDrafts, chatId: string, text: string): ChatDrafts {
  if ((drafts[chatId] ?? '') === text) return drafts;
  const { [chatId]: _old, ...rest } = drafts;
  return text ? { ...rest, [chatId]: text } : rest;
}

/** A message that was not delivered, back in the box of its own chat. */
export function giveBackDraft(drafts: ChatDrafts, chatId: string, text: string): ChatDrafts {
  return drafts[chatId] ? drafts : setDraft(drafts, chatId, text);
}
