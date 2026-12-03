// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.

export type DataClassification = 'public' | 'internal' | 'confidential' | 'restricted';

export interface LineageMetadata {
  datasetId: string;
  sourceUri: string;
  owner: string;
  classification: DataClassification;
  retentionDays: number;
  allowRawPii?: boolean;
}

export interface GovernanceAuditOptions {
  cohortField: string;
  outcomeField: string;
  minParityRatio?: number;
  maxRetentionDays?: number;
}

export interface GovernancePolicy {
  maxRetentionDays: number;
  minParityRatio: number;
  piiFieldPatterns: RegExp[];
}

export interface GovernanceFinding {
  control: 'lineage_metadata' | 'pii_redaction' | 'retention_policy' | 'cohort_parity';
  message: string;
  nextAction: string;
}

export interface GovernanceAuditReport {
  datasetId: string;
  passed: boolean;
  controlsTotal: number;
  controlsPassed: number;
  parityRatio: number;
  cohortRates: Record<string, number>;
  findings: GovernanceFinding[];
  auditHash: string;
}

export type PolicyLoaderFn = (lineage: LineageMetadata) => Promise<Partial<GovernancePolicy>> | Partial<GovernancePolicy>;

const DEFAULT_PII_PATTERNS: RegExp[] = [
  /email/i,
  /phone/i,
  /ssn/i,
  /passport/i,
  /national.?id/i,
];
const EMAIL_VALUE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_CLASSIFICATIONS: ReadonlySet<string> = new Set(['public', 'internal', 'confidential', 'restricted']);

function computeAuditDigest(payload: unknown): string {
  const serialized = JSON.stringify(payload);
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0x45d9f3b];
  return seeds
    .map((seed, idx) => {
      let h = (seed ^ idx) >>> 0;
      for (let i = 0; i < serialized.length; i++) {
        h ^= serialized.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return h.toString(16).padStart(8, '0');
    })
    .join('');
}

function validateLineage(lineage: LineageMetadata): void {
  if (!lineage || typeof lineage !== 'object') {
    throw new Error('lineage must be an object');
  }
  if (!lineage.datasetId || typeof lineage.datasetId !== 'string' || !lineage.datasetId.trim()) {
    throw new Error('lineage.datasetId must be a non-empty string');
  }
  if (!lineage.sourceUri || typeof lineage.sourceUri !== 'string' || !lineage.sourceUri.trim()) {
    throw new Error('lineage.sourceUri must be a non-empty string');
  }
  if (!lineage.owner || typeof lineage.owner !== 'string' || !lineage.owner.trim()) {
    throw new Error('lineage.owner must be a non-empty string');
  }
  if (!VALID_CLASSIFICATIONS.has(lineage.classification)) {
    throw new Error(`lineage.classification must be one of public, internal, confidential, restricted`);
  }
  if (!Number.isInteger(lineage.retentionDays) || lineage.retentionDays <= 0) {
    throw new Error('lineage.retentionDays must be a positive integer');
  }
}

export class DataGovernanceAuditor {
  private readonly policyLoader?: PolicyLoaderFn;

  constructor(policyLoader?: PolicyLoaderFn) {
    this.policyLoader = policyLoader;
  }

  async audit(
    records: Record<string, unknown>[],
    lineage: LineageMetadata,
    options: GovernanceAuditOptions
  ): Promise<GovernanceAuditReport> {
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error('records must be a non-empty array');
    }
    validateLineage(lineage);
    if (!options || !options.cohortField.trim() || !options.outcomeField.trim()) {
      throw new Error('options.cohortField and options.outcomeField must be non-empty strings');
    }

