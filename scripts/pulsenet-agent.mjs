#!/usr/bin/env node
// Thin CLI wrapper around PulseNet exports for agent workflows (Claude Code, Codex, Cursor).
// Prints row conservation (rows_in === rows_out + rows_rejected) and elapsed duration_ms per run,
// and stops for explicit --approve before writing any output or ledger files.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import {
  DataDiscoveryCatalog,
  InMemoryCheckpointStore,
  LakehouseQualityPipeline,
  auditPipelineGovernance,
  loadRubric,
  repairPayload,
  runFaultTolerantEtlPipeline,
  verifyAndRepairLoop,
  verifyPayload,
} from '../dist/index.mjs';

function fail(message, code = 1) {
  process.stderr.write(JSON.stringify({ error: message }) + '\n');
  process.exit(code);
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command: command || '',
    input: '',
    rubric: 'rubric.json',
    out: '',
    ledger: '',
    approve: false,
  };

  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--input') {
      opts.input = rest[++i] || '';
    } else if (flag === '--rubric') {
      opts.rubric = rest[++i] || 'rubric.json';
    } else if (flag === '--out') {
      opts.out = rest[++i] || '';
    } else if (flag === '--ledger') {
      opts.ledger = rest[++i] || '';
    } else if (flag === '--approve') {
      opts.approve = true;
    } else {
      fail(`Unknown flag: ${flag}`);
    }
  }

  const validCommands = new Set(['inspect', 'verify', 'audit', 'etl', 'repair']);
  if (!validCommands.has(opts.command)) {
    fail(`Unknown command "${opts.command}". Expected one of: inspect, verify, audit, etl, repair.`);
  }
  if (!opts.input) {
    fail('--input <fixture.json> is required.');
  }
  return opts;
}

function countRowAccounting(rowsIn, rowsOut, rowsRejected) {
  if (rowsIn !== rowsOut + rowsRejected) {
    throw new Error(
      `Row conservation violated: rows_in (${rowsIn}) !== rows_out (${rowsOut}) + rows_rejected (${rowsRejected})`
    );
  }
  return { rows_in: rowsIn, rows_out: rowsOut, rows_rejected: rowsRejected };
}

function buildPayloadRepairPreview(payload, rubricPath) {
  const rubric = loadRubric(rubricPath);
  const before = verifyPayload(payload, rubric);
  const repaired = repairPayload(payload, before);
  const after = verifyPayload(repaired.payload, rubric);
  return {
    beforeScore: before.score,
    afterScore: after.score,
    passed: after.passed,
    appliedFixes: repaired.appliedFixes,
    repairedPayload: repaired.payload,
  };
}

function validateBatchRow(pipeline, rec, batchId) {
  const res = pipeline.validateAndEnrich([rec], batchId, '2026-01-01T00:00:00.000Z');
  if (res.quarantinedCount > 0) {
    throw new Error(res.quarantinedRecords[0].errors.join('; '));
  }
  return res.validRecords[0];
}

