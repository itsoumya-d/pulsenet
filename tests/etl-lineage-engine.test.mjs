import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DataDiscoveryCatalog, EtlPipelineError, InMemoryCheckpointStore, runFaultTolerantEtlPipeline } from '../dist/index.mjs';

test('test_normal_etl_and_discovery_lineage: executes staged ETL and indexes discovery + lineage graph', async () => {
  const catalog = new DataDiscoveryCatalog();
  catalog.register({ datasetId: 'bronze_sensor_frames', storeKind: 'object_store', sourceUri: 's3://lake/bronze', owner: 'ingest', tags: ['raw', 'lidar'], schemaFields: ['frame_id', 'ts'] });
  catalog.register({ datasetId: 'silver_perception', storeKind: 'warehouse', sourceUri: 'warehouse://silver', owner: 'platform', tags: ['curated'], schemaFields: ['frame_id'], upstreamIds: ['bronze_sensor_frames'] });
  catalog.register({ datasetId: 'gold_embeddings', storeKind: 'vector_store', sourceUri: 'vector://gold', owner: 'ml', tags: ['embeddings'], schemaFields: ['frame_id', 'vec'], upstreamIds: ['silver_perception'] });

  const hits = catalog.search({ text: 'embedding', storeKind: 'vector_store' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].datasetId, 'gold_embeddings');
  const lineage = catalog.traceLineage('silver_perception');
  assert.deepEqual(lineage.upstream, ['bronze_sensor_frames']);
  assert.deepEqual(lineage.downstream, ['gold_embeddings']);
  assert.equal(lineage.lineageEdges.length, 2);

  const report = await runFaultTolerantEtlPipeline({
    runId: 'run-normal-01', datasetId: 'silver_perception',
    records: [{ frameId: 'f1', count: 3 }, { frameId: 'f2', count: 7 }],
    stages: [{ stageId: 'normalize', transform: (r) => ({ ...r, normalized: true }) }, { stageId: 'score', transform: (r) => ({ ...r, dense: r.count > 5 }) }],
  });
  assert.equal(report.processedCount, 2);
  assert.deepEqual(report.executedStages, ['normalize', 'score']);
});

test('test_empty_records_and_empty_catalog: empty inputs return zero results cleanly', async () => {
  const catalog = new DataDiscoveryCatalog();
  assert.deepEqual(catalog.search({ text: 'missing' }), []);
  const report = await runFaultTolerantEtlPipeline({ runId: 'run-empty', datasetId: 'silver_perception', records: [], stages: [{ stageId: 'noop', transform: (r) => r }] });
  assert.equal(report.status, 'completed');
  assert.equal(report.processedCount, 0);
  assert.equal(report.deadLetterCount, 0);
});

test('test_malformed_inputs_and_cycle_rejection: rejects cycles, missing datasets, and invalid stages', async () => {
  const catalog = new DataDiscoveryCatalog();
  assert.throws(() => catalog.register({ datasetId: 'self', storeKind: 'warehouse', sourceUri: 'w://s', owner: 'e', tags: [], schemaFields: [], upstreamIds: ['self'] }), (e) => e instanceof EtlPipelineError && e.code === 'CYCLE_DETECTED');
  catalog.register({ datasetId: 'node_a', storeKind: 'warehouse', sourceUri: 'w://a', owner: 'e', tags: [], schemaFields: ['id'], upstreamIds: ['node_b'] });
  assert.throws(() => catalog.register({ datasetId: 'node_b', storeKind: 'warehouse', sourceUri: 'w://b', owner: 'e', tags: [], schemaFields: ['id'], upstreamIds: ['node_a'] }), (e) => e instanceof EtlPipelineError && e.code === 'CYCLE_DETECTED');
  assert.throws(() => catalog.traceLineage('missing'), (e) => e instanceof EtlPipelineError && e.code === 'DATASET_NOT_FOUND');
  await assert.rejects(() => runFaultTolerantEtlPipeline({ runId: '', datasetId: 'x', records: [], stages: [{ stageId: 's', transform: (r) => r }] }), (e) => e instanceof EtlPipelineError && e.code === 'INVALID_INPUT');
  await assert.rejects(() => runFaultTolerantEtlPipeline({ runId: 'r', datasetId: 'x', records: [{}], stages: [{ stageId: 'd', transform: (r) => r }, { stageId: 'd', transform: (r) => r }] }), (e) => e instanceof EtlPipelineError && e.code === 'INVALID_INPUT');
});

