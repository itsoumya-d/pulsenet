interface PulseNetOptions {
    endpoint: string;
    appId: string;
    flushInterval?: number;
    debug?: boolean;
}
/** Cumulative per-instance outcomes. Beacon acceptance is not delivery proof. */
interface DeliveryStatus {
    pendingPayloads: number;
    acknowledgedPayloads: number;
    beaconQueuedPayloads: number;
    droppedPayloads: number;
}

declare class PulseNet {
    private options;
    private aggregator;
    private sessionTracker;
    private transport;
    private timer;
    private enabled;
    private pending;
    private draining?;
    private acknowledgedPayloads;
    private beaconQueuedPayloads;
    private droppedPayloads;
    private boundVisibilityHandler;
    private boundPagehideHandler;
    constructor(options?: any);
    enable(): void;
    disable(): void;
    track(event: string, properties?: Record<string, any>): void;
    pageView(path?: string): void;
    timing(category: string, variable: string, durationMs: number): void;
    flush(): Promise<void>;
    getDeliveryStatus(): DeliveryStatus;
    private enqueueAndFlush;
    private drain;
    destroy(): void;
}

interface AggregateData {
    pageViews: number;
    events: number;
    avgTiming: number;
}
interface GossipMessage {
    type: 'aggregate';
    data: AggregateData;
    contributorCount: number;
}
declare class FederatedAggregator {
    private localAggregate;
    private globalAggregate;
    private contributorCount;
    private peers;
    private eventTarget;
    updateLocal(data: Partial<AggregateData>): void;
    private recomputeGlobal;
    getGlobalAggregate(): AggregateData;
    on(event: 'aggregateUpdated', callback: () => void): void;
    connect(signalingUrl: string, channelId: string): void;
    onPeerAvailable(callback: (peerId: string) => void): void;
    shareLocalAggregates(epsilon?: number, sensitivity?: number): void;
    receivePeerData(peerMessage: GossipMessage): void;
    addPeer(channel: RTCDataChannel): void;
}

type EnterpriseSystemType = 'crm' | 'ticketing' | 'telephony' | 'data_platform';
interface EnterpriseIntegrationConfig {
    system: EnterpriseSystemType;
    endpoint: string;
    apiKey?: string;
    maxPayloadBytes?: number;
    requiredFields?: string[];
    allowPii?: boolean;
    timeoutMs?: number;
    customHeaders?: Record<string, string>;
    transportFn?: (url: string, body: string, headers: Record<string, string>, timeoutMs: number) => Promise<{
        ok: boolean;
        status: number;
        text?: string;
    }>;
}
interface ValidationResult {
    valid: boolean;
    errors: string[];
    sanitizedPayload?: Record<string, unknown>;
}
interface DispatchResult {
    success: boolean;
    system: EnterpriseSystemType;
    status: number;
    message: string;
    attemptedAt: number;
}
interface IntegrationStats {
    dispatchedCount: number;
    failureCount: number;
    lastAttemptAt?: number;
}
declare class EnterpriseSystemIntegrator {
    private configs;
    private stats;
    registerIntegration(config: EnterpriseIntegrationConfig): void;
    getIntegration(system: EnterpriseSystemType): EnterpriseIntegrationConfig | undefined;
    getStats(system: EnterpriseSystemType): IntegrationStats | undefined;
    validatePayload(system: EnterpriseSystemType, payload: unknown): ValidationResult;
    dispatch(system: EnterpriseSystemType, payload: unknown): Promise<DispatchResult>;
}

type QualityRuleType = 'not_null' | 'range' | 'regex';
interface QualityRule {
    field: string;
    rule: QualityRuleType;
    min?: number;
    max?: number;
    pattern?: string;
    errorMessage: string;
}
interface QuarantinedRecord {
    record: Record<string, unknown>;
    errors: string[];
    quarantinedAt: string;
}
interface EnrichedRecord extends Record<string, unknown> {
    _ingestedAt: string;
    _batchId: string;
}
interface PipelineValidationResult {
    validRecords: EnrichedRecord[];
    quarantinedRecords: QuarantinedRecord[];
    totalProcessed: number;
    quarantinedCount: number;
}
interface ScdRecord {
    id: string;
    entityKey: string;
    attributes: Record<string, unknown>;
    version: number;
    effectiveFrom: string;
    effectiveTo: string | null;
    isCurrent: boolean;
    recordHash: string;
    _ingestedAt: string;
    _batchId: string;
}
interface DeltaTablePlan {
    tableName: string;
    partitionBy: string[];
    optimizeTarget: 'Z_ORDER' | 'LIQUID_CLUSTERING';
    zOrderColumns: string[];
    vacuumRetentionHours: number;
}
interface TableMaintenanceStats {
    totalFiles: number;
    fragmentedFiles: number;
    oldestFileHours: number;
}
interface MaintenanceDirectives {
    tableName: string;
    shouldOptimize: boolean;
    optimizeCommand?: string;
    shouldVacuum: boolean;
    vacuumCommand?: string;
    diagnostics: string[];
}
declare function computeRecordHash(attributes: Record<string, unknown>, fields: string[]): string;
declare class LakehouseQualityPipeline {
    private rules;
    private plan?;
    constructor(rules?: QualityRule[], plan?: DeltaTablePlan);
    validateAndEnrich(records: unknown[], batchId: string, timestamp?: string): PipelineValidationResult;
    processScdType2(existingDimension: ScdRecord[], incomingRecords: Record<string, unknown>[], keyField: string, trackFields: string[], batchId: string, timestamp?: string): ScdRecord[];
    generateMaintenancePlan(stats: TableMaintenanceStats): MaintenanceDirectives;
}

export { type DeliveryStatus, type DeltaTablePlan, type DispatchResult, type EnrichedRecord, type EnterpriseIntegrationConfig, EnterpriseSystemIntegrator, type EnterpriseSystemType, FederatedAggregator, type IntegrationStats, LakehouseQualityPipeline, type MaintenanceDirectives, type PipelineValidationResult, PulseNet, type PulseNetOptions, type QualityRule, type QualityRuleType, type QuarantinedRecord, type ScdRecord, type TableMaintenanceStats, type ValidationResult, computeRecordHash };
