import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCaseBrief,
  computePreviewHash,
  formatVerifierLabel,
  normalizeCaseReport,
} from './caseContract.ts';

describe('caseContract (docs/CONTRACT.md)', () => {
  it('builds a schema-compliant case_brief with deterministic preview_hash', () => {
    const fixedDate = new Date('2026-12-04T08:00:00.000Z');
    const brief = buildCaseBrief({
      question: 'Verify test coverage for agent_p_core verifier',
      evidence: [
        {
          path: 'agent_p_core/verifier.py:61',
          excerpt: 'verify_result checks raw stdout/stderr and git diff',
          score: 0.92,
        },
      ],
      attemptsTried: ['pytest tests/test_agent_p_core.py'],
      now: fixedDate,
    });

    assert.equal(brief.source, 'agent_p_ui');
    assert.equal(brief.created_at, '2026-12-04T08:00:00.000Z');
    assert.equal(brief.question, 'Verify test coverage for agent_p_core verifier');
    assert.equal(brief.evidence.length, 1);
    assert.equal(brief.evidence[0].path, 'agent_p_core/verifier.py:61');
    assert.deepEqual(brief.attempts_tried, ['pytest tests/test_agent_p_core.py']);
    assert.ok(brief.budget.max_steps >= 1);
    assert.ok(brief.budget.max_seconds > 0);
    assert.ok(brief.budget.max_tokens >= 1);
    assert.equal(brief.consent.approved_by_user, true);
    assert.equal(
      brief.consent.preview_hash,
      computePreviewHash('Verify test coverage for agent_p_core verifier|agent_p_core/verifier.py:61')
    );
  });

  it('normalizes a case_report and filters out claims lacking evidence_refs', () => {
    const report = normalizeCaseReport(
      {
        case_id: 'case-123',
        status: 'solved',
        answer: 'All verifier checks matched raw evidence.',
        claims: [
          { text: 'Exit code 0 observed', evidence_refs: ['raw:run-1'] },
          { text: 'Unsupported claim without refs', evidence_refs: [] },
        ],
        cost: {
          tokens: 412,
          seconds: 1.45,
          agents: [{ name: 'ollama', version: 'qwen2.5:7b' }],
        },
        verifier_verdict: {
          status: 'verified',
          unsupported_claims: [],
        },
      },
      'fallback-id'
    );

    assert.ok(report);
    assert.equal(report.case_id, 'case-123');
    assert.equal(report.status, 'solved');
    assert.equal(report.claims.length, 1);
    assert.equal(report.claims[0].evidence_refs[0], 'raw:run-1');
    assert.equal(report.cost.tokens, 412);
    assert.equal(report.cost.seconds, 1.45);
    assert.equal(report.cost.agents[0].name, 'ollama');
    assert.equal(report.verifier_verdict.status, 'verified');
    assert.equal(formatVerifierLabel(report.verifier_verdict.status), 'verified');
  });

  it('preserves rejected verdict and unsupported_claims from agent_p_core verifier', () => {
    const report = normalizeCaseReport(
      {
        case_id: 'case-bad',
        status: 'failed',
        answer: 'Claimed tests passed but stderr reported AssertionError.',
        claims: [],
        cost: { tokens: 120, seconds: 2.1, agents: [{ name: 'codex', version: '0.1' }] },
        verifier_verdict: {
          status: 'rejected',
          unsupported_claims: ['test_claim_contradicted: all tests passed'],
        },
      },
      'case-bad'
    );

    assert.ok(report);
    assert.equal(report.verifier_verdict.status, 'rejected');
    assert.equal(report.verifier_verdict.unsupported_claims.length, 1);
    assert.equal(formatVerifierLabel('low'), 'low evidence');
    assert.equal(formatVerifierLabel('rejected'), 'rejected');
  });
});
