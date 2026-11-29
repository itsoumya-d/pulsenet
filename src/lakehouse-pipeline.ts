// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.

export type QualityRuleType = 'not_null' | 'range' | 'regex';

export interface QualityRule {
  field: string;
  rule: QualityRuleType;
  min?: number;
  max?: number;
  pattern?: string;
  errorMessage: string;
}

export interface QuarantinedRecord {
  record: Record<string, unknown>;
  errors: string[];
  quarantinedAt: string;
}

export interface EnrichedRecord extends Record<string, unknown> {
  _ingestedAt: string;
  _batchId: string;
}

export interface PipelineValidationResult {
  validRecords: EnrichedRecord[];
  quarantinedRecords: QuarantinedRecord[];
  totalProcessed: number;
  quarantinedCount: number;
}

export interface ScdRecord {
  id: string;
  entityKey: string;
  attributes: Record<string, unknown>;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  isCurrent: boolean;
  recordHash: string;
  _ingestedAt: string;
  _batchId: string;
}

export interface DeltaTablePlan {
  tableName: string;
  partitionBy: string[];
  optimizeTarget: 'Z_ORDER' | 'LIQUID_CLUSTERING';
  zOrderColumns: string[];
  vacuumRetentionHours: number;
}

export interface TableMaintenanceStats {
  totalFiles: number;
  fragmentedFiles: number;
  oldestFileHours: number;
}

export interface MaintenanceDirectives {
  tableName: string;
  shouldOptimize: boolean;
  optimizeCommand?: string;
  shouldVacuum: boolean;
  vacuumCommand?: string;
  diagnostics: string[];
}

