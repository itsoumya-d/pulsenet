import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CohortExperimentError,
  segmentCustomerCohorts,
  scoreCustomerPropensity,
  evaluateCohortExperiment,
  runCohortExperimentPipeline,
} from '../dist/index.mjs';

const NOW = Date.UTC(2026, 11, 9);
const DAY = 86_400_000;

test('test_cohort_ab_normal: segments customers, scores propensity, and evaluates A/B uplift', async () => {
  const events = [
    { customerId: 'c1', timestampMs: NOW - DAY, amountCents: 12500, variant: 'treatment', converted: true },
    { customerId: 'c1', timestampMs: NOW - 2 * DAY, amountCents: 8900, variant: 'treatment', converted: true },
    { customerId: 'c1', timestampMs: NOW - 4 * DAY, amountCents: 6400, variant: 'treatment', converted: true },
    { customerId: 'c2', timestampMs: NOW - 3 * DAY, amountCents: 9500, variant: 'treatment', converted: true },
    { customerId: 'c3', timestampMs: NOW - 2 * DAY, amountCents: 7200, variant: 'treatment', converted: true },
    { customerId: 'c4', timestampMs: NOW - 45 * DAY, amountCents: 1500, variant: 'control', converted: false },
    { customerId: 'c5', timestampMs: NOW - 60 * DAY, amountCents: 1200, variant: 'control', converted: false },
    { customerId: 'c6', timestampMs: NOW - 20 * DAY, amountCents: 3100, variant: 'control', converted: true },
    { customerId: 'c7', timestampMs: NOW - 90 * DAY, amountCents: 900, variant: 'control', converted: false },
  ];
  const sent = [];
  const report = await runCohortExperimentPipeline(events, { referenceNowMs: NOW, sink: { publish: (r) => { sent.push(r); } } });
  assert.equal(report.totalEvents, 9);
  assert.equal(report.totalCustomers, 7);
  assert.equal(report.totalSpendCents, 51200);
  assert.equal(sent.length, 1);
  assert.equal(report.cohorts.find((c) => c.customerId === 'c1')?.segment, 'champions');
  assert.equal(report.cohorts.find((c) => c.customerId === 'c7')?.segment, 'dormant');
  assert.ok(report.experiment.absoluteLift > 0);
});

test('test_cohort_empty_input: returns neutral report on zero events', async () => {
  const report = await runCohortExperimentPipeline([], { referenceNowMs: NOW });
  assert.equal(report.totalEvents, 0);
  assert.equal(report.totalSpendCents, 0);
  assert.deepEqual(report.cohorts, []);
  assert.equal(report.experiment.pValue, 1);
});

test('test_cohort_malformed_input: rejects invalid ids, float cents, and unknown variants', () => {
  assert.throws(() => segmentCustomerCohorts(null, NOW), CohortExperimentError);
  assert.throws(() => segmentCustomerCohorts([{ customerId: '', timestampMs: NOW, amountCents: 100 }], NOW), /customerId/);
  assert.throws(() => segmentCustomerCohorts([{ customerId: 'c1', timestampMs: NOW, amountCents: 12.5 }], NOW), /integer cents/);
  assert.throws(() => evaluateCohortExperiment([{ customerId: 'c1', variant: 'bogus', converted: true }]), /variant/);
});

test('test_cohort_boundary_values: handles zero spend, same-day timestamp, and single arm', () => {
  const rows = segmentCustomerCohorts([{ customerId: 'c0', timestampMs: NOW, amountCents: 0 }], NOW);
  assert.equal(rows[0].recencyDays, 0);
  assert.ok(scoreCustomerPropensity(rows[0]) >= 0 && scoreCustomerPropensity(rows[0]) <= 1);
  const ab = evaluateCohortExperiment([{ customerId: 'c0', variant: 'control', converted: true }]);
  assert.equal(ab.control.conversionRate, 1);
  assert.equal(ab.pValue, 1);
});

test('test_cohort_dependency_failure: surfaces telemetry sink rejection clearly', async () => {
  const ev = [{ customerId: 'c1', timestampMs: NOW, amountCents: 1000, variant: 'treatment', converted: true }];
  await assert.rejects(
    () => runCohortExperimentPipeline(ev, { referenceNowMs: NOW, sink: { publish: async () => { throw new Error('sink timeout 500ms'); } } }),
    (e) => e instanceof CohortExperimentError && /sink failed.*500ms/i.test(e.message)
  );
});

test('test_cohort_invariants: integer spend conservation and permutation invariance hold', () => {
  const ev = [
    { customerId: 'u1', timestampMs: NOW - 2 * DAY, amountCents: 2500, variant: 'control', converted: false },
    { customerId: 'u2', timestampMs: NOW - 10 * DAY, amountCents: 4000, variant: 'treatment', converted: true },
    { customerId: 'u1', timestampMs: NOW - DAY, amountCents: 1500, variant: 'control', converted: true },
    { customerId: 'u3', timestampMs: NOW - 40 * DAY, amountCents: 500, variant: 'treatment', converted: false },
  ];
  const a = segmentCustomerCohorts(ev, NOW);
  const b = segmentCustomerCohorts([...ev].reverse(), NOW);
  assert.equal(a.reduce((s, r) => s + r.monetaryCents, 0), 8500);
  assert.deepEqual(a, b);
});
