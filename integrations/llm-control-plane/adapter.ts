import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type ControlPlaneErrorCode = 'EMPTY_INPUT' | 'MALFORMED_INPUT' | 'CLI_FAILURE';

export class ControlPlaneBridgeError extends Error {
  constructor(
    public readonly code: ControlPlaneErrorCode,
    message: string
  ) {
    super(`${code}: ${message}`);
    this.name = 'ControlPlaneBridgeError';
  }
}

export interface TelemetryReading {
  deviceId: string;
  timestampMs: number;
  latencyMs: number;
  eventsCount: number;
  noiseLevel: number;
  rawPayload?: string;
}

export interface TelemetryWindowConfig {
  appId: string;
  windowEndMs: number;
  silentAfterMs: number;
  maxLagMs: number;
  maxQueueSize: number;
  traceId: string;
  summaryText?: string;
}

export interface QuarantineAlert {
  deviceId: string;
  kind: 'silent' | 'late' | 'garbage';
  reason: string;
  action: string;
}

export interface TriageReport {
  appId: string;
  totalReadings: number;
  acceptedCount: number;
  silentCount: number;
  lateCount: number;
  garbageCount: number;
  droppedOverflowCount: number;
  quarantineQueue: QuarantineAlert[];
  alerts: QuarantineAlert[];
  totalEventsAccepted: number;
  meanAcceptedLatencyMs: number;
}

export interface LlmGatewayEnvelope {
  text: string;
  provider: string;
  model: string;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  cost_usd: number;
  latency_ms: number;
  trace_id: string;
  audit_seq: number;
}

export interface ControlPlaneCliExecOutput {
  exitCode: number;
  stdout: string;
}

export type ControlPlaneCliRunner = (
  envelope: LlmGatewayEnvelope
) => ControlPlaneCliExecOutput;

export interface ControlPlaneVerdict {
  score: number;
  threshold: number;
  passed: boolean;
  rawExitCode: number;
}

function validateConfig(config: TelemetryWindowConfig): void {
  if (!config || typeof config !== 'object') {
    throw new ControlPlaneBridgeError('EMPTY_INPUT', 'window config is required');
  }
  if (typeof config.appId !== 'string' || !config.appId.trim()) {
    throw new ControlPlaneBridgeError('EMPTY_INPUT', 'appId must be non-empty');
  }
  if (typeof config.traceId !== 'string' || !config.traceId.trim()) {
    throw new ControlPlaneBridgeError('EMPTY_INPUT', 'traceId must be non-empty');
  }
  if (
    !Number.isFinite(config.windowEndMs) ||
    !Number.isFinite(config.silentAfterMs) ||
    !Number.isFinite(config.maxLagMs) ||
    config.silentAfterMs < 0 ||
    config.maxLagMs < 0
  ) {
    throw new ControlPlaneBridgeError(
      'MALFORMED_INPUT',
      'window timestamps and lag bounds must be non-negative finite numbers'
    );
  }
  if (!Number.isInteger(config.maxQueueSize) || config.maxQueueSize < 1) {
    throw new ControlPlaneBridgeError(
      'MALFORMED_INPUT',
      'maxQueueSize must be an integer >= 1'
    );
  }
}

function classifyGarbageReason(r: TelemetryReading): string | null {
  if (!r || typeof r !== 'object') return 'non-object reading';
  if (typeof r.deviceId !== 'string' || !r.deviceId.trim()) return 'missing deviceId';
  if (!Number.isFinite(r.timestampMs) || r.timestampMs < 0) return 'invalid timestampMs';
  if (!Number.isFinite(r.latencyMs) || r.latencyMs < 0) return 'negative or NaN latencyMs';
  if (!Number.isInteger(r.eventsCount) || r.eventsCount < 0) return 'invalid eventsCount';
  if (!Number.isFinite(r.noiseLevel) || r.noiseLevel < 0) return 'invalid noiseLevel';
  if (typeof r.rawPayload === 'string' && r.rawPayload.length > 0) {
    try {
      JSON.parse(r.rawPayload);
    } catch {
      return 'malformed rawPayload JSON';
    }
  }
  return null;
}

