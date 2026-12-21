import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildLlmAuditEnvelope,
  ControlPlaneBridgeError,
  triageDeviceReadings,
  verifyEnvelopeWithControlPlane,
} from '../dist/index.mjs';

function makeStubControlPlaneRunner() {
  return (envelope) => {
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
    return {
      exitCode: score >= 80 ? 0 : 2,
      stdout: JSON.stringify({
        score,
        threshold: 80,
        passed: score >= 80,
        checks: [],
      }),
    };
  };
}

describe('llm-control-plane integration bridge', () => {
  const baseConfig = {
    appId: 'pulsenet-prod',
    windowEndMs: 1735689600000,
    silentAfterMs: 30000,
    maxLagMs: 10000,
    maxQueueSize: 4,
    traceId: 'trace-edge-01',
  };

  it('1. normal case: triages clean readings, builds envelope, and passes control-plane verify', () => {
    const readings = [
      {
        deviceId: 'd1',
        timestampMs: 1735689598000,
        latencyMs: 15,
        eventsCount: 20,
        noiseLevel: 0.5,
      },
      {
        deviceId: 'd2',
        timestampMs: 1735689599000,
        latencyMs: 25,
        eventsCount: 30,
        noiseLevel: 0.5,
      },
    ];
    const triage = triageDeviceReadings(readings, baseConfig);
    assert.equal(triage.acceptedCount, 2);
    assert.equal(triage.silentCount, 0);
    assert.equal(triage.lateCount, 0);
    assert.equal(triage.garbageCount, 0);

    const envelope = buildLlmAuditEnvelope(triage, baseConfig, 7);
    assert.equal(envelope.trace_id, 'trace-edge-01');
    assert.equal(
      envelope.usage.total_tokens,
      envelope.usage.prompt_tokens + envelope.usage.completion_tokens
    );

    const verdict = verifyEnvelopeWithControlPlane(envelope, makeStubControlPlaneRunner());
    assert.equal(verdict.passed, true);
    assert.equal(verdict.score, 100);
  });

  it('2. silent, late, and garbage handling: classifies failures and emits actionable alerts', () => {
    const readings = [
      {
        deviceId: 'ok-1',
        timestampMs: 1735689598000,
        latencyMs: 10,
        eventsCount: 5,
        noiseLevel: 0.5,
      },
      {
        deviceId: 'silent-1',
        timestampMs: 1735689550000,
        latencyMs: 12,
        eventsCount: 2,
        noiseLevel: 0.5,
      },
      {
        deviceId: 'late-1',
        timestampMs: 1735689585000,
        latencyMs: 14,
        eventsCount: 3,
        noiseLevel: 0.5,
      },
      {
        deviceId: 'garbage-nan',
        timestampMs: 1735689599000,
        latencyMs: Number.NaN,
        eventsCount: 4,
        noiseLevel: 0.5,
      },
      {
        deviceId: 'garbage-json',
        timestampMs: 1735689599000,
        latencyMs: 12,
        eventsCount: 4,
        noiseLevel: 0.5,
        rawPayload: '{bad',
      },
    ];
    const triage = triageDeviceReadings(readings, baseConfig);
    assert.equal(triage.totalReadings, 5);
    assert.equal(triage.acceptedCount, 1);
    assert.equal(triage.silentCount, 1);
    assert.equal(triage.lateCount, 1);
    assert.equal(triage.garbageCount, 2);
    assert.equal(triage.alerts.length, 4);
    assert.ok(triage.alerts.every((a) => a.action.length > 0 && a.reason.length > 0));
  });

  it('3. bounded queue cap: never exceeds maxQueueSize and records dropped overflow count', () => {
    const config = { ...baseConfig, maxQueueSize: 2 };
    const readings = Array.from({ length: 5 }, (_, idx) => ({
      deviceId: `silent-${idx}`,
      timestampMs: 1735689500000,
      latencyMs: 10,
      eventsCount: 1,
      noiseLevel: 0.5,
    }));
    const triage = triageDeviceReadings(readings, config);
    assert.equal(triage.quarantineQueue.length, 2);
    assert.equal(triage.droppedOverflowCount, 3);
    assert.equal(triage.silentCount, 5);
  });

  it('4. empty & malformed input: rejects empty batch, blank IDs, and invalid queue bounds', () => {
    assert.throws(
      () => triageDeviceReadings([], baseConfig),
      (err) => err instanceof ControlPlaneBridgeError && err.code === 'EMPTY_INPUT'
    );
    assert.throws(
      () => triageDeviceReadings([{ deviceId: 'd1', timestampMs: 1, latencyMs: 1, eventsCount: 1, noiseLevel: 0.5 }], { ...baseConfig, appId: '  ' }),
      (err) => err instanceof ControlPlaneBridgeError && err.code === 'EMPTY_INPUT'
    );
    assert.throws(
      () => triageDeviceReadings([{ deviceId: 'd1', timestampMs: 1, latencyMs: 1, eventsCount: 1, noiseLevel: 0.5 }], { ...baseConfig, maxQueueSize: 0 }),
      (err) => err instanceof ControlPlaneBridgeError && err.code === 'MALFORMED_INPUT'
    );
  });

  it('5. boundary timing: accepts exact lag === maxLagMs and flags lag === maxLagMs + 1', () => {
    const exactBoundary = {
      deviceId: 'edge-exact',
      timestampMs: baseConfig.windowEndMs - baseConfig.maxLagMs,
      latencyMs: 20,
      eventsCount: 4,
      noiseLevel: 0.5,
    };
    const justOver = {
      deviceId: 'edge-over',
      timestampMs: baseConfig.windowEndMs - baseConfig.maxLagMs - 1,
      latencyMs: 20,
      eventsCount: 4,
      noiseLevel: 0.5,
    };
    const exactSilent = {
      deviceId: 'silent-over',
      timestampMs: baseConfig.windowEndMs - baseConfig.silentAfterMs - 1,
      latencyMs: 20,
      eventsCount: 4,
      noiseLevel: 0.5,
    };
    const triage = triageDeviceReadings([exactBoundary, justOver, exactSilent], baseConfig);
    assert.equal(triage.acceptedCount, 1);
    assert.equal(triage.lateCount, 1);
    assert.equal(triage.silentCount, 1);
  });

  it('6. dependency failure & fixture integration: handles CLI errors and runs example end to end', () => {
    const triage = triageDeviceReadings(
      [
        {
          deviceId: 'd1',
          timestampMs: 1735689598000,
          latencyMs: 10,
          eventsCount: 2,
          noiseLevel: 0.5,
        },
      ],
      baseConfig
    );
    const envelope = buildLlmAuditEnvelope(triage, baseConfig);
    assert.throws(
      () =>
        verifyEnvelopeWithControlPlane(envelope, () => ({
          exitCode: 1,
          stdout: 'No module named llm_control_plane',
        })),
      (err) => err instanceof ControlPlaneBridgeError && err.code === 'CLI_FAILURE'
    );
    assert.throws(
      () =>
        verifyEnvelopeWithControlPlane(envelope, () => ({
          exitCode: 0,
          stdout: '{bad-json',
        })),
      (err) => err instanceof ControlPlaneBridgeError && err.code === 'CLI_FAILURE'
    );

    const fixturePath = resolve(
      process.cwd(),
      'integrations/llm-control-plane/fixtures/telemetry-window.json'
    );
    const raw = JSON.parse(readFileSync(fixturePath, 'utf-8'));
    const report = triageDeviceReadings(raw.readings, raw.config);
    assert.equal(
      report.acceptedCount + report.silentCount + report.lateCount + report.garbageCount,
      report.totalReadings
    );

    const stdout = execFileSync(
      process.execPath,
      [resolve(process.cwd(), 'integrations/llm-control-plane/example.mjs')],
      { encoding: 'utf-8' }
    );
    const summary = JSON.parse(stdout);
    assert.equal(summary.totalReadings, 9);
    assert.equal(summary.quarantineCount, 4);
    assert.equal(summary.verdictPassed, true);
  });
});