    let loadedPolicy: Partial<GovernancePolicy> = {};
    if (this.policyLoader) {
      try {
        loadedPolicy = (await this.policyLoader(lineage)) || {};
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Governance policy load failed: ${msg}`);
      }
    }

    const maxRetentionDays = options.maxRetentionDays ?? loadedPolicy.maxRetentionDays ?? 365;
    const minParityRatio = options.minParityRatio ?? loadedPolicy.minParityRatio ?? 0.8;
    const piiPatterns = loadedPolicy.piiFieldPatterns ?? DEFAULT_PII_PATTERNS;
    if (minParityRatio <= 0 || minParityRatio > 1) {
      throw new Error('minParityRatio must be in (0, 1]');
    }
    if (maxRetentionDays <= 0) {
      throw new Error('maxRetentionDays must be positive');
    }

    const findings: GovernanceFinding[] = [];

    // Control 1: Lineage & provenance completeness (validated above; record non-empty check)
    const lineageOk = true;

    // Control 2: PII redaction guardrail
    const offendingFields = new Set<string>();
    if (!lineage.allowRawPii) {
      for (const rec of records) {
        if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
          throw new Error('every record must be a plain object');
        }
        for (const [key, val] of Object.entries(rec)) {
          if (piiPatterns.some((re) => re.test(key)) || (typeof val === 'string' && EMAIL_VALUE_RE.test(val.trim()))) {
            offendingFields.add(key);
          }
        }
      }
    }
    const piiOk = offendingFields.size === 0;
    if (!piiOk) {
      findings.push({
        control: 'pii_redaction',
        message: `Unmasked PII fields detected: ${[...offendingFields].sort().join(', ')}`,
        nextAction: 'Mask or drop PII fields before lakehouse ingestion, or set allowRawPii only for approved restricted stores.',
      });
    }

    // Control 3: Retention policy bounds
    const retentionOk = lineage.retentionDays <= maxRetentionDays;
    if (!retentionOk) {
      findings.push({
        control: 'retention_policy',
        message: `retentionDays (${lineage.retentionDays}) exceeds maxRetentionDays (${maxRetentionDays})`,
        nextAction: `Reduce lineage.retentionDays to <= ${maxRetentionDays} or obtain a policy exception.`,
      });
    }

    // Control 4: Cohort parity / fairness slice coverage
    const counts: Record<string, { total: number; positive: number }> = {};
    for (const rec of records) {
      const cohortRaw = rec[options.cohortField];
      if (cohortRaw === undefined || cohortRaw === null || String(cohortRaw).trim() === '') {
        throw new Error(`Record missing cohortField '${options.cohortField}'`);
      }
      const cohort = String(cohortRaw);
      if (!counts[cohort]) {
        counts[cohort] = { total: 0, positive: 0 };
      }
      counts[cohort].total += 1;
      if (Boolean(rec[options.outcomeField])) {
        counts[cohort].positive += 1;
      }
    }

    const cohortRates: Record<string, number> = {};
    for (const [cohort, c] of Object.entries(counts)) {
      cohortRates[cohort] = Number((c.positive / c.total).toFixed(4));
    }
    const rates = Object.values(cohortRates);
    const maxRate = Math.max(...rates);
    const minRate = Math.min(...rates);
    const parityRatio = maxRate === 0 ? 1.0 : Number((minRate / maxRate).toFixed(4));
    const parityOk = parityRatio >= minParityRatio;
    if (!parityOk) {
      findings.push({
        control: 'cohort_parity',
        message: `Cohort parity ratio ${parityRatio} is below minParityRatio ${minParityRatio}`,
        nextAction: 'Inspect cohort slice distribution and sampling weights before publishing model/pipeline outputs.',
      });
    }

    const controlsPassed = [lineageOk, piiOk, retentionOk, parityOk].filter(Boolean).length;
    const auditHash = computeAuditDigest({
      datasetId: lineage.datasetId,
      controlsPassed,
      parityRatio,
      cohortRates,
      findings,
    });

    return {
      datasetId: lineage.datasetId,
      passed: controlsPassed === 4,
      controlsTotal: 4,
      controlsPassed,
      parityRatio,
      cohortRates,
      findings,
      auditHash,
    };
  }
}

export async function auditPipelineGovernance(
  records: Record<string, unknown>[],
  lineage: LineageMetadata,
  options: GovernanceAuditOptions
): Promise<GovernanceAuditReport> {
  return new DataGovernanceAuditor().audit(records, lineage, options);
}
