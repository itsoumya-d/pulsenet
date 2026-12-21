// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Licensed under the Business Source License 1.1 (BSL 1.1).
// See LICENSE file for details. Production use requires a paid license.
// Contact: soumyadebnath1619@gmail.com

export { PulseNet } from './pulsenet';
export type { PulseNetOptions, DeliveryStatus } from './types';
export { FederatedAggregator } from './federated-aggregator';
export { EnterpriseSystemIntegrator } from './enterprise-integration';
export type {
  EnterpriseSystemType,
  EnterpriseIntegrationConfig,
  ValidationResult,
  DispatchResult,
  IntegrationStats,
} from './enterprise-integration';
export { LakehouseQualityPipeline, computeRecordHash } from './lakehouse-pipeline';
export type {
  QualityRuleType,
  QualityRule,
  QuarantinedRecord,
  EnrichedRecord,
  PipelineValidationResult,
  ScdRecord,
  DeltaTablePlan,
  TableMaintenanceStats,
  MaintenanceDirectives,
} from './lakehouse-pipeline';
export {
  DEFAULT_RUBRIC_PATH,
  validateRubric,
  loadRubric,
  verifyPayload,
  repairPayload,
  formatLedgerEntry,
  appendLedgerLine,
  verifyAndRepairLoop,
} from './verify-repair';
export type {
  CheckKind,
  RubricCheckId,
  RubricCheck,
  RubricConfig,
  CheckEvaluation,
  VerifyResult,
  RepairResult,
  LedgerEntry,
  VerifyAndRepairOptions,
  LoopResult,
} from './verify-repair';
export { DataGovernanceAuditor, auditPipelineGovernance } from './governance-audit';
export type {
  DataClassification,
  LineageMetadata,
  GovernanceAuditOptions,
  GovernancePolicy,
  GovernanceFinding,
  GovernanceAuditReport,
  PolicyLoaderFn,
} from './governance-audit';
export {
  EtlPipelineError,
  DataDiscoveryCatalog,
  InMemoryCheckpointStore,
  runFaultTolerantEtlPipeline,
} from './etl-lineage-engine';
export type {
  StoreKind,
  EtlErrorCode,
  CatalogDataset,
  DiscoveryQuery,
  LineageImpactReport,
  DeadLetterEntry,
  EtlStage,
  CheckpointState,
  CheckpointStore,
  FaultTolerantEtlOptions,
  EtlExecutionReport,
} from './etl-lineage-engine';
export {
  RegionalCategoryRouter,
  dispatchRegionalCategoryBatch,
} from './regional-category-router';
export type {
  RegionCode,
  MeasurementUnit,
  RegionalCategoryEvent,
  SubscriberHandler,
  TopicSubscription,
  RegionalRouterConfig,
  DispatchOptions,
  DeadLetterRecord,
  DeliveryFailureRecord,
  RegionalDispatchReport,
} from './regional-category-router';
export {
  CohortExperimentError,
  segmentCustomerCohorts,
  scoreCustomerPropensity,
  evaluateCohortExperiment,
  runCohortExperimentPipeline,
} from './customer-cohort-experiment';
export type {
  CohortSegment,
  ExperimentVariant,
  CustomerActivityEvent,
  CohortProfile,
  ExperimentEvaluation,
  CohortExperimentReport,
} from './customer-cohort-experiment';
export {
  ControlPlaneBridgeError,
  triageDeviceReadings,
  buildLlmAuditEnvelope,
  runControlPlanePythonCli,
  verifyEnvelopeWithControlPlane,
} from '../integrations/llm-control-plane/adapter';
export type {
  ControlPlaneErrorCode,
  TelemetryReading,
  TelemetryWindowConfig,
  QuarantineAlert,
  TriageReport,
  LlmGatewayEnvelope,
  ControlPlaneCliExecOutput,
  ControlPlaneCliRunner,
  ControlPlaneVerdict,
} from '../integrations/llm-control-plane/adapter';
