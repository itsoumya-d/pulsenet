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

export { type CheckEvaluation, type CheckKind, DEFAULT_RUBRIC_PATH, type DataClassification, DataGovernanceAuditor, type DeliveryStatus, type DeltaTablePlan, type DispatchResult, type EnrichedRecord, type EnterpriseIntegrationConfig, EnterpriseSystemIntegrator, type EnterpriseSystemType, FederatedAggregator, type GovernanceAuditOptions, type GovernanceAuditReport, type GovernanceFinding, type GovernancePolicy, type IntegrationStats, LakehouseQualityPipeline, type LedgerEntry, type LineageMetadata, type LoopResult, type MaintenanceDirectives, type PipelineValidationResult, type PolicyLoaderFn, PulseNet, type PulseNetOptions, type QualityRule, type QualityRuleType, type QuarantinedRecord, type RepairResult, type RubricCheck, type RubricCheckId, type RubricConfig, type ScdRecord, type TableMaintenanceStats, type ValidationResult, type VerifyAndRepairOptions, type VerifyResult, appendLedgerLine, auditPipelineGovernance, computeRecordHash, formatLedgerEntry, loadRubric, repairPayload, validateRubric, verifyAndRepairLoop, verifyPayload };
