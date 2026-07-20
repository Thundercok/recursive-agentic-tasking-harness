"""Spot API keys and tokens in typed input, so they reach neither the agent nor the prompt history.

Known shapes are found anywhere in the text. A lone long random-looking token (no spaces, mixed case and
digits, not hex, not a path) counts too, under the generic name API_KEY.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

_EDGE = r"(?<![A-Za-z0-9_\-.])"
_KNOWN: list[tuple[str, str, str]] = [  # (env name, label, pattern)
    ("ANTHROPIC_API_KEY", "an Anthropic API key", r"sk-ant-[A-Za-z0-9_\-]{20,}"),
    ("OPENAI_API_KEY", "an OpenAI API key", r"sk-(?!ant-)[A-Za-z0-9_\-]{20,}"),
    ("GEMINI_API_KEY", "a Google AI Studio key", r"AQ\.[A-Za-z0-9_\-]{30,}"),
    ("GEMINI_API_KEY", "a Google API key", r"AIza[0-9A-Za-z_\-]{35}"),
    ("GITHUB_TOKEN", "a GitHub token", r"(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})"),
    ("HF_TOKEN", "a Hugging Face token", r"hf_[A-Za-z0-9]{30,}"),
    ("GROQ_API_KEY", "a Groq API key", r"gsk_[A-Za-z0-9]{30,}"),
    ("AWS_ACCESS_KEY_ID", "an AWS access key", r"AKIA[0-9A-Z]{16}"),
    ("GITLAB_TOKEN", "a GitLab token", r"glpat-[A-Za-z0-9_\-]{20,}"),
    ("NPM_TOKEN", "an npm token", r"npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])"),
    ("SLACK_TOKEN", "a Slack token", r"xox[abprs]-[A-Za-z0-9\-]{20,}"),
    ("STRIPE_SECRET_KEY", "a Stripe secret key", r"(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}"),
    ("JWT", "a JSON web token", r"eyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"),
    ("PRIVATE_KEY", "a private key",
     r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|[\s\S]*)"),
    # Only the password part of scheme://user:password@host is the secret.
    ("DATABASE_PASSWORD", "a password inside a URL", r"[A-Za-z][A-Za-z0-9+.\-]*://[^\s:/@]+:([^\s@/]{4,})@"),
]
_KNOWN_RE = [(name, label, re.compile(_EDGE + pat)) for name, label, pat in _KNOWN]
# NAME=value / NAME: value where the name says it is a secret (AWS_SECRET_ACCESS_KEY=..., DB_PASSWORD: ...).
_ASSIGN_RE = re.compile(
    r"\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY))"
    r"\s*[=:]\s*[\"']?([A-Za-z0-9_\-./+=~!@#%^&*]{8,})(?![\w(])",
    re.IGNORECASE,
)
# `/env set NAME value`: the value was typed on the line, so the line must stay out of the prompt history.
_ENV_SET_RE = re.compile(r"^\s*/env\s+set\s+([A-Za-z_][A-Za-z0-9_]*)\s+(\S(?:.*\S)?)\s*$", re.IGNORECASE)
# Type annotations and literals after "token:" are code, not values (`access_token: Optional[str]`).
_TYPE_WORDS = frozenset({"optional", "str", "string", "int", "number", "bool", "boolean", "any", "none", "null",
                         "undefined", "unknown", "true", "false", "bytes", "secretstr"})
_PLACEHOLDER_RE = re.compile(r"^(?:\$\{?\w+\}?|<[^>]*>|x+|\*+|\.{3}.*|your[_\-].*|changeme|example.*)$", re.IGNORECASE)
_CODE_REF_RE = re.compile(r"[A-Za-z_]{1,40}(?:\.[A-Za-z_]{1,40})+")  # no digits: JWTs and keys nearly always have some
_IDENT_RE = re.compile(r"[A-Za-z_]+")
_SECRET_WORD_RE = re.compile(r"secret|token|passw|api_?key|private_?key|access_?key", re.IGNORECASE)
_GENERIC_RE = re.compile(r"[A-Za-z0-9._\-+=]{32,}")
_HEX_RE = re.compile(r"[0-9a-fA-F\-]+")


@dataclass(frozen=True)
class Found:
    value: str
    name: str  # suggested env var name
    label: str  # "a Google AI Studio key"


def _generic(text: str) -> Found | None:
    t = text.strip()
    if not _GENERIC_RE.fullmatch(t) or _HEX_RE.fullmatch(t):
        return None
    if not (re.search(r"[a-z]", t) and re.search(r"[A-Z]", t) and re.search(r"\d", t)):
        return None
    return Found(t, "API_KEY", "an API key or token")


_URL_PLACEHOLDER_WORDS = frozenset({"password", "passwd", "pass", "pwd", "secret", "changeme", "yourpassword"})


def _url_placeholder(value: str) -> bool:
    v = value.strip("\"'")
    return bool(_PLACEHOLDER_RE.match(v)) or v.lower() in _URL_PLACEHOLDER_WORDS


def find_secrets(text: str) -> list[Found]:
    found: list[Found] = []
    seen: set[str] = set()
    env_set = _ENV_SET_RE.match(text or "")
    if env_set and "=" not in env_set.group(1):
        found.append(Found(env_set.group(2), env_set.group(1), f"a value for {env_set.group(1)}"))
        seen.add(env_set.group(2))
    for name, label, rx in _KNOWN_RE:
        for m in rx.finditer(text or ""):
            value = m.group(1) if rx.groups else m.group(0)
            if rx.groups and _url_placeholder(value):
                continue  # postgres://app:${DB_PASSWORD}@db or user:password@host in docs is no secret
            if value not in seen:
                seen.add(value)
                found.append(Found(value, name, label))
    for m in _ASSIGN_RE.finditer(text or ""):
        var, value = m.group(1), m.group(2)
        if value in seen or value.isdigit() or any(value in f.value for f in found) or _PLACEHOLDER_RE.match(value):
            continue
        if _CODE_REF_RE.fullmatch(value) or (_IDENT_RE.fullmatch(value) and _SECRET_WORD_RE.search(value)):
            continue  # `token = self.access_token`, `password: db_password`: code naming a secret, not one
        after = (text or "")[m.end():]
        if value.lower() in _TYPE_WORDS or after[:1] in ("[", "<", "|"):
            continue  # `access_token: Optional[str]`, `password: undefined`: a type, not a value
        if ":" in m.group(0)[len(var):] and _IDENT_RE.fullmatch(value) and re.match(r"\s+[A-Za-z]", after):
            continue  # "the token: signature mismatch on login": prose, not a key
        seen.add(value)
        found.append(Found(value, var.upper(), f"a secret ({var})"))
    if not found:
        g = _generic(text or "")
        if g:
            found.append(g)
    return found


def replace_secret(text: str, value: str, label: str) -> str:
    """Swap `value` for `label` only where it stands alone: a short URL password like "test" was also swapped
    inside "tests", mangling the prompt the agent got."""
    return re.sub(rf"(?<![A-Za-z0-9_]){re.escape(value)}(?![A-Za-z0-9_])", lambda _m: label, text)


def redact(text: str, found: list[Found]) -> str:
    for f in found:
        text = replace_secret(text, f.value, f"[{f.name}]")
    return text
