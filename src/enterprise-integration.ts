// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Licensed under the Business Source License 1.1 (BSL 1.1).
// See LICENSE file for details. Production use requires a paid license.

export type EnterpriseSystemType = 'crm' | 'ticketing' | 'telephony' | 'data_platform';

export interface EnterpriseIntegrationConfig {
  system: EnterpriseSystemType;
  endpoint: string;
  apiKey?: string;
  maxPayloadBytes?: number;
  requiredFields?: string[];
  allowPii?: boolean;
  timeoutMs?: number;
  customHeaders?: Record<string, string>;
  transportFn?: (
    url: string,
    body: string,
    headers: Record<string, string>,
    timeoutMs: number
  ) => Promise<{ ok: boolean; status: number; text?: string }>;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  sanitizedPayload?: Record<string, unknown>;
}

export interface DispatchResult {
  success: boolean;
  system: EnterpriseSystemType;
  status: number;
  message: string;
  attemptedAt: number;
}

export interface IntegrationStats {
  dispatchedCount: number;
  failureCount: number;
  lastAttemptAt?: number;
}

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const PHONE_REGEX = /\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/;

export class EnterpriseSystemIntegrator {
  private configs: Map<EnterpriseSystemType, EnterpriseIntegrationConfig> = new Map();
  private stats: Map<EnterpriseSystemType, IntegrationStats> = new Map();

  registerIntegration(config: EnterpriseIntegrationConfig): void {
    if (!config || !config.system || !config.endpoint) {
      throw new Error('Invalid integration config: system and endpoint are required');
    }
    this.configs.set(config.system, {
      maxPayloadBytes: 32768,
      allowPii: false,
      timeoutMs: 5000,
      ...config,
    });
    if (!this.stats.has(config.system)) {
      this.stats.set(config.system, { dispatchedCount: 0, failureCount: 0 });
    }
  }

  getIntegration(system: EnterpriseSystemType): EnterpriseIntegrationConfig | undefined {
    return this.configs.get(system);
  }

  getStats(system: EnterpriseSystemType): IntegrationStats | undefined {
    return this.stats.get(system);
  }

  validatePayload(system: EnterpriseSystemType, payload: unknown): ValidationResult {
    const config = this.configs.get(system);
    if (!config) {
      return { valid: false, errors: [`Unregistered enterprise system: ${system}`] };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { valid: false, errors: ['Invalid payload: payload must be a non-null object'] };
    }

    const payloadObj = payload as Record<string, unknown>;
    const keys = Object.keys(payloadObj);
    if (keys.length === 0) {
      return { valid: false, errors: ['Empty payload: payload contains no data fields'] };
    }

    const errors: string[] = [];

    // Check payload size limit
    const serialized = JSON.stringify(payloadObj);
    const maxBytes = config.maxPayloadBytes ?? 32768;
    if (Buffer.byteLength(serialized, 'utf-8') > maxBytes) {
      errors.push(`Payload size ${Buffer.byteLength(serialized, 'utf-8')}B exceeds maximum allowed ${maxBytes}B limit`);
    }

    // Check required fields
    if (config.requiredFields) {
      for (const field of config.requiredFields) {
        if (payloadObj[field] === undefined || payloadObj[field] === null || payloadObj[field] === '') {
          errors.push(`Missing required field: ${field}`);
        }
      }
    }

    // Check PII guardrails if not allowed
    if (!config.allowPii) {
      for (const [k, v] of Object.entries(payloadObj)) {
        if (typeof v === 'string') {
          if (EMAIL_REGEX.test(v)) {
            errors.push(`PII guardrail violation: email detected in field '${k}'`);
          } else if (PHONE_REGEX.test(v)) {
            errors.push(`PII guardrail violation: phone number detected in field '${k}'`);
          }
        }
      }
    }

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    return { valid: true, errors: [], sanitizedPayload: { ...payloadObj } };
  }

  async dispatch(system: EnterpriseSystemType, payload: unknown): Promise<DispatchResult> {
    const config = this.configs.get(system);
    const now = Date.now();
    if (!config) {
      return {
        success: false,
        system,
        status: 404,
        message: `System '${system}' is not configured`,
        attemptedAt: now,
      };
    }

    const validation = this.validatePayload(system, payload);
    const stat = this.stats.get(system)!;
    stat.lastAttemptAt = now;

    if (!validation.valid) {
      stat.failureCount += 1;
      return {
        success: false,
        system,
        status: 400,
        message: `Validation failed: ${validation.errors.join('; ')}`,
        attemptedAt: now,
      };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Enterprise-System': system,
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      ...(config.customHeaders ?? {}),
    };

    const bodyStr = JSON.stringify(validation.sanitizedPayload);
    const timeoutMs = config.timeoutMs ?? 5000;

    try {
      let resp: { ok: boolean; status: number; text?: string };
      if (config.transportFn) {
        resp = await config.transportFn(config.endpoint, bodyStr, headers, timeoutMs);
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const fetchResp = await fetch(config.endpoint, {
            method: 'POST',
            headers,
            body: bodyStr,
            signal: controller.signal,
          });
          const text = await fetchResp.text();
          resp = { ok: fetchResp.ok, status: fetchResp.status, text };
        } finally {
          clearTimeout(timer);
        }
      }

      if (!resp.ok) {
        stat.failureCount += 1;
        return {
          success: false,
          system,
          status: resp.status,
          message: `Endpoint returned error status: ${resp.status}`,
          attemptedAt: now,
        };
      }

      stat.dispatchedCount += 1;
      return {
        success: true,
        system,
        status: resp.status || 200,
        message: 'Dispatched successfully',
        attemptedAt: now,
      };
    } catch (err: any) {
      stat.failureCount += 1;
      const isTimeout = err?.name === 'AbortError' || /(?:timeout|timed out)/i.test(err?.message || '');
      return {
        success: false,
        system,
        status: isTimeout ? 408 : 500,
        message: isTimeout ? 'Request timed out' : `Dispatch network error: ${err?.message || 'unknown'}`,
        attemptedAt: now,
      };
    }
  }
}
