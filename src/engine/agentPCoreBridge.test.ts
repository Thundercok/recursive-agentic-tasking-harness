import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOverallHealth,
  formatQuotaCompact,
  formatQuotaEtaCompact,
  formatTokensCompact,
  formatVitalsCompact,
  mapVitalsLevelToHealth,
  normalizeAgentPCoreEvolve,
  normalizeAgentPCoreHistory,
  normalizeAgentPCoreStatus,
  normalizeAgentPCoreVitals,
  resolveActiveRuntime,
  validateRaceLanes,
} from './agentPCoreBridge';

test('maps vitals levels to explicit ok/drifting/rot health states', () => {
  assert.equal(mapVitalsLevelToHealth('green'), 'ok');
  assert.equal(mapVitalsLevelToHealth('yellow'), 'drifting');
  assert.equal(mapVitalsLevelToHealth('red'), 'rot');

  assert.equal(
    computeOverallHealth([
      {
        source: 'claude',
        context_tokens: 40000,
        context_limit: 200000,
        context_pct: 20,
        remaining_pct: 80,
        compactions: 0,
        corrections: 0,
        level: 'green',
      },
      {
        source: 'antigravity',
        context_tokens: 420000,
        context_limit: 640000,
        context_pct: 65.6,
        remaining_pct: 34.4,
        compactions: 1,
        corrections: 2,
        level: 'yellow',
      },
    ]),
    'drifting'
  );
});

test('formats quota strings accurately for exact, estimated, local unlimited, and offline runtimes', () => {
  assert.equal(
    formatQuotaCompact({
      name: 'claude',
      available: true,
      healthy: true,
      note: 'ready',
      d7_rem: 82,
      h5_rem: 91,
      quota_source: 'exact',
      quota_age_seconds: 120,
    }),
    '7d 82% · 5h 91%'
  );

  assert.equal(
    formatQuotaCompact({
      name: 'agy-claude',
      available: true,
      healthy: true,
      note: 'ready',
      d7_rem: 64.4,
      h5_rem: null,
      quota_source: 'estimated',
      quota_age_seconds: 300,
    }),
    '7d ~64%'
  );

  assert.equal(
    formatQuotaCompact({
      name: 'ollama',
      available: true,
      healthy: true,
      note: '∞ local',
      d7_rem: null,
      h5_rem: null,
      quota_source: 'unlimited',
      quota_age_seconds: null,
    }),
    '∞ local'
  );

  assert.equal(
    formatQuotaCompact({
      name: 'gemini',
      available: false,
      healthy: false,
      note: 'not installed',
      d7_rem: null,
      h5_rem: null,
      quota_source: 'none',
      quota_age_seconds: null,
    }),
    'off'
  );
});

test('validates race lane allowlist and minimum/maximum bounds', () => {
  const ok = validateRaceLanes(['agy-claude', 'ollama', 'ollama']);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.lanes, ['agy-claude', 'ollama']);
  }

  const tooFew = validateRaceLanes(['ollama']);
  assert.equal(tooFew.ok, false);

  const badLane = validateRaceLanes(['ollama', 'rm -rf /']);
  assert.equal(badLane.ok, false);
});

test('normalizes status, vitals, history, and evolve payloads safely with honest offline defaults', () => {
  const offline = normalizeAgentPCoreStatus(null);
  assert.equal(offline.available, false);
  assert.equal(offline.runtimes.length, 0);

  const status = normalizeAgentPCoreStatus({
    available: true,
    auto_triage: true,
    local_model: 'qwen2.5:7b',
    route: { agent: 'agy-claude', reason: 'auto', triaged_local: false },
    runtimes: [
      {
        name: 'agy-claude',
        available: true,
        healthy: true,
        note: '7d ~72%',
        d7_rem: 72,
        h5_rem: 85,
        quota_source: 'estimated',
      },
      {
        name: 'ollama',
        available: true,
        healthy: true,
        note: '∞ local',
        quota_source: 'unlimited',
      },
    ],
  });
  assert.equal(resolveActiveRuntime(status, 'auto')?.name, 'agy-claude');
  assert.equal(resolveActiveRuntime(status, 'ollama')?.name, 'ollama');

  const vitals = normalizeAgentPCoreVitals({
    available: true,
    sessions: [
      {
        source: 'claude',
        context_tokens: 102000,
        context_limit: 200000,
        context_pct: 51,
        remaining_pct: 49,
        compactions: 0,
        corrections: 1,
        level: 'green',
      },
    ],
  });
  assert.equal(formatVitalsCompact(vitals), 'C:49%');
  assert.equal(vitals.overall, 'ok');

  const hist = normalizeAgentPCoreHistory({
    available: true,
    entries: [
      {
        task_id: 'wakeup-ollama-abc123',
        agent: 'ollama',
        version: 'qwen2.5:7b',
        tokens: 1420,
        seconds: 3.4,
        verdict: 'verified',
        raw_log_paths: ['/tmp/wakeup-ollama-abc123.json'],
        timestamp: '2026-12-04T09:00:00Z',
      },
    ],
  });
  assert.equal(hist.entries.length, 1);
  assert.equal(formatTokensCompact(hist.entries[0].tokens), '1.4k');

  const evolve = normalizeAgentPCoreEvolve({
    available: true,
    total_runs: 5,
    by_agent: {
      ollama: { runs: 3, verified_pct: 100, rejected: 0, avg_seconds: 2.1, avg_tokens: 900 },
    },
    corrected_count: 1,
    wasted_cloud_count: 0,
    recommendations: ['Keep auto-triage ON'],
  });
  assert.equal(evolve.by_agent.length, 1);
  assert.equal(evolve.by_agent[0].agent, 'ollama');
  assert.equal(evolve.by_agent[0].verified_pct, 100);
});