async function main() {
  const t0 = performance.now();
  const opts = parseCliArgs(process.argv.slice(2));
  const rawText = fs.readFileSync(path.resolve(opts.input), 'utf-8');
  const parsed = JSON.parse(rawText);

  if (opts.command === 'inspect') {
    const records = Array.isArray(parsed.records) ? parsed.records : [parsed];
    const accounting = countRowAccounting(records.length, records.length, 0);
    process.stdout.write(
      JSON.stringify({
        command: 'inspect',
        ...accounting,
        duration_ms: Number((performance.now() - t0).toFixed(2)),
        dry_run: true,
        requires_approval: false,
        details: {
          mode: Array.isArray(parsed.records) ? 'batch' : 'payload',
          id: parsed.datasetId || parsed.appId || 'unknown',
          top_level_keys: Object.keys(parsed).sort(),
        },
      }) + '\n'
    );
    return;
  }

  if (opts.command === 'verify') {
    const rubric = loadRubric(path.resolve(opts.rubric));
    const report = verifyPayload(parsed, rubric);
    const accounting = report.passed
      ? countRowAccounting(1, 1, 0)
      : countRowAccounting(1, 0, 1);
    process.stdout.write(
      JSON.stringify({
        command: 'verify',
        ...accounting,
        duration_ms: Number((performance.now() - t0).toFixed(2)),
        dry_run: true,
        requires_approval: false,
        details: {
          score: report.score,
          pass_threshold: report.passThreshold,
          passed: report.passed,
          failing_checks: report.checks.filter((c) => !c.passed).map((c) => c.id),
        },
      }) + '\n'
    );
    return;
  }

  if (opts.command === 'audit') {
    const records = Array.isArray(parsed.records) ? parsed.records : [];
    const pipeline = new LakehouseQualityPipeline(Array.isArray(parsed.rules) ? parsed.rules : []);
    const validation = pipeline.validateAndEnrich(
      records,
      String(parsed.datasetId || 'batch-audit'),
      '2026-01-01T00:00:00.000Z'
    );
    const gov = await auditPipelineGovernance(
      validation.validRecords,
      {
        datasetId: String(parsed.datasetId || 'batch_dataset'),
        sourceUri: String(parsed.sourceUri || 'gs://bronze/events'),
        owner: String(parsed.owner || 'data-eng'),
        classification: parsed.classification || 'internal',
        retentionDays: Number(parsed.retentionDays ?? 90),
      },
      {
        cohortField: String(parsed.cohortField || 'region'),
        outcomeField: String(parsed.outcomeField || 'approved'),
        minParityRatio: Number(parsed.minParityRatio ?? 0.8),
        maxRetentionDays: Number(parsed.maxRetentionDays ?? 365),
      }
    );
    const accounting = countRowAccounting(
      validation.totalProcessed,
      validation.validRecords.length,
      validation.quarantinedCount
    );
    process.stdout.write(
      JSON.stringify({
        command: 'audit',
        ...accounting,
        duration_ms: Number((performance.now() - t0).toFixed(2)),
        dry_run: true,
        requires_approval: false,
        details: {
          dataset_id: gov.datasetId,
          governance_passed: gov.passed,
          controls_passed: gov.controlsPassed,
          controls_total: gov.controlsTotal,
          parity_ratio: gov.parityRatio,
        },
      }) + '\n'
    );
    return;
  }

  if (opts.command === 'etl') {
    const records = Array.isArray(parsed.records) ? parsed.records : [];
    const datasetId = String(parsed.datasetId || 'events_gold');
    const catalog = new DataDiscoveryCatalog();
    catalog.register({
      datasetId,
      storeKind: 'warehouse',
      sourceUri: String(parsed.sourceUri || 'gs://bronze/events'),
      owner: String(parsed.owner || 'data-eng'),
      tags: ['agent-run'],
      schemaFields: Object.keys(records[0] || {}),
    });

    const pipeline = new LakehouseQualityPipeline(Array.isArray(parsed.rules) ? parsed.rules : []);
    const report = await runFaultTolerantEtlPipeline({
      runId: `agent-${datasetId}`,
      datasetId,
      checkpointStore: new InMemoryCheckpointStore(),
      isolateRecordFailures: true,
      records,
      stages: [
        {
          stageId: 'lakehouse_validate',
          maxRetries: 0,
          transform: (rec) => validateBatchRow(pipeline, rec, `etl-${datasetId}`),
        },
      ],
    });
    const accounting = countRowAccounting(
      report.inputCount,
      report.processedCount,
      report.deadLetterCount
    );

    const wantsWrite = Boolean(opts.out);
    if (wantsWrite && !opts.approve) {
      process.stdout.write(
        JSON.stringify({
          command: 'etl',
          ...accounting,
          duration_ms: Number((performance.now() - t0).toFixed(2)),
          dry_run: true,
          requires_approval: true,
          details: {
            dataset_id: datasetId,
            planned_out: opts.out,
            message: 'APPROVAL REQUIRED: pass --approve to write ETL output.',
          },
        }) + '\n'
      );
      return;
    }

    if (wantsWrite && opts.approve) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(path.resolve(opts.out), JSON.stringify(report.outputRecords, null, 2) + '\n', 'utf-8');
    }

    process.stdout.write(
      JSON.stringify({
        command: 'etl',
        ...accounting,
        duration_ms: Number((performance.now() - t0).toFixed(2)),
        dry_run: !wantsWrite,
        requires_approval: false,
        details: {
          dataset_id: datasetId,
          status: report.status,
          lineage_nodes: catalog.traceLineage(datasetId).lineageEdges.length,
          dead_letters: report.deadLetters.length,
        },
      }) + '\n'
    );
    return;
  }

  if (opts.command === 'repair') {
    const rubricPath = path.resolve(opts.rubric);
    const preview = buildPayloadRepairPreview(parsed, rubricPath);
    if (!opts.approve) {
      const accounting = preview.beforeScore >= loadRubric(rubricPath).passThreshold
        ? countRowAccounting(1, 1, 0)
        : countRowAccounting(1, 0, 1);
      process.stdout.write(
        JSON.stringify({
          command: 'repair',
          ...accounting,
          duration_ms: Number((performance.now() - t0).toFixed(2)),
          dry_run: true,
          requires_approval: true,
          details: {
            score_before: preview.beforeScore,
            score_after: preview.afterScore,
            applied_fixes: preview.appliedFixes,
            planned_out: opts.out || null,
            planned_ledger: opts.ledger || null,
            message: 'APPROVAL REQUIRED: pass --approve to write repaired output and append repair ledger.',
          },
        }) + '\n'
      );
      return;
    }

    const ledgerPath = path.resolve(opts.ledger || 'logs/repair-ledger.jsonl');
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    const loopResult = verifyAndRepairLoop(parsed, { rubricPath, ledgerPath });
    if (opts.out) {
      const outPath = path.resolve(opts.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(loopResult.payload, null, 2) + '\n', 'utf-8');
    }

    const accounting = loopResult.passed
      ? countRowAccounting(1, 1, 0)
      : countRowAccounting(1, 0, 1);
    process.stdout.write(
      JSON.stringify({
        command: 'repair',
        ...accounting,
        duration_ms: Number((performance.now() - t0).toFixed(2)),
        dry_run: false,
        requires_approval: false,
        details: {
          score_before: loopResult.initialScore,
          score_after: loopResult.finalScore,
          passed: loopResult.passed,
          rounds: loopResult.roundsExecuted,
          out_written: opts.out || null,
          ledger_written: opts.ledger || 'logs/repair-ledger.jsonl',
        },
      }) + '\n'
    );
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err), 1));
