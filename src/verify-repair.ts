// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.

import fs from 'node:fs';
import path from 'node:path';
import type { PulseNetPayload } from './types';

export type CheckKind = 'mechanical' | 'non_mechanical';

export type RubricCheckId =
  | 'app_id_format'
  | 'required_containers'
  | 'numeric_bounds'
  | 'period_bounds'
  | 'telemetry_semantics';

export interface RubricCheck {
  id: RubricCheckId;
  description: string;
  weight: number;
  threshold: number;
  kind: CheckKind;
}

export interface RubricConfig {
  passThreshold: number;
  maxRounds: number;
  checks: RubricCheck[];
}

export interface CheckEvaluation {
  id: RubricCheckId;
  description: string;
  kind: CheckKind;
  weight: number;
  threshold: number;
  value: number;
  score: number;
  passed: boolean;
  reason: string;
}

export interface VerifyResult {
  score: number;
  passThreshold: number;
  passed: boolean;
  checks: CheckEvaluation[];
  mechanicalFailures: CheckEvaluation[];
  nonMechanicalFailures: CheckEvaluation[];
}

export interface RepairResult {
  payload: PulseNetPayload;
  appliedFixes: string[];
  humanReport: string[];
  modified: boolean;
}

export interface LedgerEntry {
  round: number;
  timestamp: string;
  scoreBefore: number;
  scoreAfter: number;
  passed: boolean;
  appliedFixes: string[];
  humanReport: string[];
  checkResults: Array<{
    id: RubricCheckId;
    passed: boolean;
    score: number;
    kind: CheckKind;
    reason: string;
  }>;
}

export interface VerifyAndRepairOptions {
  rubric?: RubricConfig;
  rubricPath?: string;
  ledgerPath?: string;
  maxRounds?: number;
}

export interface LoopResult {
  payload: PulseNetPayload;
  initialScore: number;
  finalScore: number;
  passed: boolean;
  roundsExecuted: number;
  requiresHumanReview: boolean;
  humanReport: string[];
  appliedFixes: string[];
  verifyResult: VerifyResult;
  ledger: LedgerEntry[];
}

export const DEFAULT_RUBRIC_PATH = 'rubric.json';

const APP_ID_SLUG_RX = /^[a-z0-9][a-z0-9_-]*$/;
const PII_KEY_RX = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const CONTAINER_KEYS: Array<keyof Pick<PulseNetPayload, 'pageViews' | 'events' | 'timing' | 'referrers' | 'devices'>> = [
  'pageViews',
  'events',
  'timing',
  'referrers',
  'devices',
];

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function clonePayload(payload: PulseNetPayload): PulseNetPayload {
  return JSON.parse(JSON.stringify(payload)) as PulseNetPayload;
}

export function validateRubric(config: RubricConfig): RubricConfig {
  if (!config || !Array.isArray(config.checks) || config.checks.length === 0) {
    throw new Error('Invalid rubric: checks array must be non-empty');
  }
  if (typeof config.passThreshold !== 'number' || config.passThreshold < 0 || config.passThreshold > 100) {
    throw new Error('Invalid rubric: passThreshold must be between 0 and 100');
  }
  const totalWeight = config.checks.reduce((acc, c) => acc + c.weight, 0);
  if (totalWeight !== 100) {
    throw new Error(`Invalid rubric: check weights must sum to 100 (got ${totalWeight})`);
  }
  const rounds = config.maxRounds;
  if (typeof rounds !== 'number' || !Number.isInteger(rounds) || rounds < 1 || rounds > 3) {
    throw new Error('Invalid rubric: maxRounds must be an integer between 1 and 3');
  }
  return config;
}

export function loadRubric(rubricPath: string = DEFAULT_RUBRIC_PATH): RubricConfig {
  const resolved = path.isAbsolute(rubricPath) ? rubricPath : path.resolve(process.cwd(), rubricPath);
  const raw = fs.readFileSync(resolved, 'utf8');
  const parsed = JSON.parse(raw) as RubricConfig;
  return validateRubric(parsed);
}