test('test_boundary_retry_and_query_limit: enforces exact maxRetries and limit=1 boundaries', async () => {
  let attempts = 0;
  const ok = await runFaultTolerantEtlPipeline({
    runId: 'run-retry', datasetId: 'ds', records: [{ id: 1 }],
    stages: [{ stageId: 'flaky', maxRetries: 2, transform: (r) => { attempts++; if (attempts < 3) throw new Error('transient'); return { ...r, ok: true }; } }],
  });
  assert.equal(ok.processedCount, 1);
  assert.equal(attempts, 3);
  const catalog = new DataDiscoveryCatalog();
  catalog.register({ datasetId: 'ds_a', storeKind: 'metadata_store', sourceUri: 'm://a', owner: 'a', tags: ['core'], schemaFields: ['id'] });
  catalog.register({ datasetId: 'ds_b', storeKind: 'metadata_store', sourceUri: 'm://b', owner: 'b', tags: ['core'], schemaFields: ['id'] });
  assert.equal(catalog.search({ tag: 'core', limit: 1 }).length, 1);
});

test('test_dependency_failure_checkpoint_resume_and_timeout: skips checkpointed stages and throws STAGE_TIMEOUT/CHECKPOINT_ERROR', async () => {
  const store = new InMemoryCheckpointStore();
  let s1Runs = 0, failS2 = true;
  const stages = [{ stageId: 'extract', transform: (r) => { s1Runs++; return { ...r, ext: true }; } }, { stageId: 'load', transform: (r) => { if (failS2) throw new Error('down'); return { ...r, ok: true }; } }];
  await assert.rejects(() => runFaultTolerantEtlPipeline({ runId: 'ckpt-1', datasetId: 'ds', records: [{ id: 1 }], stages, checkpointStore: store }), (e) => e instanceof EtlPipelineError && e.code === 'STAGE_FAILED');
  failS2 = false;
  const resumed = await runFaultTolerantEtlPipeline({ runId: 'ckpt-1', datasetId: 'ds', records: [{ id: 1 }], stages, checkpointStore: store });
  assert.equal(s1Runs, 1);
  assert.equal(resumed.resumedStagesSkipped, 1);
  assert.deepEqual(resumed.executedStages, ['load']);
  await assert.rejects(() => runFaultTolerantEtlPipeline({ runId: 'to', datasetId: 'ds', records: [{ id: 1 }], timeoutMs: 20, stages: [{ stageId: 'slow', transform: () => new Promise((r) => setTimeout(() => r({ id: 1 }), 120)) }] }), (e) => e instanceof EtlPipelineError && e.code === 'STAGE_TIMEOUT');
  await assert.rejects(() => runFaultTolerantEtlPipeline({ runId: 'err', datasetId: 'ds', records: [{ id: 1 }], stages: [{ stageId: 's', transform: (r) => r }], checkpointStore: { load: () => { throw new Error('offline'); }, save: () => {} } }), (e) => e instanceof EtlPipelineError && e.code === 'CHECKPOINT_ERROR');
});

test('test_dead_letter_conservation_invariant: processedCount + deadLetterCount always equals inputCount', async () => {
  const batch = [{ id: 1, v: 10 }, { id: 2, v: -1 }, { id: 3, v: 25 }, { id: 4, v: -5 }];
  const res = await runFaultTolerantEtlPipeline({
    runId: 'dlq-1', datasetId: 'ds_inv', records: batch, isolateRecordFailures: true,
    stages: [{ stageId: 'guard', transform: (r) => { if (r.v < 0) throw new Error('neg'); return r; } }],
  });
  assert.equal(res.processedCount + res.deadLetterCount, batch.length);
  assert.equal(res.processedCount, 2);
  assert.equal(res.deadLetterCount, 2);
});
