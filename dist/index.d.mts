interface PulseNetOptions {
    endpoint: string;
    appId: string;
    flushInterval?: number;
    debug?: boolean;
}
interface PulseNetPayload {
    appId: string;
    period: {
        start: number;
        end: number;
    };
    pageViews: Record<string, number>;
    events: Record<string, number>;
    sessions: {
        count: number;
        avgDurationSec: number;
        bounceRate: number;
    };
    timing: Record<string, {
        p50: number;
        p95: number;
        p99: number;
    }>;
    referrers: Record<string, number>;
    devices: Record<string, number>;
    noiseLevel: number;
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

type CheckKind = 'mechanical' | 'non_mechanical';
type RubricCheckId = 'app_id_format' | 'required_containers' | 'numeric_bounds' | 'period_bounds' | 'telemetry_semantics';
interface RubricCheck {
    id: RubricCheckId;
    description: string;
    weight: number;
    threshold: number;
    kind: CheckKind;
}
interface RubricConfig {
    passThreshold: number;
    maxRounds: number;
    checks: RubricCheck[];
}
interface CheckEvaluation {
    id: RubricCheckId;
    description: string;
    kind: CheckKind;
    weight: number;
    threshold: number;
    value: number;
    score: number;
    passed: boolean;
    reason: string;
}
interface VerifyResult {
    score: number;
    passThreshold: number;
    passed: boolean;
    checks: CheckEvaluation[];
    mechanicalFailures: CheckEvaluation[];
    nonMechanicalFailures: CheckEvaluation[];
}
interface RepairResult {
    payload: PulseNetPayload;
    appliedFixes: string[];
    humanReport: string[];
    modified: boolean;
}
interface LedgerEntry {
    round: number;
    timestamp: string;
    scoreBefore: number;
    scoreAfter: number;
    passed: boolean;
    appliedFixes: string[];
    humanReport: string[];
    checkResults: Array<{
        id: RubricCheckId;
        passed: boolean;
        score: number;
        kind: CheckKind;
        reason: string;
    }>;
}
interface VerifyAndRepairOptions {
    rubric?: RubricConfig;
    rubricPath?: string;
    ledgerPath?: string;
    maxRounds?: number;
}
interface LoopResult {
    payload: PulseNetPayload;
    initialScore: number;
    finalScore: number;
    passed: boolean;
    roundsExecuted: number;
    requiresHumanReview: boolean;
    humanReport: string[];
    appliedFixes: string[];
    verifyResult: VerifyResult;
    ledger: LedgerEntry[];
}
declare const DEFAULT_RUBRIC_PATH = "rubric.json";
declare function validateRubric(config: RubricConfig): RubricConfig;
declare function loadRubric(rubricPath?: string): RubricConfig;
declare function verifyPayload(payload: PulseNetPayload, rubric?: RubricConfig): VerifyResult;
declare function repairPayload(payload: PulseNetPayload, verifyResult: VerifyResult): RepairResult;
declare function formatLedgerEntry(entry: LedgerEntry): string;
declare function appendLedgerLine(ledgerPath: string, entry: LedgerEntry): void;
declare function verifyAndRepairLoop(payload: PulseNetPayload, options?: VerifyAndRepairOptions): LoopResult;

type DataClassification = 'public' | 'internal' | 'confidential' | 'restricted';
interface LineageMetadata {
    datasetId: string;
    sourceUri: string;
    owner: string;
    classification: DataClassification;
    retentionDays: number;
    allowRawPii?: boolean;
}
interface GovernanceAuditOptions {
    cohortField: string;
    outcomeField: string;
    minParityRatio?: number;
    maxRetentionDays?: number;
}
interface GovernancePolicy {
    maxRetentionDays: number;
    minParityRatio: number;
    piiFieldPatterns: RegExp[];
}
interface GovernanceFinding {
    control: 'lineage_metadata' | 'pii_redaction' | 'retention_policy' | 'cohort_parity';
    message: string;
    nextAction: string;
}
interface GovernanceAuditReport {
    datasetId: string;
    passed: boolean;
    controlsTotal: number;
    controlsPassed: number;
    parityRatio: number;
    cohortRates: Record<string, number>;
    findings: GovernanceFinding[];
    auditHash: string;
}
type PolicyLoaderFn = (lineage: LineageMetadata) => Promise<Partial<GovernancePolicy>> | Partial<GovernancePolicy>;
declare class DataGovernanceAuditor {
    private readonly policyLoader?;
    constructor(policyLoader?: PolicyLoaderFn);
    audit(records: Record<string, unknown>[], lineage: LineageMetadata, options: GovernanceAuditOptions): Promise<GovernanceAuditReport>;
}
declare function auditPipelineGovernance(records: Record<string, unknown>[], lineage: LineageMetadata, options: GovernanceAuditOptions): Promise<GovernanceAuditReport>;

type StoreKind = 'warehouse' | 'vector_store' | 'metadata_store' | 'object_store';
type EtlErrorCode = 'INVALID_INPUT' | 'CYCLE_DETECTED' | 'DATASET_NOT_FOUND' | 'STAGE_TIMEOUT' | 'STAGE_FAILED' | 'CHECKPOINT_ERROR';
declare class EtlPipelineError extends Error {
    readonly code: EtlErrorCode;
    readonly stageId?: string;
    constructor(code: EtlErrorCode, message: string, stageId?: string);
}
interface CatalogDataset {
    datasetId: string;
    storeKind: StoreKind;
    sourceUri: string;
    owner: string;
    tags: string[];
    schemaFields: string[];
    upstreamIds?: string[];
    description?: string;
}
interface DiscoveryQuery {
    text?: string;
    storeKind?: StoreKind;
    tag?: string;
    field?: string;
    limit?: number;
}
interface LineageImpactReport {
    datasetId: string;
    upstream: string[];
    downstream: string[];
    lineageEdges: Array<{
        from: string;
        to: string;
    }>;
}
interface DeadLetterEntry<T = unknown> {
    stageId: string;
    record: T;
    error: string;
}
interface EtlStage<T = Record<string, unknown>> {
    stageId: string;
    maxRetries?: number;
    transform: (record: T, batchIndex: number) => Promise<T> | T;
}
interface CheckpointState<T = Record<string, unknown>> {
    completedStageIndex: number;
    records: T[];
}
interface CheckpointStore<T = Record<string, unknown>> {
    load: (runId: string) => Promise<CheckpointState<T> | null> | CheckpointState<T> | null;
    save: (runId: string, state: CheckpointState<T>) => Promise<void> | void;
}
interface FaultTolerantEtlOptions<T = Record<string, unknown>> {
    runId: string;
    datasetId: string;
    records: T[];
    stages: EtlStage<T>[];
    checkpointStore?: CheckpointStore<T>;
    timeoutMs?: number;
    isolateRecordFailures?: boolean;
}
interface EtlExecutionReport<T = Record<string, unknown>> {
    runId: string;
    datasetId: string;
    status: 'completed';
    inputCount: number;
    processedCount: number;
    deadLetterCount: number;
    outputRecords: T[];
    deadLetters: DeadLetterEntry<T>[];
    resumedStagesSkipped: number;
    executedStages: string[];
    elapsedMs: number;
}
declare class DataDiscoveryCatalog {
    private datasets;
    register(dataset: CatalogDataset): CatalogDataset;
    private hasUpstream;
    search(query?: DiscoveryQuery): CatalogDataset[];
    traceLineage(datasetId: string): LineageImpactReport;
}
declare class InMemoryCheckpointStore<T = Record<string, unknown>> implements CheckpointStore<T> {
    private map;
    load(runId: string): CheckpointState<T> | null;
    save(runId: string, state: CheckpointState<T>): void;
}
declare function runFaultTolerantEtlPipeline<T = Record<string, unknown>>(options: FaultTolerantEtlOptions<T>): Promise<EtlExecutionReport<T>>;

type RegionCode = 'GB' | 'DE' | 'FR' | 'NL' | 'ES' | 'IT';
type MeasurementUnit = 'ms' | 'count' | 'percent' | 'mm' | 'celsius';
interface RegionalCategoryEvent {
    eventId: string;
    region: RegionCode;
    category: string;
    metricName: string;
    value: number;
    unit: MeasurementUnit;
    aiAssisted: boolean;
    aiConsentGranted: boolean;
    humanReviewed: boolean;
    recordedAtIso: string;
}
type SubscriberHandler = (event: RegionalCategoryEvent) => Promise<void> | void;
interface TopicSubscription {
    topic: string;
    subscriberId: string;
    handler: SubscriberHandler;
}
interface RegionalRouterConfig {
    enabledCategories: Partial<Record<RegionCode, string[]>>;
    subscriberTimeoutMs?: number;
    subscriptions?: TopicSubscription[];
}
interface DispatchOptions {
    strictSubscribers?: boolean;
}
interface DeadLetterRecord {
    eventId: string;
    reason: string;
}
interface DeliveryFailureRecord {
    subscriberId: string;
    eventId: string;
    error: string;
}
interface RegionalDispatchReport {
    totalEvents: number;
    publishedCount: number;
    duplicateSkippedCount: number;
    deadLetterCount: number;
    deliveredByTopic: Record<string, number>;
    deadLetters: DeadLetterRecord[];
    deliveryFailures: DeliveryFailureRecord[];
}
declare class RegionalCategoryRouter {
    private readonly enabled;
    private readonly subs;
    private readonly seenIds;
    private readonly timeoutMs;
    constructor(config: RegionalRouterConfig);
    subscribe(topic: string, subscriberId: string, handler: SubscriberHandler): void;
    publishBatch(events: RegionalCategoryEvent[], options?: DispatchOptions): Promise<RegionalDispatchReport>;
}
declare function dispatchRegionalCategoryBatch(events: RegionalCategoryEvent[], config: RegionalRouterConfig, options?: DispatchOptions): Promise<RegionalDispatchReport>;

type CohortSegment = 'champions' | 'loyal' | 'potential' | 'at_risk' | 'dormant';
type ExperimentVariant = 'control' | 'treatment';
interface CustomerActivityEvent {
    customerId: string;
    timestampMs: number;
    amountCents: number;
    variant?: ExperimentVariant;
    converted?: boolean;
}
interface CohortProfile {
    customerId: string;
    recencyDays: number;
    frequency: number;
    monetaryCents: number;
    rfmScore: number;
    segment: CohortSegment;
    propensity: number;
}
interface ExperimentEvaluation {
    control: {
        users: number;
        conversions: number;
        conversionRate: number;
    };
    treatment: {
        users: number;
        conversions: number;
        conversionRate: number;
    };
    absoluteLift: number;
    relativeLift: number;
    zScore: number;
    pValue: number;
    significant: boolean;
    sampleRatioMismatch: boolean;
}
interface CohortExperimentReport {
    totalEvents: number;
    totalCustomers: number;
    totalSpendCents: number;
    cohorts: CohortProfile[];
    experiment: ExperimentEvaluation;
    durationMs: number;
}
declare class CohortExperimentError extends Error {
    constructor(message: string);
}
declare function scoreCustomerPropensity(p: Pick<CohortProfile, 'recencyDays' | 'frequency' | 'monetaryCents'>): number;
declare function segmentCustomerCohorts(events: CustomerActivityEvent[], referenceNowMs?: number): CohortProfile[];
declare function evaluateCohortExperiment(assignments: Array<{
    customerId: string;
    variant?: ExperimentVariant;
    converted?: boolean;
}>, alpha?: number): ExperimentEvaluation;
declare function runCohortExperimentPipeline(events: CustomerActivityEvent[], options?: {
    referenceNowMs?: number;
    significanceAlpha?: number;
    sink?: {
        publish: (r: CohortExperimentReport) => Promise<void> | void;
    };
}): Promise<CohortExperimentReport>;

type ControlPlaneErrorCode = 'EMPTY_INPUT' | 'MALFORMED_INPUT' | 'CLI_FAILURE';
declare class ControlPlaneBridgeError extends Error {
    readonly code: ControlPlaneErrorCode;
    constructor(code: ControlPlaneErrorCode, message: string);
}
interface TelemetryReading {
    deviceId: string;
    timestampMs: number;
    latencyMs: number;
    eventsCount: number;
    noiseLevel: number;
    rawPayload?: string;
}
interface TelemetryWindowConfig {
    appId: string;
    windowEndMs: number;
    silentAfterMs: number;
    maxLagMs: number;
    maxQueueSize: number;
    traceId: string;
    summaryText?: string;
}
interface QuarantineAlert {
    deviceId: string;
    kind: 'silent' | 'late' | 'garbage';
    reason: string;
    action: string;
}
interface TriageReport {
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
interface LlmGatewayEnvelope {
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
interface ControlPlaneCliExecOutput {
    exitCode: number;
    stdout: string;
}
type ControlPlaneCliRunner = (envelope: LlmGatewayEnvelope) => ControlPlaneCliExecOutput;
interface ControlPlaneVerdict {
    score: number;
    threshold: number;
    passed: boolean;
    rawExitCode: number;
}
declare function triageDeviceReadings(readings: readonly TelemetryReading[], config: TelemetryWindowConfig): TriageReport;
declare function buildLlmAuditEnvelope(triage: TriageReport, config: TelemetryWindowConfig, auditSeq?: number): LlmGatewayEnvelope;
declare function runControlPlanePythonCli(envelope: LlmGatewayEnvelope, pythonBin?: string): ControlPlaneCliExecOutput;
declare function verifyEnvelopeWithControlPlane(envelope: LlmGatewayEnvelope, runner?: ControlPlaneCliRunner): ControlPlaneVerdict;

export { type CatalogDataset, type CheckEvaluation, type CheckKind, type CheckpointState, type CheckpointStore, CohortExperimentError, type CohortExperimentReport, type CohortProfile, type CohortSegment, ControlPlaneBridgeError, type ControlPlaneCliExecOutput, type ControlPlaneCliRunner, type ControlPlaneErrorCode, type ControlPlaneVerdict, type CustomerActivityEvent, DEFAULT_RUBRIC_PATH, type DataClassification, DataDiscoveryCatalog, DataGovernanceAuditor, type DeadLetterEntry, type DeadLetterRecord, type DeliveryFailureRecord, type DeliveryStatus, type DeltaTablePlan, type DiscoveryQuery, type DispatchOptions, type DispatchResult, type EnrichedRecord, type EnterpriseIntegrationConfig, EnterpriseSystemIntegrator, type EnterpriseSystemType, type EtlErrorCode, type EtlExecutionReport, EtlPipelineError, type EtlStage, type ExperimentEvaluation, type ExperimentVariant, type FaultTolerantEtlOptions, FederatedAggregator, type GovernanceAuditOptions, type GovernanceAuditReport, type GovernanceFinding, type GovernancePolicy, InMemoryCheckpointStore, type IntegrationStats, LakehouseQualityPipeline, type LedgerEntry, type LineageImpactReport, type LineageMetadata, type LlmGatewayEnvelope, type LoopResult, type MaintenanceDirectives, type MeasurementUnit, type PipelineValidationResult, type PolicyLoaderFn, PulseNet, type PulseNetOptions, type QualityRule, type QualityRuleType, type QuarantineAlert, type QuarantinedRecord, type RegionCode, type RegionalCategoryEvent, RegionalCategoryRouter, type RegionalDispatchReport, type RegionalRouterConfig, type RepairResult, type RubricCheck, type RubricCheckId, type RubricConfig, type ScdRecord, type StoreKind, type SubscriberHandler, type TableMaintenanceStats, type TelemetryReading, type TelemetryWindowConfig, type TopicSubscription, type TriageReport, type ValidationResult, type VerifyAndRepairOptions, type VerifyResult, appendLedgerLine, auditPipelineGovernance, buildLlmAuditEnvelope, computeRecordHash, dispatchRegionalCategoryBatch, evaluateCohortExperiment, formatLedgerEntry, loadRubric, repairPayload, runCohortExperimentPipeline, runControlPlanePythonCli, runFaultTolerantEtlPipeline, scoreCustomerPropensity, segmentCustomerCohorts, triageDeviceReadings, validateRubric, verifyAndRepairLoop, verifyEnvelopeWithControlPlane, verifyPayload };
