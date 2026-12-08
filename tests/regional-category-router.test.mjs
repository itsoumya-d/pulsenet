import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RegionalCategoryRouter, dispatchRegionalCategoryBatch } from '../dist/index.mjs';

const VALID_GB = {
  eventId: 'evt-gb-101', region: 'GB', category: 'teledermatology_triage',
  metricName: 'assessment_latency', value: 145, unit: 'ms',
  aiAssisted: true, aiConsentGranted: true, humanReviewed: true, recordedAtIso: '2026-12-08T10:00:00Z',
};
const VALID_DE = {
  eventId: 'evt-de-202', region: 'DE', category: 'pathway_routing',
  metricName: 'referral_count', value: 3, unit: 'count',
  aiAssisted: false, aiConsentGranted: false, humanReviewed: false, recordedAtIso: '2026-12-08T10:05:00Z',
};

test('test_regional_router_normal_eu_multi_category_dispatch', async () => {
  const gb = [];
  const de = [];
  const report = await dispatchRegionalCategoryBatch([VALID_GB, VALID_DE], {
    enabledCategories: { GB: ['teledermatology_triage'], DE: ['pathway_routing'] },
    subscriptions: [
      { topic: 'GB.teledermatology_triage', subscriberId: 'sub-gb', handler: (e) => { gb.push(e.eventId); } },
      { topic: 'DE.pathway_routing', subscriberId: 'sub-de', handler: (e) => { de.push(e.eventId); } },
    ],
  });
  assert.equal(report.publishedCount, 2);
  assert.equal(report.deadLetterCount, 0);
  assert.deepEqual(gb, ['evt-gb-101']);
  assert.deepEqual(de, ['evt-de-202']);
});

test('test_regional_router_empty_batch_throws', async () => {
  await assert.rejects(
    () => dispatchRegionalCategoryBatch([], { enabledCategories: { GB: ['teledermatology_triage'] } }),
    /events must be a non-empty array/
  );
});

test('test_regional_router_refuses_unitless_malformed_and_unconsented', async () => {
  let delivered = 0;
  const badBatch = [
    { ...VALID_GB, eventId: 'bad-1-unit', unit: '' },
    { ...VALID_GB, eventId: 'bad-2-neg', value: -1 },
    { ...VALID_GB, eventId: 'bad-3-nan', value: Number.NaN },
    { ...VALID_GB, eventId: 'bad-4-region', region: 'XX' },
    { ...VALID_GB, eventId: 'bad-5-consent', aiConsentGranted: false },
    { ...VALID_GB, eventId: 'bad-6-review', humanReviewed: false },
    { ...VALID_GB, eventId: 'bad-7-cat', category: 'unknown_category' },
    { ...VALID_GB, eventId: '   ' },
  ];
  const report = await dispatchRegionalCategoryBatch(badBatch, {
    enabledCategories: { GB: ['teledermatology_triage'] },
    subscriptions: [{ topic: 'GB.teledermatology_triage', subscriberId: 's', handler: () => { delivered += 1; } }],
  });
  assert.equal(delivered, 0);
  assert.equal(report.publishedCount, 0);
  assert.equal(report.deadLetterCount, 8);
  assert.ok(report.deadLetters.some((d) => d.eventId === 'bad-1-unit' && /unit/i.test(d.reason)));
  assert.ok(report.deadLetters.some((d) => d.eventId === 'bad-5-consent' && /consent/i.test(d.reason)));
  assert.ok(report.deadLetters.some((d) => d.eventId === 'bad-6-review' && /human/i.test(d.reason)));
});

test('test_regional_router_boundary_zero_metric_and_percent', async () => {
  const report = await dispatchRegionalCategoryBatch([
    { ...VALID_GB, eventId: 'b-zero', value: 0, unit: 'ms' },
    { ...VALID_GB, eventId: 'b-pct', value: 100, unit: 'percent' },
    { ...VALID_GB, eventId: 'b-over', value: 100.1, unit: 'percent' },
  ], { enabledCategories: { GB: ['teledermatology_triage'] } });
  assert.equal(report.publishedCount, 2);
  assert.equal(report.deadLetterCount, 1);
  assert.equal(report.deadLetters[0].eventId, 'b-over');
});

test('test_regional_router_dependency_subscriber_failure_and_timeout', async () => {
  const router = new RegionalCategoryRouter({ enabledCategories: { GB: ['teledermatology_triage'] }, subscriberTimeoutMs: 25 });
  router.subscribe('GB.teledermatology_triage', 'slow-sink', () => new Promise((r) => setTimeout(r, 80)));
  const nonStrict = await router.publishBatch([VALID_GB], { strictSubscribers: false });
  assert.equal(nonStrict.deliveryFailures.length, 1);
  assert.match(nonStrict.deliveryFailures[0].error, /timed out/i);

  const strictRouter = new RegionalCategoryRouter({ enabledCategories: { GB: ['teledermatology_triage'] } });
  strictRouter.subscribe('GB.teledermatology_triage', 'fail-sink', () => { throw new Error('SQS publish 503'); });
  await assert.rejects(() => strictRouter.publishBatch([VALID_GB], { strictSubscribers: true }), /subscriber fail-sink failed.*SQS publish 503/);
});

test('test_regional_router_idempotent_dedup_and_conservation_invariant', async () => {
  const router = new RegionalCategoryRouter({ enabledCategories: { GB: ['teledermatology_triage'], DE: ['pathway_routing'] } });
  const report = await router.publishBatch([VALID_GB, { ...VALID_GB }, VALID_DE, { ...VALID_GB, eventId: 'bad-u', unit: 'foo' }]);
  assert.equal(report.publishedCount, 2);
  assert.equal(report.duplicateSkippedCount, 1);
  assert.equal(report.deadLetterCount, 1);
  assert.equal(report.publishedCount + report.duplicateSkippedCount + report.deadLetterCount, report.totalEvents);
});