export function triageDeviceReadings(
  readings: readonly TelemetryReading[],
  config: TelemetryWindowConfig
): TriageReport {
  validateConfig(config);
  if (!Array.isArray(readings) || readings.length === 0) {
    throw new ControlPlaneBridgeError('EMPTY_INPUT', 'readings batch must be non-empty');
  }

  let acceptedCount = 0;
  let silentCount = 0;
  let lateCount = 0;
  let garbageCount = 0;
  let droppedOverflowCount = 0;
  let totalEventsAccepted = 0;
  let latencySumMs = 0;
  const alerts: QuarantineAlert[] = [];
  const quarantineQueue: QuarantineAlert[] = [];

  const enqueue = (alert: QuarantineAlert) => {
    alerts.push(alert);
    if (quarantineQueue.length >= config.maxQueueSize) {
      quarantineQueue.shift();
      droppedOverflowCount += 1;
    }
    quarantineQueue.push(alert);
  };

  for (const r of readings) {
    const deviceId = typeof r?.deviceId === 'string' && r.deviceId.trim() ? r.deviceId.trim() : 'unknown-device';
    const garbageReason = classifyGarbageReason(r);
    if (garbageReason) {
      garbageCount += 1;
      enqueue({
        deviceId,
        kind: 'garbage',
        reason: garbageReason,
        action: `Quarantine device '${deviceId}' and inspect serializer schema before re-enabling ingestion.`,
      });
      continue;
    }

    const lagMs = config.windowEndMs - r.timestampMs;
    if (lagMs > config.silentAfterMs) {
      silentCount += 1;
      enqueue({
        deviceId,
        kind: 'silent',
        reason: `heartbeat silent for ${lagMs}ms (limit ${config.silentAfterMs}ms)`,
        action: `Page on-call for '${deviceId}' connectivity check or mark beacon offline.`,
      });
      continue;
    }
    if (lagMs > config.maxLagMs || lagMs < -config.maxLagMs) {
      lateCount += 1;
      enqueue({
        deviceId,
        kind: 'late',
        reason: `reading age ${lagMs}ms outside window (+/-${config.maxLagMs}ms)`,
        action: `Route '${deviceId}' batch to late-arrival backfill partition and check NTP skew.`,
      });
      continue;
    }

    acceptedCount += 1;
    totalEventsAccepted += r.eventsCount;
    latencySumMs += r.latencyMs;
  }

  return {
    appId: config.appId.trim(),
    totalReadings: readings.length,
    acceptedCount,
    silentCount,
    lateCount,
    garbageCount,
    droppedOverflowCount,
    quarantineQueue,
    alerts,
    totalEventsAccepted,
    meanAcceptedLatencyMs:
      acceptedCount > 0 ? Math.round((latencySumMs / acceptedCount) * 100) / 100 : 0,
  };
}

export function buildLlmAuditEnvelope(
  triage: TriageReport,
  config: TelemetryWindowConfig,
  auditSeq = 1
): LlmGatewayEnvelope {
  validateConfig(config);
  const promptTokens = Math.max(12, triage.totalReadings * 8);
  const completionTokens = Math.max(10, triage.alerts.length * 6 + 16);
  const summary =
    config.summaryText?.trim() ||
    `PulseNet telemetry summary for ${triage.appId}: ${triage.acceptedCount}/${triage.totalReadings} accepted, ${triage.silentCount} silent, ${triage.lateCount} late, ${triage.garbageCount} garbage.`;

  return {
    text: summary,
    provider: 'pulsenet-telemetry-bridge',
    model: 'dp-aggregator-v1',
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
    cost_usd: 0,
    latency_ms: triage.meanAcceptedLatencyMs,
    trace_id: config.traceId.trim(),
    audit_seq: auditSeq,
  };
}

export function runControlPlanePythonCli(
  envelope: LlmGatewayEnvelope,
  pythonBin = 'python3'
): ControlPlaneCliExecOutput {
  const dir = mkdtempSync(join(tmpdir(), 'pn-control-plane-'));
  const filePath = join(dir, 'envelope.json');
  try {
    writeFileSync(filePath, `${JSON.stringify(envelope, null, 2)}\n`, 'utf-8');
    const env = { ...process.env };
    if (process.env.LLM_CONTROL_PLANE_PYTHONPATH) {
      env.PYTHONPATH = process.env.LLM_CONTROL_PLANE_PYTHONPATH;
    }
    const stdout = execFileSync(
      pythonBin,
      ['-m', 'llm_control_plane.cli', 'verify', filePath],
      { encoding: 'utf-8', env, timeout: 10000 }
    );
    return { exitCode: 0, stdout };
  } catch (err) {
    const execErr = err as {
      status?: number;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    const stdout =
      typeof execErr.stdout === 'string'
        ? execErr.stdout
        : execErr.stdout?.toString('utf-8') ?? '';
    if (execErr.status === 2 && stdout.trim()) {
      return { exitCode: 2, stdout };
    }
    const stderr =
      typeof execErr.stderr === 'string'
        ? execErr.stderr
        : execErr.stderr?.toString('utf-8') ?? execErr.message ?? 'unknown error';
    return { exitCode: execErr.status ?? 1, stdout: stdout || stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function verifyEnvelopeWithControlPlane(
  envelope: LlmGatewayEnvelope,
  runner: ControlPlaneCliRunner = (env) => runControlPlanePythonCli(env)
): ControlPlaneVerdict {
  const res = runner(envelope);
  if (res.exitCode !== 0 && res.exitCode !== 2) {
    throw new ControlPlaneBridgeError(
      'CLI_FAILURE',
      `llm_control_plane CLI exited with ${res.exitCode}; install llm-control-plane or set LLM_CONTROL_PLANE_PYTHONPATH. Output: ${res.stdout.slice(0, 160)}`
    );
  }
  let parsed: { score?: unknown; threshold?: unknown; passed?: unknown };
  try {
    parsed = JSON.parse(res.stdout) as {
      score?: unknown;
      threshold?: unknown;
      passed?: unknown;
    };
  } catch {
    throw new ControlPlaneBridgeError(
      'CLI_FAILURE',
      'llm_control_plane CLI returned malformed JSON output'
    );
  }
  if (typeof parsed.score !== 'number' || typeof parsed.passed !== 'boolean') {
    throw new ControlPlaneBridgeError(
      'CLI_FAILURE',
      'llm_control_plane CLI JSON missing numeric score or boolean passed'
    );
  }
  return {
    score: parsed.score,
    threshold: typeof parsed.threshold === 'number' ? parsed.threshold : 80,
    passed: parsed.passed,
    rawExitCode: res.exitCode,
  };
}
