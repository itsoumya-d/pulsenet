import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LakehouseQualityPipeline, computeRecordHash } from '../dist/index.mjs';

test('test_scd_type2_lifecycle_normal: manages SCD Type 2 dimension versioning with immutable history', () => {
  const pipeline = new LakehouseQualityPipeline();
  const existingDimension = [];

  const initialRecord = {
    customerId: 'cust-101',
    tier: 'standard',
    region: 'APAC',
    creditScore: 680,
  };

  const t1 = '2026-11-29T10:00:00.000Z';
  const updated1 = pipeline.processScdType2(
    existingDimension,
    [initialRecord],
    'customerId',
    ['tier', 'region', 'creditScore'],
    'batch-init-01',
    t1
  );

  assert.equal(updated1.length, 1);
  assert.equal(updated1[0].id, 'cust-101-v1');
  assert.equal(updated1[0].version, 1);
  assert.equal(updated1[0].isCurrent, true);
  assert.equal(updated1[0].effectiveFrom, t1);
  assert.equal(updated1[0].effectiveTo, null);
  assert.equal(updated1[0].attributes.tier, 'standard');

  // Second batch: customer upgraded to 'enterprise' tier
  const t2 = '2026-11-29T12:00:00.000Z';
  const changedRecord = {
    customerId: 'cust-101',
    tier: 'enterprise',
    region: 'APAC',
    creditScore: 740,
  };

  const updated2 = pipeline.processScdType2(
    updated1,
    [changedRecord],
    'customerId',
    ['tier', 'region', 'creditScore'],
    'batch-upgrade-02',
    t2
  );

  assert.equal(updated2.length, 2);

  const v1 = updated2.find((r) => r.version === 1);
  const v2 = updated2.find((r) => r.version === 2);

  assert.ok(v1);
  assert.ok(v2);

  // V1 is expired
  assert.equal(v1.isCurrent, false);
  assert.equal(v1.effectiveFrom, t1);
  assert.equal(v1.effectiveTo, t2);
  assert.equal(v1.attributes.tier, 'standard');

  // V2 is current
  assert.equal(v2.isCurrent, true);
  assert.equal(v2.effectiveFrom, t2);
  assert.equal(v2.effectiveTo, null);
  assert.equal(v2.attributes.tier, 'enterprise');
  assert.equal(v2.version, 2);
  assert.notEqual(v1.recordHash, v2.recordHash);
});

test('test_empty_batch_handling: returns zero counts on empty input without side-effects', () => {
  const pipeline = new LakehouseQualityPipeline([
    { field: 'id', rule: 'not_null', errorMessage: 'id required' },
  ]);

  const res = pipeline.validateAndEnrich([], 'batch-empty-99');
  assert.equal(res.totalProcessed, 0);
  assert.equal(res.validRecords.length, 0);
  assert.equal(res.quarantinedCount, 0);

  const scd = pipeline.processScdType2([], [], 'id', ['name'], 'batch-empty-99');
  assert.deepEqual(scd, []);
});

test('test_malformed_record_rejection: quarantines non-object inputs and throws on invalid arguments', () => {
  const pipeline = new LakehouseQualityPipeline();

  // Invalid batchId throws
  assert.throws(() => {
    pipeline.validateAndEnrich([{ a: 1 }], '');
  }, /Invalid batchId/);

  // Invalid records input throws
  assert.throws(() => {
    pipeline.validateAndEnrich(null, 'batch-1');
  }, /records must be an array/);

  // Non-object records inside array are quarantined
  const res = pipeline.validateAndEnrich(['not an object', null, 42], 'batch-malformed');
  assert.equal(res.totalProcessed, 3);
  assert.equal(res.validRecords.length, 0);
  assert.equal(res.quarantinedCount, 3);
  assert.match(res.quarantinedRecords[0].errors[0], /valid non-null object/);

  // Missing entity key in SCD throws
  assert.throws(() => {
    pipeline.processScdType2([], [{ name: 'Missing Key' }], 'missingKeyId', ['name'], 'batch-err');
  }, /Missing or empty key field/);
});

test('test_boundary_zero_range_values: validates numeric boundary limits correctly', () => {
  const pipeline = new LakehouseQualityPipeline([
    { field: 'latencyMs', rule: 'range', min: 0, max: 5000, errorMessage: '' },
  ]);

  // Exact boundaries: 0 (min) and 5000 (max) should pass
  const boundaryBatch = [
    { id: 'b1', latencyMs: 0 },
    { id: 'b2', latencyMs: 5000 },
    { id: 'b3', latencyMs: -0.01 },
    { id: 'b4', latencyMs: 5000.1 },
  ];

  const res = pipeline.validateAndEnrich(boundaryBatch, 'batch-boundaries');
  assert.equal(res.validRecords.length, 2);
  assert.equal(res.validRecords[0].latencyMs, 0);
  assert.equal(res.validRecords[1].latencyMs, 5000);

  assert.equal(res.quarantinedCount, 2);
  assert.match(res.quarantinedRecords[0].errors[0], /below minimum 0/);
  assert.match(res.quarantinedRecords[1].errors[0], /exceeds maximum 5000/);
});

