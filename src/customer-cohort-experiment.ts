// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.

export type CohortSegment = 'champions' | 'loyal' | 'potential' | 'at_risk' | 'dormant';
export type ExperimentVariant = 'control' | 'treatment';

export interface CustomerActivityEvent {
  customerId: string;
  timestampMs: number;
  amountCents: number;
  variant?: ExperimentVariant;
  converted?: boolean;
}

export interface CohortProfile {
  customerId: string;
  recencyDays: number;
  frequency: number;
  monetaryCents: number;
  rfmScore: number;
  segment: CohortSegment;
  propensity: number;
}

export interface ExperimentEvaluation {
  control: { users: number; conversions: number; conversionRate: number };
  treatment: { users: number; conversions: number; conversionRate: number };
  absoluteLift: number;
  relativeLift: number;
  zScore: number;
  pValue: number;
  significant: boolean;
  sampleRatioMismatch: boolean;
}

export interface CohortExperimentReport {
  totalEvents: number;
  totalCustomers: number;
  totalSpendCents: number;
  cohorts: CohortProfile[];
  experiment: ExperimentEvaluation;
  durationMs: number;
}

export class CohortExperimentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CohortExperimentError';
  }
}

const MS_PER_DAY = 86_400_000;

function nonNegInt(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new CohortExperimentError(`Invalid ${label}: expected non-negative integer cents/ms`);
  }
  return v;
}

function twoSidedNormalP(z: number): number {
  const ax = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const poly = (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t);
  const erf = 1 - poly * Math.exp(-ax * ax);
  return Math.max(0, Math.min(1, 1 - erf));
}

function quantileScore(val: number, sortedAsc: number[], higherBetter: boolean): number {
  if (sortedAsc.length <= 1) return 3;
  let lo = 0, hi = sortedAsc.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedAsc[mid] < val) lo = mid + 1;
    else hi = mid;
  }
  const rank = higherBetter ? lo / (sortedAsc.length - 1) : 1 - lo / (sortedAsc.length - 1);
  return Math.min(5, Math.max(1, Math.floor(rank * 4.999) + 1));
}

export function scoreCustomerPropensity(p: Pick<CohortProfile, 'recencyDays' | 'frequency' | 'monetaryCents'>): number {
  const logit = -1.1 - 0.045 * Math.min(120, Math.max(0, p.recencyDays)) + 0.55 * Math.log1p(Math.max(0, p.frequency)) + 0.22 * Math.log1p(Math.max(0, p.monetaryCents) / 100);
  const prob = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, logit))));
  return Math.round(prob * 10_000) / 10_000;
}

export function segmentCustomerCohorts(events: CustomerActivityEvent[], referenceNowMs = Date.now()): CohortProfile[] {
  if (!Array.isArray(events)) throw new CohortExperimentError('Invalid events input: expected array');
  nonNegInt(referenceNowMs, 'referenceNowMs');
  if (events.length === 0) return [];
  const agg = new Map<string, { lastTs: number; freq: number; cents: number }>();
  for (const ev of events) {
    if (!ev || typeof ev !== 'object' || typeof ev.customerId !== 'string' || ev.customerId.trim() === '') {
      throw new CohortExperimentError('Invalid customerId: non-empty string required');
    }
    const ts = nonNegInt(ev.timestampMs, 'timestampMs');
    const cents = nonNegInt(ev.amountCents, 'integer cents amountCents');
    const cur = agg.get(ev.customerId);
    if (cur) { cur.lastTs = Math.max(cur.lastTs, ts); cur.freq += 1; cur.cents += cents; }
    else agg.set(ev.customerId, { lastTs: ts, freq: 1, cents });
  }
  const rows = [...agg.entries()].map(([customerId, s]) => ({
    customerId, recencyDays: Math.max(0, Math.floor((referenceNowMs - s.lastTs) / MS_PER_DAY)), frequency: s.freq, monetaryCents: s.cents,
  }));
  const rArr = rows.map((r) => r.recencyDays).sort((a, b) => a - b);
  const fArr = rows.map((r) => r.frequency).sort((a, b) => a - b);
  const mArr = rows.map((r) => r.monetaryCents).sort((a, b) => a - b);
  return rows.map((r) => {
    const rs = quantileScore(r.recencyDays, rArr, false), fs = quantileScore(r.frequency, fArr, true), ms = quantileScore(r.monetaryCents, mArr, true);
    const segment: CohortSegment = r.recencyDays > 60 && r.frequency === 1 ? 'dormant' : rs >= 4 && fs >= 4 && ms >= 4 ? 'champions' : rs >= 3 && fs >= 3 ? 'loyal' : rs <= 2 && fs >= 2 ? 'at_risk' : r.recencyDays > 45 ? 'dormant' : 'potential';
    return { ...r, rfmScore: rs + fs + ms, segment, propensity: scoreCustomerPropensity(r) };
  }).sort((a, b) => b.propensity - a.propensity || a.customerId.localeCompare(b.customerId));
}

