// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.

export type RegionCode = 'GB' | 'DE' | 'FR' | 'NL' | 'ES' | 'IT';
export type MeasurementUnit = 'ms' | 'count' | 'percent' | 'mm' | 'celsius';

export interface RegionalCategoryEvent {
  eventId: string; region: RegionCode; category: string; metricName: string;
  value: number; unit: MeasurementUnit; aiAssisted: boolean;
  aiConsentGranted: boolean; humanReviewed: boolean; recordedAtIso: string;
}

export type SubscriberHandler = (event: RegionalCategoryEvent) => Promise<void> | void;
export interface TopicSubscription { topic: string; subscriberId: string; handler: SubscriberHandler; }
export interface RegionalRouterConfig { enabledCategories: Partial<Record<RegionCode, string[]>>; subscriberTimeoutMs?: number; subscriptions?: TopicSubscription[]; }
export interface DispatchOptions { strictSubscribers?: boolean; }
export interface DeadLetterRecord { eventId: string; reason: string; }
export interface DeliveryFailureRecord { subscriberId: string; eventId: string; error: string; }
export interface RegionalDispatchReport {
  totalEvents: number; publishedCount: number; duplicateSkippedCount: number; deadLetterCount: number;
  deliveredByTopic: Record<string, number>; deadLetters: DeadLetterRecord[]; deliveryFailures: DeliveryFailureRecord[];
}

const SUPPORTED_REGIONS: ReadonlySet<string> = new Set(['GB', 'DE', 'FR', 'NL', 'ES', 'IT']);
const VALID_UNITS: ReadonlySet<string> = new Set(['ms', 'count', 'percent', 'mm', 'celsius']);
const NON_NEG_UNITS: ReadonlySet<string> = new Set(['ms', 'count', 'mm']);

function validateEvent(evt: RegionalCategoryEvent, enabled: Map<string, Set<string>>): string | null {
  if (!evt || typeof evt !== 'object') return 'event must be an object';
  if (!evt.eventId || typeof evt.eventId !== 'string' || !evt.eventId.trim()) return 'eventId must be a non-empty string';
  if (!SUPPORTED_REGIONS.has(evt.region)) return `unsupported region: ${String(evt.region)}`;
  const cat = typeof evt.category === 'string' ? evt.category.trim() : '';
  if (!cat) return 'category must be a non-empty string';
  if (!enabled.get(evt.region)?.has(cat)) return `category "${cat}" is not enabled for region ${evt.region}`;
  if (!evt.metricName || typeof evt.metricName !== 'string' || !evt.metricName.trim()) return 'metricName must be a non-empty string';
  if (!VALID_UNITS.has(evt.unit)) return `explicit unit required (ms|count|percent|mm|celsius), got "${String(evt.unit)}"`;
  if (typeof evt.value !== 'number' || !Number.isFinite(evt.value)) return 'value must be a finite number';
  if (NON_NEG_UNITS.has(evt.unit) && evt.value < 0) return `value for unit ${evt.unit} must be non-negative`;
  if (evt.unit === 'percent' && (evt.value < 0 || evt.value > 100)) return `percent must be within 0..100, got ${evt.value}`;
  if (typeof evt.recordedAtIso !== 'string' || Number.isNaN(Date.parse(evt.recordedAtIso))) return 'recordedAtIso must be valid ISO';
  if (evt.aiAssisted && evt.aiConsentGranted !== true) return 'aiConsentGranted must be true for AI-assisted events';
  if (evt.aiAssisted && evt.humanReviewed !== true) return 'humanReviewed must be true for AI-assisted events';
  return null;
}

async function runWithTimeout(fn: SubscriberHandler, evt: RegionalCategoryEvent, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(() => fn(evt)),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class RegionalCategoryRouter {
  private readonly enabled = new Map<string, Set<string>>();
  private readonly subs = new Map<string, TopicSubscription[]>();
  private readonly seenIds = new Set<string>();
  private readonly timeoutMs: number;

  constructor(config: RegionalRouterConfig) {
    if (!config || typeof config !== 'object' || !config.enabledCategories) throw new Error('config.enabledCategories required');
    this.timeoutMs = config.subscriberTimeoutMs ?? 2000;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs <= 0) throw new Error('subscriberTimeoutMs must be positive integer');
    for (const [region, cats] of Object.entries(config.enabledCategories)) {
      if (!SUPPORTED_REGIONS.has(region)) throw new Error(`unsupported configured region: ${region}`);
      this.enabled.set(region, new Set((cats ?? []).map((c) => c.trim()).filter(Boolean)));
    }
    for (const s of config.subscriptions ?? []) this.subscribe(s.topic, s.subscriberId, s.handler);
  }

  subscribe(topic: string, subscriberId: string, handler: SubscriberHandler): void {
    if (!topic?.trim()) throw new Error('topic must be non-empty');
    if (!subscriberId?.trim()) throw new Error('subscriberId must be non-empty');
    if (typeof handler !== 'function') throw new Error('handler must be a function');
    const list = this.subs.get(topic.trim()) ?? [];
    list.push({ topic: topic.trim(), subscriberId: subscriberId.trim(), handler });
    this.subs.set(topic.trim(), list);
  }

  async publishBatch(events: RegionalCategoryEvent[], options: DispatchOptions = {}): Promise<RegionalDispatchReport> {
    if (!Array.isArray(events) || events.length === 0) throw new Error('events must be a non-empty array');
    const strict = options.strictSubscribers === true;
    const deliveredByTopic: Record<string, number> = {};
    const deadLetters: DeadLetterRecord[] = [];
    const deliveryFailures: DeliveryFailureRecord[] = [];
    let publishedCount = 0;
    let duplicateSkippedCount = 0;

    for (let i = 0; i < events.length; i++) {
      const evt = events[i];
      const rawId = evt && typeof evt.eventId === 'string' ? evt.eventId.trim() : '';
      const reason = validateEvent(evt, this.enabled);
      if (reason) { deadLetters.push({ eventId: rawId || `index:${i}`, reason }); continue; }
      if (this.seenIds.has(evt.eventId)) { duplicateSkippedCount += 1; continue; }
      this.seenIds.add(evt.eventId);

      const topic = `${evt.region}.${evt.category.trim()}`;
      for (const sub of this.subs.get(topic) ?? []) {
        try {
          await runWithTimeout(sub.handler, evt, this.timeoutMs);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (strict) throw new Error(`subscriber ${sub.subscriberId} failed for ${evt.eventId}: ${msg}`);
          deliveryFailures.push({ subscriberId: sub.subscriberId, eventId: evt.eventId, error: msg });
        }
      }
      deliveredByTopic[topic] = (deliveredByTopic[topic] ?? 0) + 1;
      publishedCount += 1;
    }

    return { totalEvents: events.length, publishedCount, duplicateSkippedCount, deadLetterCount: deadLetters.length, deliveredByTopic, deadLetters, deliveryFailures };
  }
}

export async function dispatchRegionalCategoryBatch(
  events: RegionalCategoryEvent[], config: RegionalRouterConfig, options: DispatchOptions = {}
): Promise<RegionalDispatchReport> {
  return new RegionalCategoryRouter(config).publishBatch(events, options);
}