test('test_quality_gate_quarantine_failure: quarantines records failing regex or null checks with explicit errors', () => {
  const pipeline = new LakehouseQualityPipeline([
    { field: 'userId', rule: 'not_null', errorMessage: 'userId is mandatory' },
    { field: 'email', rule: 'regex', pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$', errorMessage: 'email format invalid' },
  ]);

  const batch = [
    { userId: 'usr-valid', email: 'engineer@databricks.local' },
    { userId: '', email: 'missing-user@databricks.local' },
    { userId: 'usr-bad-email', email: 'not-an-email' },
    { userId: null, email: null },
  ];

  const res = pipeline.validateAndEnrich(batch, 'batch-quality-gate');
  assert.equal(res.validRecords.length, 1);
  assert.equal(res.validRecords[0].userId, 'usr-valid');
  assert.equal(res.validRecords[0]._batchId, 'batch-quality-gate');

  assert.equal(res.quarantinedCount, 3);
  assert.ok(res.quarantinedRecords.some((q) => q.errors.includes('userId is mandatory')));
  assert.ok(res.quarantinedRecords.some((q) => q.errors.includes('email format invalid')));
});

test('test_temporal_history_invariant: guarantees single active record and sequential versions across N updates', () => {
  const pipeline = new LakehouseQualityPipeline();
  let dimension = [];

  const timestamps = [
    '2026-11-29T01:00:00.000Z',
    '2026-11-29T02:00:00.000Z',
    '2026-11-29T03:00:00.000Z',
    '2026-11-29T04:00:00.000Z',
  ];

  for (let i = 0; i < timestamps.length; i++) {
    dimension = pipeline.processScdType2(
      dimension,
      [{ entityId: 'E1', status: `state_${i + 1}` }],
      'entityId',
      ['status'],
      `batch-${i + 1}`,
      timestamps[i]
    );
  }

  // Exactly 4 versions created
  assert.equal(dimension.length, 4);

  // Exactly 1 current record
  const currentRecords = dimension.filter((r) => r.isCurrent);
  assert.equal(currentRecords.length, 1);
  assert.equal(currentRecords[0].version, 4);
  assert.equal(currentRecords[0].effectiveTo, null);

  // Versions are strictly 1..4
  for (let i = 0; i < 4; i++) {
    const rec = dimension[i];
    assert.equal(rec.version, i + 1);
    if (i < 3) {
      assert.equal(rec.isCurrent, false);
      assert.equal(rec.effectiveTo, timestamps[i + 1]);
    }
  }

  // Idempotent test: submitting identical status does not create version 5
  const duplicate = pipeline.processScdType2(
    dimension,
    [{ entityId: 'E1', status: 'state_4' }],
    'entityId',
    ['status'],
    'batch-noop',
    '2026-11-29T05:00:00.000Z'
  );
  assert.equal(duplicate.length, 4);
});

test('test_delta_maintenance_planning: generates OPTIMIZE and VACUUM directives based on table metrics', () => {
  const pipeline = new LakehouseQualityPipeline(
    [],
    {
      tableName: 'gold_user_engagement',
      partitionBy: ['region'],
      optimizeTarget: 'Z_ORDER',
      zOrderColumns: ['userId', 'eventDate'],
      vacuumRetentionHours: 168,
    }
  );

  const healthyStats = { totalFiles: 100, fragmentedFiles: 5, oldestFileHours: 48 };
  const directives1 = pipeline.generateMaintenancePlan(healthyStats);
  assert.equal(directives1.shouldOptimize, false);
  assert.equal(directives1.shouldVacuum, false);

  const fragmentedStats = { totalFiles: 100, fragmentedFiles: 25, oldestFileHours: 200 };
  const directives2 = pipeline.generateMaintenancePlan(fragmentedStats);
  assert.equal(directives2.shouldOptimize, true);
  assert.equal(directives2.optimizeCommand, 'OPTIMIZE gold_user_engagement ZORDER BY (userId, eventDate)');
  assert.equal(directives2.shouldVacuum, true);
  assert.equal(directives2.vacuumCommand, 'VACUUM gold_user_engagement RETAIN 168 HOURS');
});
