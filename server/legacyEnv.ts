// Carry-over for pre-rebrand RAT env names. Imported first by server.ts so every
// later module sees the AGENT_P_* names. A RAT_* value is copied only when the
// AGENT_P_* name is unset; nothing is removed.
const LEGACY_PREFIX = 'RAT_';
const NEW_PREFIX = 'AGENT_P_';

for (const key of Object.keys(process.env)) {
  if (!key.startsWith(LEGACY_PREFIX)) continue;
  const next = NEW_PREFIX + key.slice(LEGACY_PREFIX.length);
  if (process.env[next] === undefined) process.env[next] = process.env[key];
}
