import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DataGovernanceAuditor, auditPipelineGovernance } from '../dist/index.mjs';

const VALID_LINEAGE = {
  datasetId: 'curated_events_gold',
  sourceUri: 's3://lakehouse/bronze/events',
  owner: 'data-platform-team',
  classification: 'internal',
  retentionDays: 90,
  allowRawPii: false,
};

test('test_governance_audit_normal_passes: validates lineage, PII absence, retention, and cohort parity', async () => {
  const records = [
    { region: 'SG', approved: true, latencyMs: 120 },
    { region: 'SG', approved: true, latencyMs: 110 },
    { region: 'SG', approved: true, latencyMs: 130 },
    { region: 'SG', approved: true, latencyMs: 125 },
    { region: 'SG', approved: false, latencyMs: 140 },
    { region: 'MY', approved: true, latencyMs: 115 },
    { region: 'MY', approved: true, latencyMs: 118 },
    { region: 'MY', approved: true, latencyMs: 122 },
    { region: 'MY', approved: true, latencyMs: 128 },
    { region: 'MY', approved: false, latencyMs: 135 },
  ];

  const report = await auditPipelineGovernance(records, VALID_LINEAGE, {
    cohortField: 'region',
    outcomeField: 'approved',
    minParityRatio: 0.8,
    maxRetentionDays: 365,
  });

  assert.equal(report.passed, true);
  assert.equal(report.controlsTotal, 4);
  assert.equal(report.controlsPassed, 4);
  assert.equal(report.findings.length, 0);
  assert.equal(report.auditHash.length, 64);
});

test('test_governance_audit_empty_records_throws: rejects empty dataset with actionable error', async () => {
  await assert.rejects(
    () => auditPipelineGovernance([], VALID_LINEAGE, { cohortField: 'region', outcomeField: 'approved' }),
    /records must be a non-empty array/
  );
});

test('test_governance_audit_malformed_lineage_throws: rejects missing owner or invalid retention', async () => {
  await assert.rejects(
    () =>
      auditPipelineGovernance(
        [{ region: 'SG', approved: true }],
        { ...VALID_LINEAGE, owner: '   ' },
        { cohortField: 'region', outcomeField: 'approved' }
      ),
    /lineage\.owner must be a non-empty string/
  );

  await assert.rejects(
    () =>
      auditPipelineGovernance(
        [{ region: 'SG', approved: true }],
        { ...VALID_LINEAGE, retentionDays: 0 },
        { cohortField: 'region', outcomeField: 'approved' }
      ),
    /retentionDays must be a positive integer/
  );
});

test('test_governance_audit_boundary_parity_and_retention: exact threshold passes and violation fails', async () => {
  // SG: 5/5 = 1.0 positive rate; ID: 4/5 = 0.8 positive rate -> ratio = 0.80 (exact boundary)
  const records = [
    ...Array.from({ length: 5 }, () => ({ region: 'SG', approved: true })),
    ...Array.from({ length: 4 }, () => ({ region: 'ID', approved: true })),
    { region: 'ID', approved: false },
  ];

  const passReport = await auditPipelineGovernance(
    records,
    { ...VALID_LINEAGE, retentionDays: 365 },
    { cohortField: 'region', outcomeField: 'approved', minParityRatio: 0.8, maxRetentionDays: 365 }
  );
  assert.equal(passReport.passed, true);
  assert.equal(passReport.parityRatio, 0.8);

  const failReport = await auditPipelineGovernance(
    records,
    { ...VALID_LINEAGE, retentionDays: 366 },
    { cohortField: 'region', outcomeField: 'approved', minParityRatio: 0.85, maxRetentionDays: 365 }
  );
  assert.equal(failReport.passed, false);
  assert.equal(failReport.controlsPassed, 2);
  assert.ok(failReport.findings.some((f) => f.control === 'retention_policy'));
  assert.ok(failReport.findings.some((f) => f.control === 'cohort_parity'));
});

test('test_governance_audit_dependency_policy_failure_throws: surfaces clear error on policy loader timeout', async () => {
  const auditor = new DataGovernanceAuditor(async () => {
    throw new Error('upstream policy registry timed out after 3000ms');
  });

  await assert.rejects(
    () => auditor.audit([{ region: 'SG', approved: true }], VALID_LINEAGE, { cohortField: 'region', outcomeField: 'approved' }),
    /Governance policy load failed: upstream policy registry timed out/
  );
});

test('test_governance_audit_unmasked_pii_detected_and_blocked: flags raw email field when allowRawPii is false', async () => {
  const records = [
    { region: 'SG', approved: true, userEmail: 'alice@example.com' },
    { region: 'MY', approved: true, userEmail: 'bob@example.com' },
  ];

  const report = await auditPipelineGovernance(records, VALID_LINEAGE, {
    cohortField: 'region',
    outcomeField: 'approved',
  });
  assert.equal(report.passed, false);
  assert.ok(report.findings.some((f) => f.control === 'pii_redaction' && f.message.includes('userEmail')));
});

test('test_governance_audit_property_deterministic_digest_and_bounded_counts: invariant holds across replays', async () => {
  const records = [
    { region: 'SG', approved: true },
    { region: 'MY', approved: false },
  ];
  const opts = { cohortField: 'region', outcomeField: 'approved', minParityRatio: 0.8 };
  const first = await auditPipelineGovernance(records, VALID_LINEAGE, opts);
  const second = await auditPipelineGovernance(records, VALID_LINEAGE, opts);

  assert.equal(first.auditHash, second.auditHash);
  assert.ok(first.controlsPassed >= 0 && first.controlsPassed <= first.controlsTotal);
  assert.equal(first.controlsTotal, 4);
});
