import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'pulsenet-agent.mjs');
const SKILL_PATH = path.join(REPO_ROOT, 'skills', 'pulsenet', 'SKILL.md');
const README_PATH = path.join(REPO_ROOT, 'README.md');

function runAgentCli(args) {
  const stdout = execFileSync('node', [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  });
  return JSON.parse(stdout);
}

describe('PulseNet Agent Skill & CLI Wrapper', () => {
  it('documents >=5 numbered runnable steps in skills/pulsenet/SKILL.md and Use it from an agent in README.md', () => {
    const skillText = fs.readFileSync(SKILL_PATH, 'utf-8');
    const stepMatches = skillText.match(/^[1-9]\.\s+\*\*/gm) || [];
    assert.ok(stepMatches.length >= 5, `Expected >=5 steps in SKILL.md, got ${stepMatches.length}`);
    assert.ok(skillText.includes('scripts/pulsenet-agent.mjs'));
    assert.ok(skillText.toLowerCase().includes('approval') || skillText.includes('--approve'));

    const readmeText = fs.readFileSync(README_PATH, 'utf-8');
    assert.ok(readmeText.includes('## Use it from an agent'));
  });

  it('executes all skill CLI commands end-to-end on fixtures with row conservation and approval gate', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulsenet-skill-'));
    try {
      const payloadFile = path.join(tmpDir, 'payload.json');
      const batchFile = path.join(tmpDir, 'batch.json');
      const repairedOut = path.join(tmpDir, 'repaired.json');
      const ledgerOut = path.join(tmpDir, 'ledger.jsonl');

      const payloadJson = {
        appId: '  ShopFront_App  ',
        period: { start: 1735689600000, end: 1735686000000 },
        pageViews: { '/home': 42, '/broken': -5 },
        events: { click_cta: 9 },
        sessions: { count: 10, avgDurationSec: -12, bounceRate: 1.35 },
        timing: { pageLoad: { p50: 120, p95: 340, p99: 610 } },
        devices: null,
        noiseLevel: -0.25,
      };
      fs.writeFileSync(payloadFile, JSON.stringify(payloadJson, null, 2), 'utf-8');

      const batchJson = {
        datasetId: 'events_gold',
        sourceUri: 'gs://bronze-bucket/events',
        owner: 'data-eng',
        classification: 'internal',
        retentionDays: 90,
        cohortField: 'region',
        outcomeField: 'approved',
        minParityRatio: 0.8,
        maxRetentionDays: 365,
        rules: [
          { field: 'eventName', rule: 'not_null', errorMessage: 'eventName required' },
          { field: 'durationSec', rule: 'range', min: 0, max: 3600, errorMessage: 'durationSec out of range' },
        ],
        records: [
          { eventName: 'signup', durationSec: 12, region: 'UK', approved: true },
          { eventName: 'checkout', durationSec: 45, region: 'DE', approved: true },
          { eventName: '', durationSec: -5, region: 'UK', approved: true },
        ],
      };
      fs.writeFileSync(batchFile, JSON.stringify(batchJson, null, 2), 'utf-8');

      // Step 1: inspect (read-only)
      const inspectRes = runAgentCli(['inspect', '--input', payloadFile]);
      assert.equal(inspectRes.command, 'inspect');
      assert.equal(inspectRes.rows_in, 1);
      assert.equal(inspectRes.rows_in, inspectRes.rows_out + inspectRes.rows_rejected);
      assert.equal(typeof inspectRes.duration_ms, 'number');

      // Step 2: verify (read-only)
      const verifyRes = runAgentCli(['verify', '--input', payloadFile]);
      assert.equal(verifyRes.command, 'verify');
      assert.equal(verifyRes.rows_in, 1);
      assert.equal(verifyRes.rows_out, 0);
      assert.equal(verifyRes.rows_rejected, 1);
      assert.equal(verifyRes.details.passed, false);
      assert.equal(verifyRes.details.score, 25);

      // Step 3: audit (lakehouse validateAndEnrich + governance audit on 3-row batch: 1 quarantined)
      const auditRes = runAgentCli(['audit', '--input', batchFile]);
      assert.equal(auditRes.command, 'audit');
      assert.equal(auditRes.rows_in, 3);
      assert.equal(auditRes.rows_out, 2);
      assert.equal(auditRes.rows_rejected, 1);
      assert.equal(auditRes.details.controls_passed, 4);
      assert.equal(auditRes.details.controls_total, 4);

      // Step 4: etl (isolates failing transform row and preserves row conservation)
      const etlRes = runAgentCli(['etl', '--input', batchFile]);
      assert.equal(etlRes.command, 'etl');
      assert.equal(etlRes.rows_in, 3);
      assert.equal(etlRes.rows_out, 2);
      assert.equal(etlRes.rows_rejected, 1);

      // Step 5a: repair dry-run (no --approve) stops for approval and touches no files
      const dryRepair = runAgentCli([
        'repair',
        '--input', payloadFile,
        '--out', repairedOut,
        '--ledger', ledgerOut,
      ]);
      assert.equal(dryRepair.command, 'repair');
      assert.equal(dryRepair.dry_run, true);
      assert.equal(dryRepair.requires_approval, true);
      assert.equal(dryRepair.details.score_before, 25);
      assert.equal(dryRepair.details.score_after, 100);
      assert.equal(fs.existsSync(repairedOut), false);
      assert.equal(fs.existsSync(ledgerOut), false);

      // Step 5b: repair --approve writes repaired output and ledger; running twice stays idempotent
      const applied1 = runAgentCli([
        'repair',
        '--input', payloadFile,
        '--out', repairedOut,
        '--ledger', ledgerOut,
        '--approve',
      ]);
      assert.equal(applied1.dry_run, false);
      assert.equal(applied1.requires_approval, false);
      assert.equal(applied1.rows_in, 1);
      assert.equal(applied1.rows_out, 1);
      assert.equal(applied1.rows_rejected, 0);
      assert.equal(applied1.details.passed, true);
      assert.equal(applied1.details.score_after, 100);
      assert.equal(fs.existsSync(repairedOut), true);
      assert.equal(fs.existsSync(ledgerOut), true);

      const firstRepairedText = fs.readFileSync(repairedOut, 'utf-8');
      const applied2 = runAgentCli([
        'repair',
        '--input', payloadFile,
        '--out', repairedOut,
        '--ledger', ledgerOut,
        '--approve',
      ]);
      assert.equal(applied2.details.score_after, 100);
      assert.equal(fs.readFileSync(repairedOut, 'utf-8'), firstRepairedText);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exits non-zero on missing --input or unknown subcommand', () => {
    assert.throws(() => runAgentCli(['verify']), /input|required/i);
    assert.throws(() => runAgentCli(['unknown-cmd', '--input', 'rubric.json']), /unknown|command/i);
  });
});