function evaluateCheck(payload: unknown, check: RubricCheck): CheckEvaluation {
  const rec = isPlainObject(payload) ? payload : {};
  let passed = false;
  let reason = 'ok';

  switch (check.id) {
    case 'app_id_format': {
      const appId = rec.appId;
      passed = typeof appId === 'string' && APP_ID_SLUG_RX.test(appId);
      reason = passed
        ? 'appId matches canonical slug format'
        : `appId "${String(appId)}" is not a trimmed lowercase slug`;
      break;
    }
    case 'required_containers': {
      const missing: string[] = [];
      if (!isPlainObject(rec.period)) missing.push('period');
      if (!isPlainObject(rec.sessions)) missing.push('sessions');
      for (const k of CONTAINER_KEYS) {
        if (!isPlainObject(rec[k])) missing.push(k);
      }
      passed = missing.length === 0;
      reason = passed
        ? 'all required containers present'
        : `missing or invalid containers: ${missing.join(', ')}`;
      break;
    }
    case 'numeric_bounds': {
      const issues: string[] = [];
      const noise = rec.noiseLevel;
      if (typeof noise !== 'number' || !Number.isFinite(noise) || noise < 0) {
        issues.push(`noiseLevel=${String(noise)}`);
      }
      if (isPlainObject(rec.sessions)) {
        const s = rec.sessions;
        if (typeof s.bounceRate !== 'number' || !Number.isFinite(s.bounceRate) || s.bounceRate < 0 || s.bounceRate > 1) {
          issues.push(`bounceRate=${String(s.bounceRate)}`);
        }
        if (typeof s.avgDurationSec !== 'number' || !Number.isFinite(s.avgDurationSec) || s.avgDurationSec < 0) {
          issues.push(`avgDurationSec=${String(s.avgDurationSec)}`);
        }
        if (typeof s.count !== 'number' || !Number.isFinite(s.count) || s.count < 0) {
          issues.push(`sessions.count=${String(s.count)}`);
        }
      } else {
        issues.push('sessions missing');
      }
      for (const mapKey of ['pageViews', 'events', 'referrers', 'devices'] as const) {
        const m = rec[mapKey];
        if (isPlainObject(m)) {
          for (const [k, v] of Object.entries(m)) {
            if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
              issues.push(`${mapKey}.${k}=${String(v)}`);
            }
          }
        }
      }
      passed = issues.length === 0;
      reason = passed ? 'all numeric metrics within bounds' : `out-of-bounds values: ${issues.join(', ')}`;
      break;
    }
    case 'period_bounds': {
      if (!isPlainObject(rec.period)) {
        passed = false;
        reason = 'period object is missing';
      } else {
        const { start, end } = rec.period;
        const ok =
          typeof start === 'number' &&
          typeof end === 'number' &&
          Number.isFinite(start) &&
          Number.isFinite(end) &&
          start > 0 &&
          end >= start;
        passed = ok;
        reason = ok
          ? 'period timestamps ordered and positive'
          : `invalid period range start=${String(start)} end=${String(end)}`;
      }
      break;
    }
    case 'telemetry_semantics': {
      const faults: string[] = [];
      const appId = rec.appId;
      if (typeof appId !== 'string' || appId.trim().length === 0) {
        faults.push('empty appId cannot be fabricated automatically');
      }
      for (const mapKey of ['pageViews', 'events', 'referrers'] as const) {
        const m = rec[mapKey];
        if (isPlainObject(m)) {
          for (const key of Object.keys(m)) {
            if (PII_KEY_RX.test(key)) {
              faults.push(`PII pattern detected in ${mapKey} key "${key}"`);
            }
          }
        }
      }
      if (isPlainObject(rec.timing)) {
        for (const [metric, bucket] of Object.entries(rec.timing)) {
          if (!isPlainObject(bucket)) {
            faults.push(`timing.${metric} is not an object`);
            continue;
          }
          const { p50, p95, p99 } = bucket;
          if (
            typeof p50 !== 'number' ||
            typeof p95 !== 'number' ||
            typeof p99 !== 'number' ||
            !Number.isFinite(p50) ||
            !Number.isFinite(p95) ||
            !Number.isFinite(p99)
          ) {
            faults.push(`timing.${metric} contains non-finite quantile`);
          } else if (p50 > p95 || p95 > p99) {
            faults.push(`timing.${metric} quantile order violated (p50=${p50}, p95=${p95}, p99=${p99})`);
          }
        }
      }
      if (isPlainObject(rec.sessions)) {
        for (const k of ['count', 'avgDurationSec', 'bounceRate'] as const) {
          const val = rec.sessions[k];
          if (typeof val === 'number' && !Number.isFinite(val)) {
            faults.push(`sessions.${k} is non-finite (${String(val)})`);
          }
        }
      }
      passed = faults.length === 0;
      reason = passed ? 'telemetry semantics valid' : faults.join('; ');
      break;
    }
  }

  const value = passed ? 1 : 0;
  const score = value >= check.threshold ? check.weight : 0;
  return {
    id: check.id,
    description: check.description,
    kind: check.kind,
    weight: check.weight,
    threshold: check.threshold,
    value,
    score,
    passed,
    reason,
  };
}

