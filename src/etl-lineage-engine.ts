// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.

export type StoreKind = 'warehouse' | 'vector_store' | 'metadata_store' | 'object_store';
export type EtlErrorCode = 'INVALID_INPUT' | 'CYCLE_DETECTED' | 'DATASET_NOT_FOUND' | 'STAGE_TIMEOUT' | 'STAGE_FAILED' | 'CHECKPOINT_ERROR';

export class EtlPipelineError extends Error {
  readonly code: EtlErrorCode;
  readonly stageId?: string;
  constructor(code: EtlErrorCode, message: string, stageId?: string) {
    super(message);
    this.name = 'EtlPipelineError';
    this.code = code;
    this.stageId = stageId;
  }
}

export interface CatalogDataset {
  datasetId: string;
  storeKind: StoreKind;
  sourceUri: string;
  owner: string;
  tags: string[];
  schemaFields: string[];
  upstreamIds?: string[];
  description?: string;
}

export interface DiscoveryQuery { text?: string; storeKind?: StoreKind; tag?: string; field?: string; limit?: number }
export interface LineageImpactReport { datasetId: string; upstream: string[]; downstream: string[]; lineageEdges: Array<{ from: string; to: string }> }
export interface DeadLetterEntry<T = unknown> { stageId: string; record: T; error: string }
export interface EtlStage<T = Record<string, unknown>> { stageId: string; maxRetries?: number; transform: (record: T, batchIndex: number) => Promise<T> | T }
export interface CheckpointState<T = Record<string, unknown>> { completedStageIndex: number; records: T[] }
export interface CheckpointStore<T = Record<string, unknown>> {
  load: (runId: string) => Promise<CheckpointState<T> | null> | CheckpointState<T> | null;
  save: (runId: string, state: CheckpointState<T>) => Promise<void> | void;
}
export interface FaultTolerantEtlOptions<T = Record<string, unknown>> {
  runId: string;
  datasetId: string;
  records: T[];
  stages: EtlStage<T>[];
  checkpointStore?: CheckpointStore<T>;
  timeoutMs?: number;
  isolateRecordFailures?: boolean;
}
export interface EtlExecutionReport<T = Record<string, unknown>> {
  runId: string; datasetId: string; status: 'completed';
  inputCount: number; processedCount: number; deadLetterCount: number;
  outputRecords: T[]; deadLetters: DeadLetterEntry<T>[];
  resumedStagesSkipped: number; executedStages: string[]; elapsedMs: number;
}

const VALID_STORES = new Set<StoreKind>(['warehouse', 'vector_store', 'metadata_store', 'object_store']);

export class DataDiscoveryCatalog {
  private datasets = new Map<string, CatalogDataset>();

