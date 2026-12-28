"""Quota caches: Claude rate-limit snapshots and the adaptive Antigravity tracker."""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

from rat.config import DEFAULT_TOKENS_PER_PCT_5H, DEFAULT_TOKENS_PER_PCT_7D, WakeupConfig
from rat.log import warn
from rat.jsonio import atomic_write_json, file_lock


def _antigravity_brain_roots() -> list[Path]:
    """Every Antigravity surface keeps transcripts under its own `brain/` dir; scan all that exist.

    Override with RAT_ANTIGRAVITY_BRAIN_DIRS (os.pathsep-separated) for tests or custom installs.
    """
    override = os.environ.get("RAT_ANTIGRAVITY_BRAIN_DIRS")
    if override:
        candidates = [Path(p).expanduser() for p in override.split(os.pathsep) if p]
    else:
        base = Path.home() / ".gemini"
        candidates = [base / name / "brain" for name in ("antigravity", "antigravity-cli", "antigravity-ide")]
    return [p for p in candidates if p.is_dir()]


_CLAUDE_WINDOWS = ("five_hour", "seven_day")


def claude_usage_from_event(ev: object) -> dict[str, float | int] | None:
    """Pull Claude used% (0-100) and reset times out of one `claude -p` JSON object.

    Claude Code 2.1.x emits `{"type": "rate_limit_event", "rate_limit_info": {"unifiedWindows":
    {"five_hour": {"utilization": 0.06, "resetsAt": ...}, ...}}}` on stream-json. Older builds put
    `{"rate_limits": {"five_hour": {"used_percentage": 6}}}` on the result object; both are read.
    """
    if not isinstance(ev, dict):
        return None
    snap: dict[str, float | int] = {}
    info = ev.get("rate_limit_info") if ev.get("type") == "rate_limit_event" else None
    if isinstance(info, dict):
        windows = info.get("unifiedWindows")
        if isinstance(windows, dict):
            for w in _CLAUDE_WINDOWS:
                win = windows.get(w)
                if not isinstance(win, dict):
                    continue
                util = win.get("utilization")
                if isinstance(util, (int, float)):
                    snap[f"{w}_used"] = round(float(util) * 100.0, 2)
                if isinstance(win.get("resetsAt"), (int, float)):
                    snap[f"{w}_resets_at"] = int(win["resetsAt"])
    legacy = ev.get("rate_limits")
    if isinstance(legacy, dict):
        for w in _CLAUDE_WINDOWS:
            used = (legacy.get(w) or {}).get("used_percentage")
            if isinstance(used, (int, float)):
                snap[f"{w}_used"] = float(used)
    return snap or None


def save_claude_usage_file(path: Path, snap: dict[str, float | int]) -> None:
    """Merge `snap` into the cached Claude snapshot; a window missing from `snap` keeps its old value."""
    prev: dict = {}
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            prev = loaded if isinstance(loaded, dict) else {}
        except Exception:
            warn("quota_store: unreadable %s, starting from empty snapshot", path)
            prev = {}
    merged = {**prev, **snap, "updated_at": int(time.time())}
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(path, merged)


def read_claude_limits_file(path: Path) -> tuple[float | None, float | None]:
    """Return (five_hour_rem%, seven_day_rem%) from the cached Claude snapshot at `path`.

    The cache is point-in-time. With a stored `*_resets_at`, a window past its reset time reads
    as fully reset. Snapshots without reset times fall back to age: a 5h reading older than 5h
    counts as reset and a 7d reading older than 7d is dropped.
    """
    if not path.is_file():
        return None, None
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        now = int(time.time())
        h5 = d.get("five_hour_used")
        d7 = d.get("seven_day_used")
        h5_reset = d.get("five_hour_resets_at")
        d7_reset = d.get("seven_day_resets_at")
        if isinstance(d7_reset, (int, float)) and now >= d7_reset:
            d7 = 0.0
            h5 = 0.0  # a new week starts with a fresh session window too
        if isinstance(h5_reset, (int, float)) and now >= h5_reset:
            h5 = 0.0
        age = max(0, now - int(d["updated_at"])) if d.get("updated_at") else 0
        if not isinstance(d7_reset, (int, float)):
            if age >= 7 * 86400:
                return None, None
            if age >= 5 * 3600 and h5 is not None and not isinstance(h5_reset, (int, float)):
                h5 = 0.0
        h5_r = max(0.0, 100.0 - float(h5)) if h5 is not None else None
        d7_r = max(0.0, 100.0 - float(d7)) if d7 is not None else None
        if h5_r is not None and d7_r is not None and d7_r <= 0:
            h5_r = 0.0  # exhausted week pauses the session regardless of the 5h meter
        return h5_r, d7_r
    except Exception:
        warn("quota_store: could not compute claude remaining quota")
        return None, None