export function verifyPayload(payload: PulseNetPayload, rubric?: RubricConfig): VerifyResult {
  const activeRubric = rubric ? validateRubric(rubric) : loadRubric();
  const checks = activeRubric.checks.map((c) => evaluateCheck(payload, c));
  const score = checks.reduce((sum, item) => sum + item.score, 0);
  const mechanicalFailures = checks.filter((c) => !c.passed && c.kind === 'mechanical');
  const nonMechanicalFailures = checks.filter((c) => !c.passed && c.kind === 'non_mechanical');
  return {
    score,
    passThreshold: activeRubric.passThreshold,
    passed: score >= activeRubric.passThreshold && nonMechanicalFailures.length === 0,
    checks,
    mechanicalFailures,
    nonMechanicalFailures,
  };
}

export function repairPayload(payload: PulseNetPayload, verifyResult: VerifyResult): RepairResult {
  const repaired = clonePayload(payload);
  const rec = repaired as unknown as Record<string, unknown>;
  const appliedFixes: string[] = [];
  const humanReport = verifyResult.nonMechanicalFailures.map(
    (f) => `[HUMAN REVIEW REQUIRED] ${f.id}: ${f.reason}`
  );

  for (const failure of verifyResult.mechanicalFailures) {
    if (failure.id === 'app_id_format' && typeof rec.appId === 'string') {
      const normalized = rec.appId.trim().toLowerCase().replace(/\s+/g, '-');
      if (normalized.length > 0 && APP_ID_SLUG_RX.test(normalized) && normalized !== rec.appId) {
        rec.appId = normalized;
        appliedFixes.push(`normalized appId format to "${normalized}"`);
      }
    }

    if (failure.id === 'required_containers') {
      if (!isPlainObject(rec.period)) {
        const now = Date.now();
        rec.period = { start: now, end: now };
        appliedFixes.push('initialized missing period container');
      }
      if (!isPlainObject(rec.sessions)) {
        rec.sessions = { count: 0, avgDurationSec: 0, bounceRate: 0 };
        appliedFixes.push('initialized missing sessions container');
      }
      for (const key of CONTAINER_KEYS) {
        if (!isPlainObject(rec[key])) {
          rec[key] = {};
          appliedFixes.push(`initialized missing ${key} container`);
        }
      }
    }

    if (failure.id === 'numeric_bounds') {
      if (typeof rec.noiseLevel === 'number' && Number.isFinite(rec.noiseLevel) && rec.noiseLevel < 0) {
        rec.noiseLevel = 0;
        appliedFixes.push('clamped negative noiseLevel to 0');
      }
      if (isPlainObject(rec.sessions)) {
        const s = rec.sessions;
        if (typeof s.bounceRate === 'number' && Number.isFinite(s.bounceRate)) {
          if (s.bounceRate < 0) {
            s.bounceRate = 0;
            appliedFixes.push('clamped negative sessions.bounceRate to 0');
          } else if (s.bounceRate > 1) {
            s.bounceRate = 1;
            appliedFixes.push('clamped sessions.bounceRate above 1.0 to 1');
          }
        }
        if (typeof s.avgDurationSec === 'number' && Number.isFinite(s.avgDurationSec) && s.avgDurationSec < 0) {
          s.avgDurationSec = 0;
          appliedFixes.push('clamped negative sessions.avgDurationSec to 0');
        }
        if (typeof s.count === 'number' && Number.isFinite(s.count) && s.count < 0) {
          s.count = 0;
          appliedFixes.push('clamped negative sessions.count to 0');
        }
      }
      for (const mapKey of ['pageViews', 'events', 'referrers', 'devices'] as const) {
        const m = rec[mapKey];
        if (isPlainObject(m)) {
          for (const [k, v] of Object.entries(m)) {
            if (typeof v === 'number' && Number.isFinite(v) && v < 0) {
              m[k] = 0;
              appliedFixes.push(`clamped negative ${mapKey}.${k} to 0`);
            }
          }
        }
      }
    }

    if (failure.id === 'period_bounds' && isPlainObject(rec.period)) {
      const p = rec.period;
      if (typeof p.start === 'string' && /^\d+$/.test(p.start.trim())) {
        p.start = Number(p.start.trim());
        appliedFixes.push('coerced string period.start to number');
      }
      if (typeof p.end === 'string' && /^\d+$/.test(p.end.trim())) {
        p.end = Number(p.end.trim());
        appliedFixes.push('coerced string period.end to number');
      }
      if (
        typeof p.start === 'number' &&
        typeof p.end === 'number' &&
        Number.isFinite(p.start) &&
        Number.isFinite(p.end) &&
        p.start > p.end
      ) {
        const tmp = p.start;
        p.start = p.end;
        p.end = tmp;
        appliedFixes.push('swapped reversed period.start and period.end');
      }
    }
  }

  return {
    payload: repaired,
    appliedFixes,
    humanReport,
    modified: appliedFixes.length > 0,
  };
}