  register(dataset: CatalogDataset): CatalogDataset {
    if (!dataset || typeof dataset !== 'object') throw new EtlPipelineError('INVALID_INPUT', 'dataset object is required');
    const id = typeof dataset.datasetId === 'string' ? dataset.datasetId.trim() : '';
    const uri = typeof dataset.sourceUri === 'string' ? dataset.sourceUri.trim() : '';
    const owner = typeof dataset.owner === 'string' ? dataset.owner.trim() : '';
    if (!id || !uri || !owner) throw new EtlPipelineError('INVALID_INPUT', 'datasetId, sourceUri, and owner must be non-empty');
    if (!VALID_STORES.has(dataset.storeKind)) throw new EtlPipelineError('INVALID_INPUT', `Unsupported storeKind: ${String(dataset.storeKind)}`);
    const upstreamIds = [...new Set((dataset.upstreamIds ?? []).map((u) => u.trim()).filter(Boolean))];
    if (upstreamIds.includes(id)) throw new EtlPipelineError('CYCLE_DETECTED', `Self-dependency detected on '${id}'`);
    for (const up of upstreamIds) {
      if (this.hasUpstream(up, id, new Set())) throw new EtlPipelineError('CYCLE_DETECTED', `Cycle detected linking '${up}' -> '${id}'`);
    }
    const normalized: CatalogDataset = {
      ...dataset, datasetId: id, sourceUri: uri, owner, upstreamIds,
      tags: [...new Set((dataset.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
      schemaFields: [...new Set((dataset.schemaFields ?? []).map((f) => f.trim()).filter(Boolean))],
    };
    this.datasets.set(id, normalized);
    return normalized;
  }

  private hasUpstream(start: string, target: string, visited: Set<string>): boolean {
    if (visited.has(start)) return false;
    visited.add(start);
    const cur = this.datasets.get(start);
    return !!cur && (cur.upstreamIds ?? []).some((up) => up === target || this.hasUpstream(up, target, visited));
  }

  search(query: DiscoveryQuery = {}): CatalogDataset[] {
    if (query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1)) throw new EtlPipelineError('INVALID_INPUT', 'query.limit must be >= 1');
    const needle = query.text?.trim().toLowerCase() ?? '';
    const tagNeedle = query.tag?.trim().toLowerCase() ?? '';
    const fieldNeedle = query.field?.trim().toLowerCase() ?? '';
    const scored: Array<{ score: number; ds: CatalogDataset }> = [];
    for (const ds of this.datasets.values()) {
      if (query.storeKind && ds.storeKind !== query.storeKind) continue;
      if (tagNeedle && !ds.tags.includes(tagNeedle)) continue;
      if (fieldNeedle && !ds.schemaFields.some((f) => f.toLowerCase() === fieldNeedle)) continue;
      let score = 1;
      if (needle) {
        const hay = `${ds.datasetId} ${ds.description ?? ''} ${ds.owner} ${ds.tags.join(' ')} ${ds.schemaFields.join(' ')}`.toLowerCase();
        if (!hay.includes(needle)) continue;
        score += ds.datasetId.toLowerCase().includes(needle) ? 3 : 1;
      }
      scored.push({ score, ds });
    }
    scored.sort((a, b) => b.score - a.score || a.ds.datasetId.localeCompare(b.ds.datasetId));
    return (query.limit ? scored.slice(0, query.limit) : scored).map((x) => x.ds);
  }

  traceLineage(datasetId: string): LineageImpactReport {
    const targetId = typeof datasetId === 'string' ? datasetId.trim() : '';
    if (!targetId || !this.datasets.has(targetId)) throw new EtlPipelineError('DATASET_NOT_FOUND', `Dataset not found: ${datasetId}`);
    const upstreamSet = new Set<string>(), downstreamSet = new Set<string>();
    const edges = new Map<string, { from: string; to: string }>();
    const upQueue = [...(this.datasets.get(targetId)?.upstreamIds ?? [])];
    for (const u of upQueue) edges.set(`${u}->${targetId}`, { from: u, to: targetId });
    while (upQueue.length > 0) {
      const cur = upQueue.shift()!;
      if (cur === targetId || upstreamSet.has(cur)) continue;
      upstreamSet.add(cur);
      for (const nextUp of this.datasets.get(cur)?.upstreamIds ?? []) {
        edges.set(`${nextUp}->${cur}`, { from: nextUp, to: cur });
        upQueue.push(nextUp);
      }
    }
    const downQueue = [targetId];
    while (downQueue.length > 0) {
      const cur = downQueue.shift()!;
      for (const ds of this.datasets.values()) {
        if ((ds.upstreamIds ?? []).includes(cur) && ds.datasetId !== targetId && !downstreamSet.has(ds.datasetId)) {
          downstreamSet.add(ds.datasetId);
          edges.set(`${cur}->${ds.datasetId}`, { from: cur, to: ds.datasetId });
          downQueue.push(ds.datasetId);
        }
      }
    }
    return { datasetId: targetId, upstream: [...upstreamSet].sort(), downstream: [...downstreamSet].sort(), lineageEdges: [...edges.values()] };
  }
}

export class InMemoryCheckpointStore<T = Record<string, unknown>> implements CheckpointStore<T> {
  private map = new Map<string, CheckpointState<T>>();
  load(runId: string): CheckpointState<T> | null { return this.map.get(runId) ?? null; }
  save(runId: string, state: CheckpointState<T>): void { this.map.set(runId, { completedStageIndex: state.completedStageIndex, records: [...state.records] }); }
}

async function runWithTimeout<R>(fn: () => Promise<R> | R, timeoutMs: number, stageId: string): Promise<R> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new EtlPipelineError('STAGE_TIMEOUT', `Stage '${stageId}' timed out`, stageId)), timeoutMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runFaultTolerantEtlPipeline<T = Record<string, unknown>>(options: FaultTolerantEtlOptions<T>): Promise<EtlExecutionReport<T>> {
  const runId = typeof options?.runId === 'string' ? options.runId.trim() : '';
  const datasetId = typeof options?.datasetId === 'string' ? options.datasetId.trim() : '';
  if (!runId || !datasetId) throw new EtlPipelineError('INVALID_INPUT', 'runId and datasetId must be non-empty');
  if (!Array.isArray(options.records) || !Array.isArray(options.stages) || options.stages.length === 0) throw new EtlPipelineError('INVALID_INPUT', 'records array and non-empty stages required');
  const seen = new Set<string>();
  for (const s of options.stages) {
    const sid = typeof s?.stageId === 'string' ? s.stageId.trim() : '';
    if (!sid || typeof s.transform !== 'function' || seen.has(sid)) throw new EtlPipelineError('INVALID_INPUT', `Invalid or duplicate stageId: ${sid}`);
    seen.add(sid);
  }
  const startMs = Date.now(), store = options.checkpointStore ?? new InMemoryCheckpointStore<T>(), timeoutMs = options.timeoutMs ?? 2000;
  let saved: CheckpointState<T> | null;
  try { saved = await store.load(runId); } catch (err) {
    throw new EtlPipelineError('CHECKPOINT_ERROR', `Checkpoint load failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  let current = saved ? [...saved.records] : [...options.records];
  const startIdx = saved ? saved.completedStageIndex + 1 : 0;
  const deadLetters: DeadLetterEntry<T>[] = [], executedStages: string[] = [];
  for (let i = startIdx; i < options.stages.length; i++) {
    const stage = options.stages[i], maxRetries = Math.max(0, stage.maxRetries ?? 0), nextBatch: T[] = [];
    for (let idx = 0; idx < current.length; idx++) {
      const rec = current[idx];
      let attempt = 0, done = false;
      while (!done) {
        try { nextBatch.push(await runWithTimeout(() => stage.transform(rec, idx), timeoutMs, stage.stageId)); done = true; }
        catch (err) {
          if (err instanceof EtlPipelineError && err.code === 'STAGE_TIMEOUT') throw err;
          if (attempt < maxRetries) { attempt++; continue; }
          const msg = err instanceof Error ? err.message : String(err);
          if (options.isolateRecordFailures) { deadLetters.push({ stageId: stage.stageId, record: rec, error: msg }); done = true; }
          else throw new EtlPipelineError('STAGE_FAILED', `Stage '${stage.stageId}' failed: ${msg}`, stage.stageId);
        }
      }
    }
    current = nextBatch; executedStages.push(stage.stageId);
    try { await store.save(runId, { completedStageIndex: i, records: current }); } catch (err) {
      throw new EtlPipelineError('CHECKPOINT_ERROR', `Checkpoint save failed: ${err instanceof Error ? err.message : String(err)}`, stage.stageId);
    }
  }
  return { runId, datasetId, status: 'completed', inputCount: options.records.length, processedCount: current.length, deadLetterCount: deadLetters.length, outputRecords: current, deadLetters, resumedStagesSkipped: startIdx, executedStages, elapsedMs: Date.now() - startMs };
}
