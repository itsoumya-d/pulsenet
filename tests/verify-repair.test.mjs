import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadRubric,
  validateRubric,
  verifyPayload,
  repairPayload,
  verifyAndRepairLoop,
} from '../dist/index.mjs';

test('test_load_rubric_from_disk_and_weight_validation', () => {
  const rubric = loadRubric('rubric.json');
  assert.equal(rubric.passThreshold, 80);
  assert.equal(rubric.maxRounds, 3);
  const weightSum = rubric.checks.reduce((s, c) => s + c.weight, 0);
  assert.equal(weightSum, 100);

  assert.throws(() => {
    validateRubric({
      ...rubric,
      checks: rubric.checks.slice(0, 2),
    });
  }, /weights must sum to 100/);

  assert.throws(() => {
    validateRubric({
      ...rubric,
      maxRounds: 4,
    });
  }, /maxRounds/);
});

test('test_mechanical_repair_passes_under_threshold', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulsenet-vr-'));
  const ledgerPath = path.join(tmpDir, 'ledger.jsonl');

  const brokenPayload = {
    appId: '  ShopFront_App  ',
    period: { start: 1735689600000, end: 1735686000000 },
    pageViews: { '/home': 42, '/broken': -5 },
    events: { click_cta: 9 },
    sessions: { count: 10, avgDurationSec: -12, bounceRate: 1.35 },
    timing: { pageLoad: { p50: 120, p95: 340, p99: 610 } },
    referrers: undefined,
    devices: null,
    noiseLevel: -0.25,
  };

  const pre = verifyPayload(brokenPayload);
  assert.equal(pre.score, 25);
  assert.equal(pre.passed, false);

  const result = verifyAndRepairLoop(brokenPayload, { ledgerPath });
  assert.equal(result.initialScore, 25);
  assert.equal(result.finalScore, 100);
  assert.equal(result.passed, true);
  assert.equal(result.requiresHumanReview, false);
  assert.equal(result.roundsExecuted, 1);
  assert.ok(result.appliedFixes.length >= 5);

  assert.equal(result.payload.appId, 'shopfront_app');
  assert.equal(result.payload.sessions.bounceRate, 1);
  assert.equal(result.payload.sessions.avgDurationSec, 0);
  assert.equal(result.payload.noiseLevel, 0);
  assert.equal(result.payload.pageViews['/broken'], 0);
  assert.deepEqual(result.payload.referrers, {});
  assert.deepEqual(result.payload.devices, {});
  assert.ok(result.payload.period.start <= result.payload.period.end);

  // Input object must remain unmutated
  assert.equal(brokenPayload.appId, '  ShopFront_App  ');
  assert.equal(brokenPayload.sessions.bounceRate, 1.35);

  // Ledger JSONL must record one line per round
  const lines = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.round, 1);
  assert.equal(parsed.scoreBefore, 25);
  assert.equal(parsed.scoreAfter, 100);
  assert.equal(parsed.passed, true);
});

test('test_non_mechanical_fault_reported_not_guessed', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulsenet-vr-nonmech-'));
  const ledgerPath = path.join(tmpDir, 'ledger.jsonl');

  const piiAndQuantileFault = {
    appId: 'checkout-api',
    period: { start: 1735686000000, end: 1735689600000 },
    pageViews: { '/users/alice@example.com/profile': 3 },
    events: { purchase: 1 },
    sessions: { count: 4, avgDurationSec: 45, bounceRate: 0.25 },
    timing: { apiLatency: { p50: 420, p95: 180, p99: 600 } },
    referrers: { direct: 4 },
    devices: { desktop: 4 },
    noiseLevel: 0.5,
  };

  const result = verifyAndRepairLoop(piiAndQuantileFault, { ledgerPath });
  assert.equal(result.initialScore, 75);
  assert.equal(result.finalScore, 75);
  assert.equal(result.passed, false);
  assert.equal(result.requiresHumanReview, true);
  assert.equal(result.appliedFixes.length, 0);
  assert.ok(result.humanReport.some((msg) => msg.includes('telemetry_semantics')));
  assert.ok(result.humanReport.some((msg) => msg.includes('alice@example.com')));
  assert.ok(result.humanReport.some((msg) => msg.includes('quantile order violated')));

  // Non-mechanical faults must NEVER be altered or guessed away
  assert.equal(result.payload.pageViews['/users/alice@example.com/profile'], 3);
  assert.deepEqual(result.payload.timing.apiLatency, { p50: 420, p95: 180, p99: 600 });

  const lines = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.passed, false);
  assert.ok(entry.humanReport.length > 0);
});

test('test_empty_app_id_not_invented_and_mixed_mechanical_fixed', () => {
  const mixedPayload = {
    appId: '   ',
    period: { start: '1735686000000', end: '1735689600000' },
    pageViews: { '/home': 12 },
    events: {},
    sessions: { count: 2, avgDurationSec: 30, bounceRate: -0.4 },
    timing: {},
    referrers: undefined,
    devices: {},
    noiseLevel: 0.1,
  };

  const res = verifyAndRepairLoop(mixedPayload);
  assert.equal(res.passed, false);
  assert.equal(res.requiresHumanReview, true);
  assert.equal(res.payload.appId, '   ');
  assert.equal(res.payload.sessions.bounceRate, 0);
  assert.deepEqual(res.payload.referrers, {});
  assert.equal(typeof res.payload.period.start, 'number');
  assert.ok(res.humanReport.some((m) => m.includes('empty appId')));
});

test('test_valid_payload_short_circuits_and_rounds_capped', () => {
  const valid = {
    appId: 'docs-portal',
    period: { start: 1735686000000, end: 1735689600000 },
    pageViews: { '/docs': 18 },
    events: { search: 5 },
    sessions: { count: 10, avgDurationSec: 95, bounceRate: 0.3 },
    timing: { ttfb: { p50: 40, p95: 110, p99: 190 } },
    referrers: { 'example.org': 4 },
    devices: { desktop: 8, mobile: 2 },
    noiseLevel: 0.2,
  };

  const res = verifyAndRepairLoop(valid, { maxRounds: 5 });
  assert.equal(res.initialScore, 100);
  assert.equal(res.finalScore, 100);
  assert.equal(res.passed, true);
  assert.equal(res.roundsExecuted, 0);
  assert.equal(res.requiresHumanReview, false);

  const pre = verifyPayload(valid);
  const rep = repairPayload(valid, pre);
  assert.equal(rep.modified, false);
  assert.deepEqual(rep.appliedFixes, []);
});