ETA_WINDOW_S = 90 * 60  # pace is measured over the last 90 minutes
ETA_MIN_SPAN_S = 120
_SAMPLES_KEPT = 60
_IDE_SCAN_TTL_S = 30.0  # seconds a transcript scan stays fresh enough for routing
_RAT_CONVS_KEPT = 256  # recent RAT-metered agy conversation_ids excluded from IDE delta scan


def _conv_id_from_transcript(fp: str) -> str:
    """Extract `<conversation_id>` from `.../brain/<conversation_id>/.system_generated/logs/transcript.jsonl`."""
    parts = Path(fp).parts
    return parts[-4] if len(parts) >= 4 else ""


def _rat_conv_ids(entry: dict) -> list[str]:
    raw = entry.get("rat_conversations")
    return [c for c in raw if isinstance(c, str) and c] if isinstance(raw, list) else []


def _ide_delta(
    baseline: dict,
    current: dict[str, int],
    exclude_conversations: set[str] | frozenset[str] = frozenset(),
) -> int:
    """IDE tokens spent since `baseline`, skipping conversations already metered by RAT."""
    return sum(
        max(0, tok - int(baseline.get(fp, 0)))
        for fp, tok in current.items()
        if not exclude_conversations or _conv_id_from_transcript(fp) not in exclude_conversations
    )


