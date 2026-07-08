// Carry-over for Agent-P env names (the product was called Agent-P from Dec 11 to Dec 14 2026).
// Imported first by server.ts so every later module sees the RAT_* names. An AGENT_P_* value is
// copied only when the RAT_* name is unset; nothing is removed.
const LEGACY_PREFIX = 'AGENT_P_';
const NEW_PREFIX = 'RAT_';

for (const key of Object.keys(process.env)) {
  if (!key.startsWith(LEGACY_PREFIX)) continue;
  const next = NEW_PREFIX + key.slice(LEGACY_PREFIX.length);
  if (process.env[next] === undefined) process.env[next] = process.env[key];
}
