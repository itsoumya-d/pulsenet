import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EnterpriseSystemIntegrator } from '../dist/index.mjs';

test('normal case: validates and dispatches payload to crm integration successfully', async () => {
  const integrator = new EnterpriseSystemIntegrator();
  let receivedPayload = null;
  let receivedHeaders = null;

  integrator.registerIntegration({
    system: 'crm',
    endpoint: 'https://crm.internal/api/v1/telemetry',
    apiKey: 'crm-secret-token',
    requiredFields: ['tenantId', 'activeAgents'],
    transportFn: async (url, body, headers) => {
      receivedPayload = JSON.parse(body);
      receivedHeaders = headers;
      return { ok: true, status: 200, text: '{"status":"received"}' };
    },
  });

  const payload = {
    tenantId: 'tenant-enterprise-99',
    activeAgents: 14,
    interactionMetrics: { responseTimeMs: 420, containmentRate: 0.88 },
  };

  const validation = integrator.validatePayload('crm', payload);
  assert.equal(validation.valid, true);
  assert.equal(validation.errors.length, 0);

  const res = await integrator.dispatch('crm', payload);
  assert.equal(res.success, true);
  assert.equal(res.status, 200);
  assert.equal(receivedPayload.tenantId, 'tenant-enterprise-99');
  assert.equal(receivedHeaders.Authorization, 'Bearer crm-secret-token');
  assert.equal(receivedHeaders['X-Enterprise-System'], 'crm');
});

test('empty case: rejects empty payload with clear error', () => {
  const integrator = new EnterpriseSystemIntegrator();
  integrator.registerIntegration({
    system: 'ticketing',
    endpoint: 'https://tickets.internal/events',
  });

  const res = integrator.validatePayload('ticketing', {});
  assert.equal(res.valid, false);
  assert.match(res.errors[0], /empty payload/i);
});

test('malformed case: rejects invalid non-object payload or malformed types', () => {
  const integrator = new EnterpriseSystemIntegrator();
  integrator.registerIntegration({
    system: 'telephony',
    endpoint: 'https://telephony.internal/call-events',
  });

  const nullRes = integrator.validatePayload('telephony', null);
  assert.equal(nullRes.valid, false);
  assert.match(nullRes.errors[0], /invalid payload/i);

  const strRes = integrator.validatePayload('telephony', 'malformed string payload');
  assert.equal(strRes.valid, false);
  assert.match(strRes.errors[0], /invalid payload/i);

  const arrayRes = integrator.validatePayload('telephony', [1, 2, 3]);
  assert.equal(arrayRes.valid, false);
  assert.match(arrayRes.errors[0], /invalid payload/i);
});

test('boundary case: rejects payload that exceeds maxPayloadBytes boundary limit', () => {
  const integrator = new EnterpriseSystemIntegrator();
  integrator.registerIntegration({
    system: 'data_platform',
    endpoint: 'https://warehouse.internal/stream',
    maxPayloadBytes: 128,
  });

  const oversizedPayload = {
    data: 'X'.repeat(256),
  };

  const res = integrator.validatePayload('data_platform', oversizedPayload);
  assert.equal(res.valid, false);
  assert.match(res.errors[0], /exceeds maximum allowed 128B limit/i);
});

test('missing case: rejects payload with missing required enterprise fields', () => {
  const integrator = new EnterpriseSystemIntegrator();
  integrator.registerIntegration({
    system: 'crm',
    endpoint: 'https://crm.internal/api',
    requiredFields: ['tenantId', 'workflowId', 'environment'],
  });

  const partialPayload = {
    tenantId: 'tenant-42',
    environment: 'production',
  };

  const res = integrator.validatePayload('crm', partialPayload);
  assert.equal(res.valid, false);
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0], /missing required field: workflowId/i);
});

test('failing dependency case: handles timeout or bad response from enterprise endpoint with clear error', async () => {
  const integrator = new EnterpriseSystemIntegrator();
  integrator.registerIntegration({
    system: 'ticketing',
    endpoint: 'https://failing-endpoint.internal',
    transportFn: async () => {
      throw new Error('Analytics request timed out after 5000ms');
    },
  });

  const resTimeout = await integrator.dispatch('ticketing', { issueId: 'T-101' });
  assert.equal(resTimeout.success, false);
  assert.equal(resTimeout.status, 408);
  assert.match(resTimeout.message, /timed out/i);

  integrator.registerIntegration({
    system: 'telephony',
    endpoint: 'https://500-endpoint.internal',
    transportFn: async () => {
      return { ok: false, status: 503, text: 'Service Unavailable' };
    },
  });

  const resHttp = await integrator.dispatch('telephony', { callId: 'C-202' });
  assert.equal(resHttp.success, false);
  assert.equal(resHttp.status, 503);
  assert.match(resHttp.message, /error status: 503/i);
});

test('guardrail property: rejects pii email patterns under strict compliance guardrails', () => {
  const integrator = new EnterpriseSystemIntegrator();
  integrator.registerIntegration({
    system: 'crm',
    endpoint: 'https://crm.internal/api',
    allowPii: false,
  });

  const payloadWithPii = {
    conversationSummary: 'Customer contact user@example.com requested refund',
  };

  const res = integrator.validatePayload('crm', payloadWithPii);
  assert.equal(res.valid, false);
  assert.match(res.errors[0], /pii guardrail violation: email detected/i);
});

test('property: maintains cumulative dispatch metrics across multiple enterprise endpoints', async () => {
  const integrator = new EnterpriseSystemIntegrator();
  let calls = 0;
  integrator.registerIntegration({
    system: 'data_platform',
    endpoint: 'https://data.internal/sink',
    transportFn: async () => {
      calls++;
      return calls % 2 === 1 ? { ok: true, status: 200 } : { ok: false, status: 500 };
    },
  });

  await integrator.dispatch('data_platform', { batch: 1 });
  await integrator.dispatch('data_platform', { batch: 2 });
  await integrator.dispatch('data_platform', { batch: 3 });

  const stats = integrator.getStats('data_platform');
  assert.equal(stats.dispatchedCount, 2);
  assert.equal(stats.failureCount, 1);
  assert.ok(stats.lastAttemptAt > 0);
});