export function computeRecordHash(attributes: Record<string, unknown>, fields: string[]): string {
  const sorted: Record<string, unknown> = {};
  for (const field of [...fields].sort()) {
    sorted[field] = attributes[field] !== undefined ? attributes[field] : null;
  }
  const serialized = JSON.stringify(sorted);
  let h = 0x811c9dc5;
  for (let i = 0; i < serialized.length; i++) {
    h ^= serialized.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export class LakehouseQualityPipeline {
  private rules: QualityRule[];
  private plan?: DeltaTablePlan;

  constructor(rules: QualityRule[] = [], plan?: DeltaTablePlan) {
    this.rules = rules;
    this.plan = plan;
  }

  validateAndEnrich(
    records: unknown[],
    batchId: string,
    timestamp: string = new Date().toISOString()
  ): PipelineValidationResult {
    if (!Array.isArray(records)) {
      throw new Error('Invalid records input: records must be an array');
    }
    if (!batchId || typeof batchId !== 'string' || batchId.trim() === '') {
      throw new Error('Invalid batchId: non-empty string is required');
    }

    const validRecords: EnrichedRecord[] = [];
    const quarantinedRecords: QuarantinedRecord[] = [];

    for (const item of records) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        quarantinedRecords.push({
          record: { raw: item },
          errors: ['Record is not a valid non-null object'],
          quarantinedAt: timestamp,
        });
        continue;
      }

      const rec = item as Record<string, unknown>;
      const errors: string[] = [];

      for (const rule of this.rules) {
        const val = rec[rule.field];

        if (rule.rule === 'not_null') {
          if (val === null || val === undefined || (typeof val === 'string' && val.trim() === '')) {
            errors.push(rule.errorMessage || `Field "${rule.field}" must not be null or empty`);
          }
        } else if (rule.rule === 'range') {
          if (typeof val !== 'number' || isNaN(val)) {
            errors.push(rule.errorMessage || `Field "${rule.field}" must be a valid number`);
          } else {
            if (rule.min !== undefined && val < rule.min) {
              errors.push(rule.errorMessage || `Field "${rule.field}" (${val}) is below minimum ${rule.min}`);
            }
            if (rule.max !== undefined && val > rule.max) {
              errors.push(rule.errorMessage || `Field "${rule.field}" (${val}) exceeds maximum ${rule.max}`);
            }
          }
        } else if (rule.rule === 'regex') {
          if (typeof val !== 'string') {
            errors.push(rule.errorMessage || `Field "${rule.field}" must be a string for regex validation`);
          } else if (rule.pattern) {
            const re = new RegExp(rule.pattern);
            if (!re.test(val)) {
              errors.push(rule.errorMessage || `Field "${rule.field}" does not match pattern ${rule.pattern}`);
            }
          }
        }
      }

      if (errors.length > 0) {
        quarantinedRecords.push({
          record: { ...rec },
          errors,
          quarantinedAt: timestamp,
        });
      } else {
        validRecords.push({
          ...rec,
          _ingestedAt: timestamp,
          _batchId: batchId,
        });
      }
    }

    return {
      validRecords,
      quarantinedRecords,
      totalProcessed: records.length,
      quarantinedCount: quarantinedRecords.length,
    };
  }

  processScdType2(
    existingDimension: ScdRecord[],
    incomingRecords: Record<string, unknown>[],
    keyField: string,
    trackFields: string[],
    batchId: string,
    timestamp: string = new Date().toISOString()
  ): ScdRecord[] {
    if (!keyField || typeof keyField !== 'string' || keyField.trim() === '') {
      throw new Error('Invalid keyField: non-empty string is required');
    }
    if (!Array.isArray(trackFields) || trackFields.length === 0) {
      throw new Error('Invalid trackFields: at least one field must be tracked');
    }
    if (!Array.isArray(incomingRecords)) {
      throw new Error('Invalid incomingRecords: array expected');
    }

    // Clone existing records immutably
    const dimensionCopy: ScdRecord[] = existingDimension.map((r) => ({
      ...r,
      attributes: { ...r.attributes },
    }));

    // Index active records
    const activeMap = new Map<string, ScdRecord>();
    for (const r of dimensionCopy) {
      if (r.isCurrent) {
        activeMap.set(r.entityKey, r);
      }
    }

    for (const inc of incomingRecords) {
      const rawKey = inc[keyField];
      if (rawKey === null || rawKey === undefined || (typeof rawKey === 'string' && rawKey.trim() === '')) {
        throw new Error(`Missing or empty key field "${keyField}" on incoming dimension record`);
      }
      const entityKey = String(rawKey);
      const incomingHash = computeRecordHash(inc, trackFields);
      const active = activeMap.get(entityKey);

      if (!active) {
        // Brand new entity -> Version 1
        const newRecord: ScdRecord = {
          id: `${entityKey}-v1`,
          entityKey,
          attributes: { ...inc },
          version: 1,
          effectiveFrom: timestamp,
          effectiveTo: null,
          isCurrent: true,
          recordHash: incomingHash,
          _ingestedAt: timestamp,
          _batchId: batchId,
        };
        dimensionCopy.push(newRecord);
        activeMap.set(entityKey, newRecord);
      } else {
        if (active.recordHash === incomingHash) {
          // No tracked change detected -> idempotent no-op
          continue;
        }

        // Close existing active record
        active.isCurrent = false;
        active.effectiveTo = timestamp;

        // Create new active version
        const newVersion = active.version + 1;
        const updatedRecord: ScdRecord = {
          id: `${entityKey}-v${newVersion}`,
          entityKey,
          attributes: { ...inc },
          version: newVersion,
          effectiveFrom: timestamp,
          effectiveTo: null,
          isCurrent: true,
          recordHash: incomingHash,
          _ingestedAt: timestamp,
          _batchId: batchId,
        };
        dimensionCopy.push(updatedRecord);
        activeMap.set(entityKey, updatedRecord);
      }
    }

    return dimensionCopy;
  }

  generateMaintenancePlan(stats: TableMaintenanceStats): MaintenanceDirectives {
    const tableName = this.plan?.tableName || 'default_delta_table';
    const diagnostics: string[] = [];

    if (!this.plan) {
      diagnostics.push('No Delta table plan configured; defaulting to base maintenance thresholds');
    }

    const optimizeTarget = this.plan?.optimizeTarget || 'Z_ORDER';
    const zOrderCols = this.plan?.zOrderColumns || [];
    const vacuumHours = this.plan?.vacuumRetentionHours ?? 168; // Default 7 days

    const fragmentationRatio = stats.totalFiles > 0 ? stats.fragmentedFiles / stats.totalFiles : 0;
    const shouldOptimize = stats.fragmentedFiles >= 10 || fragmentationRatio >= 0.2;

    let optimizeCommand: string | undefined;
    if (shouldOptimize) {
      if (optimizeTarget === 'Z_ORDER' && zOrderCols.length > 0) {
        optimizeCommand = `OPTIMIZE ${tableName} ZORDER BY (${zOrderCols.join(', ')})`;
      } else {
        optimizeCommand = `OPTIMIZE ${tableName}`;
      }
      diagnostics.push(`Triggering OPTIMIZE: ${stats.fragmentedFiles} small files (${(fragmentationRatio * 100).toFixed(1)}% fragmented)`);
    } else {
      diagnostics.push(`Table file distribution healthy (${stats.totalFiles} files, ${(fragmentationRatio * 100).toFixed(1)}% fragmented)`);
    }

    const shouldVacuum = stats.oldestFileHours > vacuumHours;
    let vacuumCommand: string | undefined;
    if (shouldVacuum) {
      vacuumCommand = `VACUUM ${tableName} RETAIN ${vacuumHours} HOURS`;
      diagnostics.push(`Triggering VACUUM: tombstone files detected exceeding ${vacuumHours} hours retention`);
    } else {
      diagnostics.push(`VACUUM not needed: oldest file (${stats.oldestFileHours}h) within retention limit (${vacuumHours}h)`);
    }

    return {
      tableName,
      shouldOptimize,
      optimizeCommand,
      shouldVacuum,
      vacuumCommand,
      diagnostics,
    };
  }
}