export function evaluateCohortExperiment(assignments: Array<{ customerId: string; variant?: ExperimentVariant; converted?: boolean }>, alpha = 0.05): ExperimentEvaluation {
  if (!Array.isArray(assignments)) throw new CohortExperimentError('Invalid assignments input: expected array');
  const users = new Map<string, { variant: ExperimentVariant; converted: boolean }>();
  for (const row of assignments) {
    if (!row || typeof row.customerId !== 'string' || row.customerId.trim() === '') throw new CohortExperimentError('Invalid customerId in assignment');
    if (row.variant === undefined) continue;
    if (row.variant !== 'control' && row.variant !== 'treatment') throw new CohortExperimentError(`Invalid variant "${String(row.variant)}": expected control or treatment`);
    const prev = users.get(row.customerId);
    users.set(row.customerId, { variant: prev ? prev.variant : row.variant, converted: Boolean(prev?.converted || row.converted) });
  }
  let cu = 0, cc = 0, tu = 0, tc = 0;
  for (const u of users.values()) u.variant === 'control' ? (cu++, u.converted && cc++) : (tu++, u.converted && tc++);
  const cr = cu > 0 ? cc / cu : 0, tr = tu > 0 ? tc / tu : 0, absLift = tr - cr, relLift = cr > 0 ? absLift / cr : 0;
  let zScore = 0, pValue = 1;
  if (cu > 0 && tu > 0) {
    const pooled = (cc + tc) / (cu + tu), se = Math.sqrt(pooled * (1 - pooled) * (1 / cu + 1 / tu));
    if (se > 0) { zScore = absLift / se; pValue = twoSidedNormalP(zScore); }
  }
  const total = cu + tu, chi2 = total >= 20 ? Math.pow(cu - total / 2, 2) / (total / 4) : 0;
  return { control: { users: cu, conversions: cc, conversionRate: cr }, treatment: { users: tu, conversions: tc, conversionRate: tr }, absoluteLift: absLift, relativeLift: relLift, zScore, pValue, significant: pValue < alpha, sampleRatioMismatch: chi2 > 10.83 };
}

export async function runCohortExperimentPipeline(
  events: CustomerActivityEvent[],
  options: { referenceNowMs?: number; significanceAlpha?: number; sink?: { publish: (r: CohortExperimentReport) => Promise<void> | void } } = {}
): Promise<CohortExperimentReport> {
  const t0 = performance.now();
  const cohorts = segmentCustomerCohorts(events, options.referenceNowMs ?? Date.now());
  const experiment = evaluateCohortExperiment(events, options.significanceAlpha ?? 0.05);
  const report: CohortExperimentReport = {
    totalEvents: events.length, totalCustomers: cohorts.length,
    totalSpendCents: cohorts.reduce((a, c) => a + c.monetaryCents, 0),
    cohorts, experiment, durationMs: Math.round((performance.now() - t0) * 100) / 100,
  };
  if (options.sink) {
    try { await options.sink.publish(report); }
    catch (e) { throw new CohortExperimentError(`Telemetry sink failed: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return report;
}