export function formatLedgerEntry(entry: LedgerEntry): string {
  return JSON.stringify(entry);
}

export function appendLedgerLine(ledgerPath: string, entry: LedgerEntry): void {
  const resolved = path.isAbsolute(ledgerPath) ? ledgerPath : path.resolve(process.cwd(), ledgerPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.appendFileSync(resolved, formatLedgerEntry(entry) + '\n', 'utf8');
}

export function verifyAndRepairLoop(
  payload: PulseNetPayload,
  options: VerifyAndRepairOptions = {}
): LoopResult {
  const rubric = options.rubric
    ? validateRubric(options.rubric)
    : loadRubric(options.rubricPath ?? DEFAULT_RUBRIC_PATH);

  const maxRounds = Math.min(3, Math.max(1, options.maxRounds ?? rubric.maxRounds));
  let current = clonePayload(payload);
  let verifyResult = verifyPayload(current, rubric);
  const initialScore = verifyResult.score;
  const ledger: LedgerEntry[] = [];
  const allFixes: string[] = [];
  const allHumanReports = new Set<string>();

  for (const f of verifyResult.nonMechanicalFailures) {
    allHumanReports.add(`[HUMAN REVIEW REQUIRED] ${f.id}: ${f.reason}`);
  }

  let round = 0;
  while (round < maxRounds && !verifyResult.passed) {
    if (verifyResult.mechanicalFailures.length === 0) {
      round += 1;
      const entry: LedgerEntry = {
        round,
        timestamp: new Date().toISOString(),
        scoreBefore: verifyResult.score,
        scoreAfter: verifyResult.score,
        passed: verifyResult.passed,
        appliedFixes: [],
        humanReport: Array.from(allHumanReports),
        checkResults: verifyResult.checks.map((c) => ({
          id: c.id,
          passed: c.passed,
          score: c.score,
          kind: c.kind,
          reason: c.reason,
        })),
      };
      ledger.push(entry);
      if (options.ledgerPath) appendLedgerLine(options.ledgerPath, entry);
      break;
    }

    round += 1;
    const scoreBefore = verifyResult.score;
    const repaired = repairPayload(current, verifyResult);
    for (const msg of repaired.humanReport) {
      allHumanReports.add(msg);
    }
    current = repaired.payload;
    verifyResult = verifyPayload(current, rubric);
    for (const f of verifyResult.nonMechanicalFailures) {
      allHumanReports.add(`[HUMAN REVIEW REQUIRED] ${f.id}: ${f.reason}`);
    }
    allFixes.push(...repaired.appliedFixes);

    const entry: LedgerEntry = {
      round,
      timestamp: new Date().toISOString(),
      scoreBefore,
      scoreAfter: verifyResult.score,
      passed: verifyResult.passed,
      appliedFixes: repaired.appliedFixes,
      humanReport: Array.from(allHumanReports),
      checkResults: verifyResult.checks.map((c) => ({
        id: c.id,
        passed: c.passed,
        score: c.score,
        kind: c.kind,
        reason: c.reason,
      })),
    };
    ledger.push(entry);
    if (options.ledgerPath) appendLedgerLine(options.ledgerPath, entry);

    if (!repaired.modified) {
      break;
    }
  }

  const humanReport = Array.from(allHumanReports);
  return {
    payload: current,
    initialScore,
    finalScore: verifyResult.score,
    passed: verifyResult.passed,
    roundsExecuted: ledger.length,
    requiresHumanReview: humanReport.length > 0,
    humanReport,
    appliedFixes: allFixes,
    verifyResult,
    ledger,
  };
}
