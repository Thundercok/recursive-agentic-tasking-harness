/** How a named agent is shown: "john: handling the UI". */

export function agentLine(who: {
  agentName?: string;
  agentActivity?: string;
  title?: string;
}): string {
  const title = (who.title || '').replace(/^↳\s*/, '').trim();
  const name = (who.agentName || title || 'agent').trim() || 'agent';
  const activity = (who.agentActivity || '').trim();
  if (activity === 'idle') return `${name}: idle`;
  if (activity && activity.toLowerCase() !== name.toLowerCase()) return `${name}: ${activity}`;
  if (title.startsWith(`${name}:`)) return title;
  return name;
}