class QuotaCache:
    """Quota reads and writes; mixed into `WorkspaceStore`, needs only `self.cfg`."""

    cfg: WakeupConfig

    def read_claude_limits(self) -> tuple[float | None, float | None]:
        """Return (five_hour_rem%, seven_day_rem%) from cached Claude rate limits."""
        return read_claude_limits_file(self.cfg.claude_limits_file)

    def save_claude_usage(self, snap: dict[str, float | int]) -> None:
        """Merge a live Claude usage snapshot (see `claude_usage_from_event`) into the cache."""
        save_claude_usage_file(self.cfg.claude_limits_file, snap)

    def claude_limits_age(self) -> int | None:
        """Seconds since the Claude snapshot was written, or None when there is none."""
        try:
            d = json.loads(self.cfg.claude_limits_file.read_text(encoding="utf-8"))
            return max(0, int(time.time()) - int(d["updated_at"]))
        except (OSError, ValueError, TypeError, KeyError):
            return None

    def read_agy_limits(self) -> dict[str, dict[str, int | float]]:
        p = self.cfg.agy_limits_file
        if not p.is_file():
            return {}
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else {}
        except Exception:
            warn("quota_store: unreadable agy limits file %s", p)
            return {}

    def _scan_ide_tokens(self) -> tuple[dict[str, int], dict[str, int]]:
        """Antigravity IDE token totals by family, memoized for `_IDE_SCAN_TTL_S`: one routing decision asks for
        several lanes, and each uncached scan reads every transcript (about 0.14s on a busy machine)."""
        memo = getattr(self, "_ide_scan_memo", None)
        now = time.monotonic()
        if memo is not None and (now - memo[0]) < _IDE_SCAN_TTL_S:
            return memo[1]
        result = self._scan_ide_tokens_uncached()
        self._ide_scan_memo = (now, result)  # type: ignore[attr-defined]
        return result

    def _scan_ide_tokens_uncached(self) -> tuple[dict[str, int], dict[str, int]]:
        """Scan Antigravity IDE transcript.jsonl files (last 7d) for per-file token totals by family."""
        cutoff = time.time() - 7 * 86400
        claude_map: dict[str, int] = {}
        gemini_map: dict[str, int] = {}
        transcripts = (
            fp
            for root in _antigravity_brain_roots()
            for fp in root.glob("*/.system_generated/logs/transcript.jsonl")
        )
        for fp in transcripts:
            try:
                if fp.stat().st_mtime < cutoff:
                    continue
                c_sum = g_sum = 0
                for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if "PLANNER_RESPONSE" not in ln:
                        continue
                    try:
                        o = json.loads(ln)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(o, dict) or o.get("type") != "PLANNER_RESPONSE":
                        continue
                    # Weighted effective tokens (cache_read weighted 0.1x to reflect actual quota burn)
                    tok = int(o.get("input_tokens") or 0) + int(o.get("output_tokens") or 0) + int((o.get("cache_read_tokens") or 0) * 0.1)
                    if tok <= 0:
                        continue
                    m = str(o.get("model") or "").lower()
                    if "claude" in m or "gpt" in m:
                        c_sum += tok
                    else:
                        g_sum += tok
                if c_sum:
                    claude_map[str(fp)] = c_sum
                if g_sum:
                    gemini_map[str(fp)] = g_sum
            except Exception:
                warn("quota_store: token scan failed for %s", fp)
                continue
        return claude_map, gemini_map

    def write_agy_limit(
        self,
        lane: str,
        seven_day_rem: int,
        five_hour_rem: int | None = None,
        *,
        seven_day_resets_at: int | None = None,
        five_hour_resets_at: int | None = None,
    ) -> None:
        """Store a lane's remaining % and, when `agy /usage` printed them, the epoch seconds each window reopens.
        A write without reset times drops the old ones: they belonged to the previous reading."""
        with file_lock(self.cfg.agy_limits_file):
            data = self.read_agy_limits()
            prev = data.get(lane) if isinstance(data.get(lane), dict) else {}
            new_7d = max(0, min(100, int(seven_day_rem)))
            new_5h = max(0, min(100, int(five_hour_rem))) if five_hour_rem is not None else None

            tpp_7d = int(prev.get("tokens_per_pct_7d") or DEFAULT_TOKENS_PER_PCT_7D)
            tpp_5h = int(prev.get("tokens_per_pct_5h") or DEFAULT_TOKENS_PER_PCT_5H)
            spent = int(prev.get("spent_tokens") or 0)
            prev_convs = _rat_conv_ids(prev)
            c_map, g_map = self._scan_ide_tokens_uncached()  # calibration baseline: never a memoized scan
            ide_baseline = c_map if lane == "agy-claude" else g_map
            if isinstance(prev.get("ide_baseline"), dict):
                spent += _ide_delta(prev["ide_baseline"], ide_baseline, set(prev_convs))  # the observed drop includes IDE spend

            prev_7d = prev.get("seven_day_rem")
            if isinstance(prev_7d, (int, float)) and spent >= 50_000 and prev_7d > new_7d:
                tpp_7d = max(50_000, int(spent / (prev_7d - new_7d)))
            prev_5h = prev.get("five_hour_rem")
            if new_5h is not None and isinstance(prev_5h, (int, float)) and spent >= 50_000 and prev_5h > new_5h:
                tpp_5h = max(20_000, int(spent / (prev_5h - new_5h)))

            entry: dict[str, object] = {
                "seven_day_rem": new_7d,
                "spent_tokens": 0,
                "tokens_per_pct_7d": tpp_7d,
                "tokens_per_pct_5h": tpp_5h,
                "ide_baseline": ide_baseline,
                "updated_at": int(time.time()),
            }
            if prev_convs:
                entry["rat_conversations"] = prev_convs[-_RAT_CONVS_KEPT:]
            if new_5h is not None:
                entry["five_hour_rem"] = new_5h
            elif isinstance(prev_5h, (int, float)):
                # Only the week was given: carry the 5h window as it stands now (spend since the last
                # reading included) and keep the time it reopens, rather than its stale starting value.
                now = int(time.time())
                _, eff_5h = self._effective_from_entry(lane, prev)
                entry["five_hour_rem"] = round(eff_5h, 2) if eff_5h is not None else int(prev_5h)
                h5_end = prev.get("five_hour_resets_at")
                if not isinstance(h5_end, (int, float)) and prev.get("updated_at"):
                    h5_end = int(prev["updated_at"]) + 5 * 3600
                if isinstance(h5_end, (int, float)) and h5_end > now and five_hour_resets_at is None:
                    five_hour_resets_at = int(h5_end)
            if isinstance(seven_day_resets_at, (int, float)):
                entry["seven_day_resets_at"] = int(seven_day_resets_at)
            if isinstance(five_hour_resets_at, (int, float)):
                entry["five_hour_resets_at"] = int(five_hour_resets_at)

            data[lane] = entry  # type: ignore[assignment]
            atomic_write_json(self.cfg.agy_limits_file, data)

    def write_claude_limit(self, seven_day_rem: float, five_hour_rem: float | None = None) -> None:
        """Persist calibrated or synced Claude remaining% as used% in `claude_limits.json`."""
        d7_rem = max(0.0, min(100.0, float(seven_day_rem)))
        d7_used: float = round(100.0 - d7_rem, 2)
        h5_used: float | None = None
        if five_hour_rem is not None:
            h5_rem = max(0.0, min(100.0, float(five_hour_rem)))
            h5_used = round(100.0 - h5_rem, 2)
        elif d7_rem <= 0.0:
            h5_used = 100.0
        else:
            h5_prev, _ = self.read_claude_limits()
            if h5_prev is not None:
                h5_used = round(100.0 - h5_prev, 2)
        now = int(time.time())
        out: dict[str, float | int | None] = {"five_hour_used": h5_used, "seven_day_used": d7_used}
        # Keep reset times Claude reported that are still ahead: without them a calibrated
        # "week used up" reading would stay at 0% for seven days after the real reset.
        try:
            prev = json.loads(self.cfg.claude_limits_file.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError, KeyError):
            prev = {}
        if isinstance(prev, dict):
            for key in ("five_hour_resets_at", "seven_day_resets_at"):
                at = prev.get(key)
                if isinstance(at, (int, float)) and at > now:
                    out[key] = int(at)
        out["updated_at"] = now
        atomic_write_json(self.cfg.claude_limits_file, out)

    def read_credits(self) -> int | None:
        data = self.read_agy_limits()
        c = data.get("_credits")
        if isinstance(c, dict) and isinstance(c.get("remaining"), (int, float)):
            spent = int(c.get("spent_tokens") or 0)
            # Conservative rough decay: ~1 credit per 50k overflow tokens (self-calibratable)
            return max(0, int(c["remaining"]) - (spent // 50_000))
        return None

    def write_credits(self, remaining: int) -> None:
        with file_lock(self.cfg.agy_limits_file):
            data = self.read_agy_limits()
            data["_credits"] = {"remaining": max(0, int(remaining)), "spent_tokens": 0, "updated_at": int(time.time())}  # type: ignore[assignment]
            atomic_write_json(self.cfg.agy_limits_file, data)

    def record_agy_usage(
        self,
        lane: str,
        tokens: int | None,
        *,
        conversation_id: str | None = None,
    ) -> None:
        with file_lock(self.cfg.agy_limits_file):
            if not tokens or tokens <= 0 or lane not in ("agy-claude", "agy-gemini"):
                return
            data = self.read_agy_limits()
            entry = data.get(lane)
            if not isinstance(entry, dict):
                return
            if conversation_id:
                convs = _rat_conv_ids(entry)
                if conversation_id not in convs:
                    convs.append(conversation_id)
                entry["rat_conversations"] = convs[-_RAT_CONVS_KEPT:]
            if self._roll_agy_windows(lane, entry, int(time.time())):
                data[lane] = entry
                atomic_write_json(self.cfg.agy_limits_file, data)
            d7_before, _ = self._effective_from_entry(lane, entry)
            entry["spent_tokens"] = int(entry.get("spent_tokens") or 0) + int(tokens)
            data[lane] = entry
            # If lane is already at 0% included quota, overflow burns AI Credits
            if d7_before is not None and d7_before <= 0.0 and isinstance(data.get("_credits"), dict):
                data["_credits"]["spent_tokens"] = int(data["_credits"].get("spent_tokens") or 0) + int(tokens)
            atomic_write_json(self.cfg.agy_limits_file, data)

    def _roll_agy_windows(self, lane: str, entry: dict, now: int) -> bool:
        """Start a fresh window once its reset time has passed, so spend after the reset counts.

        Without this the lane reads 100% forever after the printed reset time, whatever it spends.
        RAT and IDE spend so far is folded into the 7-day base before `spent_tokens` restarts at zero, and the
        IDE baseline moves to now. Reset times roll forward by whole windows. Returns True if changed."""
        d7_reset = entry.get("seven_day_resets_at")
        h5_reset = entry.get("five_hour_resets_at")
        if not isinstance(h5_reset, (int, float)) and isinstance(entry.get("five_hour_rem"), (int, float)):
            h5_reset = int(entry["updated_at"]) + 5 * 3600 if entry.get("updated_at") else None
        week_over = isinstance(d7_reset, (int, float)) and now >= d7_reset
        h5_over = isinstance(h5_reset, (int, float)) and now >= h5_reset
        if not (week_over or h5_over):
            return False
        spent = int(entry.get("spent_tokens") or 0)
        ide_now: dict[str, int] | None = None
        if isinstance(entry.get("ide_baseline"), dict):
            c_map, g_map = self._scan_ide_tokens_uncached()
            ide_now = c_map if lane == "agy-claude" else g_map
            spent += _ide_delta(entry["ide_baseline"], ide_now, set(_rat_conv_ids(entry)))  # IDE spend since the baseline counts too
        tpp_7d = max(1, int(entry.get("tokens_per_pct_7d") or DEFAULT_TOKENS_PER_PCT_7D))
        if week_over:
            entry["seven_day_rem"] = 100
            entry["five_hour_rem"] = 100
            nxt = int(d7_reset)
            while nxt <= now:
                nxt += 7 * 86400
            entry["seven_day_resets_at"] = nxt
            entry.pop("five_hour_resets_at", None)
        else:
            base_7d = entry.get("seven_day_rem")
            if isinstance(base_7d, (int, float)):
                entry["seven_day_rem"] = round(max(0.0, min(100.0, float(base_7d) - spent / tpp_7d)), 2)
            entry["five_hour_rem"] = 100
        if h5_over or week_over:
            nxt5 = int(h5_reset) if isinstance(h5_reset, (int, float)) else now
            while nxt5 <= now:
                nxt5 += 5 * 3600
            entry["five_hour_resets_at"] = nxt5
        if ide_now is not None:
            entry["ide_baseline"] = ide_now
        entry["spent_tokens"] = 0
        return True

    def _effective_from_entry(self, lane: str, entry: dict) -> tuple[float | None, float | None]:
        base_7d = entry.get("seven_day_rem")
        base_5h = entry.get("five_hour_rem")
        spent = int(entry.get("spent_tokens") or 0)

        # Auto-sync delta tokens spent in external Antigravity IDE/CLI sessions since calibration watermark
        ide_base = entry.get("ide_baseline")
        if isinstance(ide_base, dict):
            c_map, g_map = self._scan_ide_tokens()
            spent += _ide_delta(ide_base, c_map if lane == "agy-claude" else g_map, set(_rat_conv_ids(entry)))

        tpp_7d = max(1, int(entry.get("tokens_per_pct_7d") or DEFAULT_TOKENS_PER_PCT_7D))
        tpp_5h = max(1, int(entry.get("tokens_per_pct_5h") or DEFAULT_TOKENS_PER_PCT_5H))
        now = int(time.time())
        age_s = max(0, now - int(entry.get("updated_at") or 0))
        d7_reset = entry.get("seven_day_resets_at")
        h5_reset = entry.get("five_hour_resets_at")
        week_reset = isinstance(d7_reset, (int, float)) and now >= d7_reset

        eff_7d: float | None = None
        if isinstance(base_7d, (int, float)):
            eff_7d = 100.0 if week_reset else max(0.0, min(100.0, float(base_7d) - (spent / tpp_7d)))
        eff_5h: float | None = None
        if isinstance(base_5h, (int, float)):
            if isinstance(h5_reset, (int, float)):
                # agy printed when the 5h window reopens: trust that over the age rule below.
                h5_open = now >= h5_reset
            else:
                h5_open = age_s >= 5 * 3600
            if week_reset:
                eff_5h = 100.0  # a new week starts with a fresh 5h window too
            elif eff_7d is not None and eff_7d <= 0:
                eff_5h = 0.0  # an exhausted week pauses the 5h window; age alone must not refill it to 100%
            elif h5_open:
                eff_5h = 100.0
            else:
                eff_5h = max(0.0, min(100.0, float(base_5h) - (spent / tpp_5h)))
        return eff_7d, eff_5h

    def effective_agy_quota(self, lane: str) -> tuple[float | None, float | None]:
        data = self.read_agy_limits()
        entry = data.get(lane)
        if not isinstance(entry, dict):
            return None, None
        return self._effective_from_entry(lane, entry)

    # ── Run-out time: recent samples give the pace ──────────────────────────

    def _samples_file(self) -> Path:
        return self.cfg.state_dir / "quota_samples.json"

    def _all_samples(self) -> dict[str, list[list[float | None]]]:
        try:
            d = json.loads(self._samples_file().read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else {}
        except FileNotFoundError:
            return {}
        except Exception:
            warn("quota_store: unreadable quota samples file")
            return {}

    def quota_samples(self, pool: str) -> list[list[float | None]]:
        """[[time, 5h left %, 7d left %], ...] for one pool, oldest first."""
        return list(self._all_samples().get(pool) or [])

    def record_quota_sample(self, pool: str, h5: float | None, d7: float | None, now: float | None = None) -> None:
        """Keep a pool's remaining % when it changed since the last sample."""
        if h5 is None and d7 is None:
            return
        data = self._all_samples()
        rows = list(data.get(pool) or [])
        if rows and rows[-1][1:] == [h5, d7]:
            return
        rows.append([now if now is not None else time.time(), h5, d7])
        data[pool] = rows[-_SAMPLES_KEPT:]
        atomic_write_json(self._samples_file(), data)

    def quota_eta(self, pool: str, now: float | None = None) -> float | None:
        """Seconds until the pool's 5h quota (7d when there is no 5h) runs out at the recent pace, or None
        when the last 90 minutes show no measurable drop. A rise means the window reset: count from there."""
        now = now if now is not None else time.time()
        rows = [r for r in self.quota_samples(pool) if now - float(r[0]) <= ETA_WINDOW_S]
        col = 1 if rows and all(r[1] is not None for r in rows) else 2
        pts = [(float(r[0]), float(r[col])) for r in rows if r[col] is not None]
        for i in range(len(pts) - 1, 0, -1):
            if pts[i][1] > pts[i - 1][1]:
                pts = pts[i:]
                break
        if len(pts) < 2:
            return None
        (t0, v0), (t1, v1) = pts[0], pts[-1]
        if t1 - t0 < ETA_MIN_SPAN_S or v0 <= v1:
            return None
        return v1 / ((v0 - v1) / (t1 - t0))
