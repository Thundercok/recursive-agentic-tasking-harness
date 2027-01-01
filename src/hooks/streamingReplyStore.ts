type Listener = () => void;

const replies = new Map<string, string>();
const listeners = new Map<string, Set<Listener>>();

export function getStreamingReply(messageId: string | null): string | undefined {
  return messageId ? replies.get(messageId) : undefined;
}

export function subscribeToStreamingReply(messageId: string | null, listener: Listener): () => void {
  if (!messageId) return () => {};
  const subscribers = listeners.get(messageId) ?? new Set<Listener>();
  subscribers.add(listener);
  listeners.set(messageId, subscribers);
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0) listeners.delete(messageId);
  };
}

export function setStreamingReply(messageId: string, text: string): void {
  if (replies.get(messageId) === text) return;
  replies.set(messageId, text);
  listeners.get(messageId)?.forEach((listener) => listener());
}

export function clearStreamingReply(messageId: string): void {
  if (!replies.delete(messageId)) return;
  listeners.get(messageId)?.forEach((listener) => listener());
}
