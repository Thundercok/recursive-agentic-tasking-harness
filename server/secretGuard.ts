// Known API key and token shapes, as rat/secret_guard.py has them (its _KNOWN list, without the
// password-in-a-URL rule, which matches placeholders like postgres://user:pass@localhost too often to
// refuse a prompt over). The rat shell keeps such a key out of the agent and the prompt history; the
// Web Desk refuses the prompt instead of sending the key to an agent CLI, the raw run log or Gemini.

const EDGE = '(?<![A-Za-z0-9_\\-.])';
const KNOWN: Array<[name: string, label: string, pattern: string]> = [
  ['ANTHROPIC_API_KEY', 'an Anthropic API key', 'sk-ant-[A-Za-z0-9_\\-]{20,}'],
  ['OPENAI_API_KEY', 'an OpenAI API key', 'sk-(?!ant-)[A-Za-z0-9_\\-]{20,}'],
  ['GEMINI_API_KEY', 'a Google AI Studio key', 'AQ\\.[A-Za-z0-9_\\-]{30,}'],
  ['GEMINI_API_KEY', 'a Google API key', 'AIza[0-9A-Za-z_\\-]{35}'],
  ['GITHUB_TOKEN', 'a GitHub token', '(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})'],
  ['HF_TOKEN', 'a Hugging Face token', 'hf_[A-Za-z0-9]{30,}'],
  ['GROQ_API_KEY', 'a Groq API key', 'gsk_[A-Za-z0-9]{30,}'],
  ['AWS_ACCESS_KEY_ID', 'an AWS access key', 'AKIA[0-9A-Z]{16}'],
  ['SLACK_TOKEN', 'a Slack token', 'xox[abprs]-[A-Za-z0-9\\-]{20,}'],
  ['STRIPE_SECRET_KEY', 'a Stripe secret key', '(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}'],
  ['PRIVATE_KEY', 'a private key', '-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----'],
];
const KNOWN_RE = KNOWN.map(([name, label, pat]) => ({ name, label, re: new RegExp(EDGE + pat) }));

export interface FoundSecret {
  name: string;
  label: string;
}

export function findKnownSecrets(text: string): FoundSecret[] {
  const out: FoundSecret[] = [];
  for (const { name, label, re } of KNOWN_RE) {
    if (re.test(text) && !out.some((f) => f.label === label)) out.push({ name, label });
  }
  return out;
}

/** The refusal for a prompt that carries a key; null when it carries none. Never echoes the key. */
export function secretRefusal(text: string): string | null {
  const found = findKnownSecrets(text);
  if (found.length === 0) return null;
  const what = found.map((f) => f.label).join(' and ');
  const names = [...new Set(found.map((f) => f.name))].join(', ');
  return (
    `Your message contains ${what}, so it was not sent to any agent or model. ` +
    `Remove it; to give rat the key, put ${names}=... in the checkout's .env (or use /env set in the rat shell).`
  );
}