test('supports agy-orch lane, 5-signal chat_health, and token diet_savings from synced agent_p_core', () => {
  const raceCheck = validateRaceLanes(['agy-orch', 'ollama']);
  assert.equal(raceCheck.ok, true);
  if (raceCheck.ok) {
    assert.deepEqual(raceCheck.lanes, ['agy-orch', 'ollama']);
  }

  const status = normalizeAgentPCoreStatus({
    available: true,
    auto_triage: true,
    local_model: 'qwen3:4b-instruct',
    lean_mode: true,
    assist_mode: true,
    chat_health: {
      level: 'drifting',
      score: 68,
      syndrome: 'sludge',
      reason: 'Hidden tool output grew faster than visible text',
      prescription: 'Run /trim to drop sludge in-place',
      recommended_cmd: '/trim',
      burn_per_turn: 9200,
      est_turns_left: 6,
      signal_pct: 48,
      cache_hit_pct: 74,
      turn_count: 5,
      tokens_used: 46000,
      token_cap: 180000,
    },
    diet_savings: {
      lean_saved_tokens: 12000,
      cache_read_tokens: 8000,
      slice_saved_tokens: 3000,
      radar_saved_tokens: 6000,
      local_intercept_saved_tokens: 0,
      handoff_saved_tokens: 15000,
    },
    route: { agent: 'agy-orch', reason: 'pinned', triaged_local: false },
    runtimes: [
      {
        name: 'agy-orch',
        available: true,
        healthy: true,
        note: '7d ~80%',
        d7_rem: 80,
        h5_rem: 95,
        quota_source: 'estimated',
      },
    ],
  });

  assert.equal(resolveActiveRuntime(status, 'agy-orch')?.name, 'agy-orch');
  assert.equal(status.chat_health?.syndrome, 'sludge');
  assert.equal(status.chat_health?.score, 68);
  assert.equal(status.chat_health?.recommended_cmd, '/trim');
  assert.equal(status.diet_savings?.total_saved_tokens, 44000);
});

test('normalizes runtime eta_seconds and formats compact run-out ETA cleanly', () => {
  const status = normalizeAgentPCoreStatus({
    available: true,
    runtimes: [
      {
        name: 'claude',
        available: true,
        healthy: true,
        note: 'ready',
        d7_rem: 70,
        h5_rem: 45,
        quota_source: 'exact',
        eta_seconds: 5400,
      },
      {
        name: 'ollama',
        available: true,
        healthy: true,
        note: '∞ local',
        quota_source: 'unlimited',
        eta_seconds: null,
      },
    ],
  });

  assert.equal(status.runtimes[0].eta_seconds, 5400);
  assert.equal(status.runtimes[1].eta_seconds, null);
  assert.equal(formatQuotaEtaCompact(25), '<1m left');
  assert.equal(formatQuotaEtaCompact(1800), '~30m left');
  assert.equal(formatQuotaEtaCompact(5400), '~1.5h left');
  assert.equal(formatQuotaEtaCompact(14400), '~4h left');
  assert.equal(formatQuotaEtaCompact(172800), '~2d left');
  assert.equal(formatQuotaEtaCompact(null), null);
  assert.equal(formatQuotaEtaCompact(-10), null);
  assert.equal(formatQuotaEtaCompact(20 * 86400), null);
});
