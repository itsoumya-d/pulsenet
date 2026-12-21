import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildLlmAuditEnvelope,
  runControlPlanePythonCli,
  triageDeviceReadings,
  verifyEnvelopeWithControlPlane,
} from '../../dist/index.mjs';

function hasControlPlaneModule() {
  try {
    const env = { ...process.env };
    if (process.env.LLM_CONTROL_PLANE_PYTHONPATH) {
      env.PYTHONPATH = process.env.LLM_CONTROL_PLANE_PYTHONPATH;
    }
    execFileSync('python3', ['-c', 'import llm_control_plane.cli'], {
      stdio: 'ignore',
      env,
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

function localContractRunner(envelope) {
  const hasEnvelope =
    typeof envelope.text === 'string' &&
    typeof envelope.provider === 'string' &&
    typeof envelope.model === 'string' &&
    typeof envelope.usage === 'object' &&
    typeof envelope.cost_usd === 'number' &&
    typeof envelope.latency_ms === 'number' &&
    typeof envelope.trace_id === 'string' &&
    typeof envelope.audit_seq === 'number';
  const traceClean =
    typeof envelope.trace_id === 'string' &&
    envelope.trace_id.length > 0 &&
    envelope.trace_id === envelope.trace_id.trim();
  const usageValid =
    envelope.usage.prompt_tokens >= 0 &&
    envelope.usage.completion_tokens >= 0 &&
    envelope.usage.total_tokens ===
      envelope.usage.prompt_tokens + envelope.usage.completion_tokens;
  const metricsValid = envelope.cost_usd >= 0 && envelope.latency_ms >= 0;
  const textValid =
    envelope.text.trim().length > 0 && envelope.provider.trim().length > 0;
  const score =
    (hasEnvelope ? 20 : 0) +
    (traceClean ? 10 : 0) +
    (usageValid ? 20 : 0) +
    (metricsValid ? 20 : 0) +
    (textValid ? 30 : 0);
  const passed = score >= 80;
  return {
    exitCode: passed ? 0 : 2,
    stdout: JSON.stringify({ score, threshold: 80, passed }),
  };
}

const fixturePath = resolve(
  process.cwd(),
  'integrations/llm-control-plane/fixtures/telemetry-window.json'
);
const raw = JSON.parse(readFileSync(fixturePath, 'utf-8'));
const triage = triageDeviceReadings(raw.readings, raw.config);
const envelope = buildLlmAuditEnvelope(triage, raw.config, 1);
const live = hasControlPlaneModule();
const verdict = verifyEnvelopeWithControlPlane(
  envelope,
  live ? (env) => runControlPlanePythonCli(env) : localContractRunner
);

console.log(
  JSON.stringify(
    {
      cliMode: live ? 'llm_control_plane_cli' : 'contract_runner',
      totalReadings: triage.totalReadings,
      acceptedCount: triage.acceptedCount,
      silentCount: triage.silentCount,
      lateCount: triage.lateCount,
      garbageCount: triage.garbageCount,
      quarantineCount: triage.quarantineQueue.length,
      droppedOverflowCount: triage.droppedOverflowCount,
      allAlertsActionable: triage.alerts.every(
        (a) => a.action.length > 0 && a.reason.length > 0
      ),
      verdictScore: verdict.score,
      verdictPassed: verdict.passed,
    },
    null,
    2
  )
);
