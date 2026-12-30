import { trimTrailing } from "./core/trim.js";
import { createServicePrincipals, ServicePrincipalError, type ServicePrincipals } from "./platform/service-principals.js";
import { createServiceSecrets } from "./platform/service-secrets.js";
export { createServiceSecrets, type ZelavisServiceSecrets } from "./platform/service-secrets.js";
import { neededHostPackages, provisionableRequirements } from "./project-host-packages.js";
import { keepIdentityDatabase } from "./platform/identity-database.js";
import { integrationValue, unwrapIntegrationResult, presentProtocol } from "./core/runtime/effect-boundary.js";
import { createProjectStandbyStore, deleteProjectStandby } from "./platform/project-standby.js";
import { deleteProjectWriterLease, systemStoreLeaseAudit, systemStoreLeaseStore } from "./platform/writer-lease-store.js";
import { createSystemStoreWorkloadsStore } from "./app/workloads/system-store.js";
import { createRuntimeApiUsage } from "./core/runtime/api-usage.js";
import { createPlatformLog, platformLogPlugin, readPlatformLogQuery, type PlatformLog } from "./core/runtime/platform-log.js";
import { setUnexpectedErrorSink } from "./core/runtime/error-policy.js";
import { createZelavisPlainHandler } from "./core/runtime/request-dispatcher.js";
import { describeFailure, evaluate, integration, present, unwrapFailure, IntegrationFailure } from "./core/runtime/effect-boundary.js";
import { provisionProjectHostPackages, ZelavisHostPackageProvisioningError } from "./platform/host-package-provisioning.js";
import { publicInstallChoices, publicProjectRecipe, publicServiceRegistryIdentity, type ServiceExtensionEntry, type ServiceExtensionPoint } from "./platform/service-registry-view.js";
import { createEmailSubsystem, type EmailOutbox, type EmailSend } from "./app/email/index.js";
import { createAuthSubsystem, platformReleaseCommitted, projectAuthSealingSecret, type AuthServiceApi, type AuthSubsystem, type ZelavisAuthOptions } from "./auth/subsystem.js";
import { collectOAuthProviders } from "./auth/oauth/plugins.js";
import { projectDatabaseIdentitySource, systemStoreIdentitySource } from "./auth/import/sources.js";
import {
  defineDatabaseEndpointGroups,
  defineDatabaseService,
  type DatabaseRuntimeApi,
  type JsonObject,
  CollectionExists,
} from "./db/index.js";
import { DocumentConflict } from "./db/errors.js";
import { type DatabaseApi, makeDatabase } from "./db/database.js";
import { memoryKvEngine } from "./db/engines/memory-kv.js";
import { AUTH_TENANT_ID } from "./db/naming.js";
import { partitionMapFor } from "./db/topology.js";
import { openShardOverKv } from "./db/kv-store.js";
import { effectDatabaseOf } from "./db/runtime-api.js";
import type { OpenNodeDatabaseOptions } from "./db/node-host.js";
import {
  createFabricEndpointGroup,
  createJsonErrorResponse,
  createServiceRuntime as mountZelavisServer,
  createZelavisMcpHttpHandler,
  deriveMcpToolsFromRoutes,
  endpointGroupFromService,
  generateOpenApiSpec,
  resolveMountedEndpoints,
  type ZelavisMcpHttpHandler,
  type FabricApi,
  type FabricPlacementState,
  type FabricProjectPlacement,
  type FabricServiceOptions,
  type ZelavisServerDispatchHandler,
  type ZelavisServerErrorHandler,
  type ZelavisServerExecutionContext,
  type ZelavisServerFetchHandler,
  serviceCapabilityFor,
  misscopedExtensionOwners,
  serviceExtensionOwners,
  serviceExtensionPoints,
  type ZelavisResolvedRoute,
  type ZelavisServerPlainHandler,
  type ZelavisServerRoute,
  type ZelavisServerRuntime,
  type ZelavisEndpointGroup,
  type ZelavisPrincipalResolver,
  type ZelavisRuntimeService,
} from "./core/index.js";
import {
  createMissingPlatformFrontendService,
  ZELAVIS_BASELINE_SERVICE_PAGE_STYLESHEET,
  type ZelavisPlatformFrontend,
  type ZelavisPlatformFrontendFactory,
} from "./platform/frontend-host.js";
import { Cause, Effect, Semaphore } from "effect";
import type { FirecrackerMigrationHost, FirecrackerMigrationPolicy } from "./isolation/firecracker/migration-policy.js";
import { Scope } from "effect";
import {
  AcquisitionFailed,
  ActivationFailed,
  MaterializationFailed,
  RegistryContended,
  RegistryUnavailable,
  SourceRefused,
  UnusablePackage,
} from "./platform/service-lifecycle-errors.js";
import { ZELAVIS_BASELINE_SERVICE_ELEMENTS } from "./platform/service-elements.js";
import { injectServiceUi, serviceUiRevision } from "./platform/service-page-ui.js";
import { readServicePageFile } from "./adapters/services/_service-page-file.js";
import { PAGE_CAPABILITY_LIFETIME_MS, applyExtensionPageIsolationHeaders, mintPageCapability, projectPageRequest, verifyPageCapability } from "./platform/page-capability.js";
import type { WorkloadsStore } from "./app/workloads/workloads-service.js";
import { createSystemStoreInspectionRoutes } from "./platform/system-store-inspection.js";
import {
  buildRuntimeMenu,
  type ZelavisRuntimeMenuItem,
  type ZelavisRuntimeMenuResponse,
  type ZelavisRuntimeMenuServiceRef,
  type ZelavisRuntimeMenuTarget,
} from "./platform/runtime-menu.js";
export {
  buildRuntimeMenu,
  type ZelavisRuntimeMenuItem,
  type ZelavisRuntimeMenuResponse,
  type ZelavisRuntimeMenuServiceRef,
  type ZelavisRuntimeMenuTarget,
};
import { platformBackupRoutes } from "./platform/platform-backups.js";
import type { DatabaseBackupsHost } from "./db/node-backups.js";
import {
  createNodeRoutes,
  DEFAULT_WORKER_UPDATE_POLICY,
  WORKER_UPDATE_POLICY_NAMESPACE,
  type ZelavisWorkerUpdateChannel,
  type ZelavisWorkerUpdatePolicy,
  type ZelavisWorkerUpdatePolicyInput,
  type ZelavisWorkerUpdatePolicyMode,
  type ZelavisWorkerUpdateWindow,
} from "./platform/node-routes.js";
export {
  DEFAULT_WORKER_UPDATE_POLICY,
  WORKER_UPDATE_POLICY_NAMESPACE,
  type ZelavisWorkerUpdateChannel,
  type ZelavisWorkerUpdatePolicy,
  type ZelavisWorkerUpdatePolicyInput,
  type ZelavisWorkerUpdatePolicyMode,
  type ZelavisWorkerUpdateWindow,
};
import { createLeaseCapabilityAuthenticator, createWriterLeaseRoutes } from "./platform/writer-lease-routes.js";
import { ZELAVIS_VERSION as PLATFORM_VERSION } from "./version.js";
import { createCloudRoutes } from "./platform/cloud-routes.js";
import type { CloudCapacityController } from "./platform/cloud-capacity.js";
import { createPlatformEndpointGroup } from "./platform/endpoints.js";
import {
  createProjectForwarder,
  createProjectGatewayRoutes,
  type ProjectForwardOptions,
} from "./platform/project-gateway.js";
import { createAssistantProjectReader } from "./platform/assistant-project-reader.js";
import type { ZelavisEdgePreviews } from "./edge/previews.js";
import { forwardProjectSiteRequest } from "./platform/public-domain-forwarder.js";
import { toResponse } from "./core/runtime/request-dispatcher.js";
import {
  createAppShardPlacementAuthority,
  deleteAppShardPlacementLedger,
  type AppShardPlacementAuthority,
  type AppShardPlacementNode,
} from "./platform/app-data-placement.js";
import {
  createAppShardAllocationStore,
  deleteAppShardAllocation,
  type AppShardAllocationStore,
} from "./platform/app-shard-allocation.js";
import { createAppShardOperatorRoutes, createAppShardProjectRoutes } from "./platform/app-shard-routes.js";
import { createAppShardActivation, type AppShardActivation } from "./platform/app-shard-activation.js";
import {
  createProjectPlacementAuthority,
  deleteProjectPlacementAuthority,
  type ProjectPlacementAuthority,
  type ProjectPlacementRecord,
} from "./platform/project-placement-authority.js";
import { createProjectFrontendPlaceholderService } from "./platform/project-frontend.js";
import {
  AssistantModelError,
  createModelAssistantResponder,
  isAssistantModelOption,
  type AssistantModelOption,
} from "./assistant-model.js";
import {
  createAssistantToolAudit,
  createAssistantToolbox,
  createPlatformStatusTool,
  createProjectDatabaseTools,
  createProjectLifecycleTools,
  createProjectReadTools,
  createServerReadTools,
} from "./assistant-tools.js";
import { createAssistantApprovalStore } from "./assistant-approvals.js";
import {
  ASSISTANT_SPEND_POLICY_NAMESPACE,
  ASSISTANT_SPEND_USAGE_NAMESPACE,
  DEFAULT_ASSISTANT_SPEND_LIMITS,
  createAssistantSpendController,
  createAssistantTurnLimiter,
  type ZelavisAssistantBudgetDecision,
  type ZelavisAssistantSpendController,
  type ZelavisAssistantSpendLimits,
  type ZelavisAssistantSpendLimitsInput,
  type ZelavisAssistantSpendUsageSummary,
} from "./assistant-limits.js";
export {
  ASSISTANT_SPEND_POLICY_NAMESPACE,
  ASSISTANT_SPEND_USAGE_NAMESPACE,
  DEFAULT_ASSISTANT_SPEND_LIMITS,
  createAssistantSpendController,
  type ZelavisAssistantBudgetDecision,
  type ZelavisAssistantSpendController,
  type ZelavisAssistantSpendLimits,
  type ZelavisAssistantSpendLimitsInput,
  type ZelavisAssistantSpendUsageSummary,
};
import { readSetupReveals, recordSetupReveal } from "./platform/project-setup-audit.js";
import { AssistantAuditQueryError, createAssistantAuditReader } from "./assistant-audit.js";
import {
  AssistantProviderConfigError,
  createAssistantProviderConfig,
  createConfiguredAssistantResponder,
  removeProjectAssistantProvider,
} from "./assistant-provider.js";
import { loadPlatformMasterSecret } from "./platform/master-secret.js";
import { applyRenewedEdgeCertificates } from "./edge/production.js";
import { createProjectDomainController, type ProjectDomainIngress, type ProjectDomainController } from "./edge/project-domains.js";
import { createProjectDnsController, type ProjectDnsController } from "./edge/project-dns-connections.js";
import { collectDnsProviders, type DnsAuthoritativeTxt, type DnsProviderDefinition } from "./edge/dns-provider.js";
import { createEdgeDnsController, type EdgeDnsController } from "./edge/dns-connections.js";
import { registrarRoutes } from "./platform/registrar-routes.js";
import { createRegistrarController, type RegistrarController } from "./edge/registrar.js";
import { collectRegistrars, type RegistrarDefinition } from "./edge/registrar-provider.js";
import { edgeDnsRoutes } from "./platform/edge-dns-routes.js";
import { projectDomainRoutes } from "./platform/project-domain-routes.js";
import { guardControlPlaneHost, guardProjectDomainHost, serveAcmeChallenge } from "./platform/public-domain-forwarder.js";
import { hasCanonicalSitePath } from "./platform/project-public-auth.js";
import { principalHasPermission } from "./core/runtime/request-dispatcher.js";
import { compareVersions, isExactVersion, ZelavisUpdateRefusal, type ZelavisUpdateControl } from "./updates.js";
import { DIAGNOSTICS_PLATFORM_LOG_ENTRIES, DIAGNOSTICS_PROJECT_LOG_LINES, type ZelavisDiagnosticsControl, type ZelavisProjectDiagnostics } from "./diagnostics.js";
import {
  createOperationalTelemetryStore,
  TELEMETRY_MAX_QUERY_LIMIT,
  type ZelavisTelemetryControl,
  type ZelavisTelemetryQuery,
} from "./platform/telemetry.js";
export {
  createOperationalTelemetryStore,
  DEFAULT_HOST_ALERT_RULES,
  DEFAULT_PROJECT_ALERT_RULES,
  evaluateAlertRules,
  formatOtlpTelemetryJson,
  formatPrometheusTelemetry,
  type CreateTelemetryStoreOptions,
  type MetricValue,
  type ZelavisAlertMetricKey,
  type ZelavisAlertStatus,
  type ZelavisHostMetricsSample,
  type ZelavisHostProbeSample,
  type ZelavisHostTelemetrySnapshot,
  type ZelavisMetricAlertEvaluation,
  type ZelavisMetricAlertRule,
  type ZelavisProjectMetricsSample,
  type ZelavisProjectProbeSample,
  type ZelavisProjectTelemetrySnapshot,
  type ZelavisRequestMetricInput,
  type ZelavisRequestWindowMetrics,
  type ZelavisTelemetryCollector,
  type ZelavisTelemetryControl,
  type ZelavisTelemetryQuery,
} from "./platform/telemetry.js";
import { isTerminalSessionId, ZelavisTerminalRefusal, type ZelavisTerminalControl } from "./terminal.js";
import type { ZelavisPrincipal, ZelavisRouteResponse } from "./core/runtime/contracts.js";
export {
  assertListableFrontend,
  readFrontendManifest,
  ZELAVIS_FRONTEND_MARKETPLACE_CATEGORY,
  ZelavisFrontendListingError,
  toServiceAppDefinition,
  ZelavisFrontendManifestError,
  type ZelavisFrontendManifest,
  type ZelavisFrontendRuntime,
  type ZelavisServerFrontendManifest,
  type ZelavisStaticFrontendManifest,
} from "./core/service/frontend.js";
import { resolveStorageEndpointGroup } from "./platform/storage.js";
export type {
  ZelavisKeyValueStore,
  ZelavisRuntimeEngine,
} from "./platform/shared.js";
import type {
  ZelavisKeyValueStore,
  ZelavisRuntimeEngine,
} from "./platform/shared.js";

export type {
  ZelavisDashboardThemeMode,
  ZelavisDashboardContentPreferences,
  ZelavisDashboardMediaPreferences,
  ZelavisDashboardPreferences,
  ZelavisDashboardSettings,
  ZelavisDashboardSettingsUpdate,
  ZelavisDashboardSettingsStore,
} from "./platform/settings.js";
export {
  createKeyValueDashboardSettingsStore,
  createSystemStoreDashboardSettingsStore,
  createKeyValueServiceRegistryStore,
  createSystemStoreServiceRegistryStore,
  createFileStorageServiceRegistryStore,
} from "./platform/settings.js";
import type {
  ZelavisDashboardSettings,
  ZelavisDashboardSettingsStore,
} from "./platform/settings.js";
import {
  createFileStorageServiceRegistryStore,
  createKeyValueDashboardSettingsStore,
  createKeyValueServiceRegistryStore,
  createMemoryDashboardSettingsStore,
  createMemoryServiceRegistryStore,
  createSystemStoreDashboardSettingsStore,
  createSystemStoreServiceRegistryStore,
  isDashboardThemeMode,
  parseStoredDashboardSettingsUpdate,
  parseStoredServiceRegistryStateEntry,
  readDashboardSettingsUpdate,
  readInitialServiceRegistryState,
  mutateServiceRegistryEffect,
  resolveRuntimeSettingsStore,
  resolveServiceRegistryStore,
} from "./platform/settings.js";
export { createFileReference } from "./platform/storage.js";
export {
  createServiceStore,
  serviceStoreNamespace,
  type ZelavisServiceStore,
} from "./platform/service-store.js";
import {
  encodeStoragePath,
  isBoolean,
  isRuntimeEngine,
  joinPathParts,
  normalizeEditableRootPath,
  normalizePath,
  normalizePathPart,
  readBodyObject,
  zelavisErrorResponse,
  ZelavisValidationError,
  ZelavisConflictError,
} from "./platform/shared.js";
import {
  workloadsEndpointGroup,
  type WorkloadsServiceOptions,
} from "./app/workloads/index.js";
import { serveDurableWorkloads } from "./app/workloads/durable.js";
export { ZELAVIS_VERSION } from "./version.js";
import {
  activateServiceRegistry,
  applyServiceRegistryState,
  createServiceRegistry,
  loadService,
  loadServiceRegistry,
  serializeServiceRegistryState,
  type ZelavisServiceLoadOptions,
  type ZelavisServiceMenuDefinition,
  type ZelavisServiceRegistryEntry,
  type ZelavisServiceRegistryModuleEntry,
  type ZelavisServiceRegistryStateEntry,
  type ZelavisServiceRegistryStore,
  type ZelavisServiceSetupPlatformContext,
  type ZelavisServiceSetupContext,
  type ZelavisServiceKind,
} from "./service.js";
import { scopeHostOperations } from "./platform/service-host-operations.js";
export * from "./service.js";
export * from "./system-store.js";
export * from "./project.js";
export * from "./platform/host-operations.js";
export * from "./assistant.js";
export * from "./assistant-model.js";
export * from "./assistant-tools.js";
export * from "./assistant-provider.js";
export * from "./assistant-approvals.js";
export * from "./assistant-limits.js";
export * from "./assistant-audit.js";
export * from "./bundle-store.js";
export * from "./tls.js";
export * from "./domain-binding.js";
export * from "./domain-verifier.js";
export * from "./edge/index.js";
import { buildBundleStorageKey, createSharedBundleStore, type BundleStore } from "./bundle-store.js";
import type { TlsProvider } from "./tls.js";
import {
  deleteProjectDomainBindings,
  type DomainBindingStore,
} from "./domain-binding.js";
import {
  createProjectManager,
  DEFAULT_PROJECT_UPDATE_POLICY,
  isAutoUpdateEligible,
  isCanonicalProjectId,
  normalizeProjectUpdatePolicy,
  ZelavisProjectConflictError,
  ZelavisProjectIsolationError,
  ZelavisProjectNotFoundError,
  ZelavisProjectRuntimeError,
  ZelavisProjectValidationError,
  type ZelavisProjectDispatcher,
  type ZelavisProjectInstallHost,
  type ZelavisProjectRuntimeDriver,
  type ZelavisProjectManager,
  type ZelavisProjectRecord,
  type ZelavisProjectUpdateChannel,
  type ZelavisProjectUpdateMode,
  type ZelavisProjectUpdatePolicy,
  type ZelavisProjectUpdateWindow,
} from "./project.js";
export {
  DEFAULT_PROJECT_UPDATE_POLICY,
  isAutoUpdateEligible,
  normalizeProjectUpdatePolicy,
  type ZelavisProjectUpdateChannel,
  type ZelavisProjectUpdateMode,
  type ZelavisProjectUpdatePolicy,
  type ZelavisProjectUpdateWindow,
};
import {
  ZelavisHostOperationForbiddenError,
  ZelavisHostOperationNotFoundError,
  ZelavisHostOperationRateLimitedError,
  type ZelavisHostOperationBroker,
} from "./platform/host-operations.js";
import { ZelavisHostOperationValidationError } from "./core/deployment/index.js";
import type { ZelavisPrincipal as HostOperationPrincipal } from "./core/runtime/contracts.js";
import {
  createAssistantManager,
  ZelavisAssistantNotFoundError,
  ZelavisAssistantValidationError,
  type ZelavisAssistantResponder,
} from "./assistant.js";
import {
  createIsolationManager,
  createIsolationRuntime,
  ZelavisIsolationConflictError,
  ZelavisIsolationValidationError,
  type ZelavisIsolationHost,
  type ZelavisIsolationManager,
} from "./isolation/registry.js";
// Only the runtime-neutral isolation contracts are re-exported from the root
// entrypoint. The concrete Native and Docker adapters import `node:` built-ins
// and stay behind the `zelavis/isolation` subpath, which Node hosts import
// directly — otherwise a fetch-native host cannot even typecheck `zelavis`.
export * from "./isolation/registry.js";
export * from "./agent/index.js";
import type { ZelavisAgentOperationReader } from "./core/agent/index.js";
import type {
  ZelavisEnvironmentEventReadOptions,
  ZelavisRemoteEnvironment,
  ZelavisEnvironmentOperationInput,
  ZelavisEnvironmentProcess,
  ZelavisEnvironmentProcessInput,
  ZelavisEnvironmentSession,
  ZelavisEnvironmentUsageRecord,
} from "./platform/remote-environment.js";
export * from "./platform/remote-environment.js";
import {
  createMemorySystemStore,
  type ZelavisSystemStore,
} from "./system-store.js";
import {
  createZelavisEdgeRouteStore,
  createTraefikEdgeAdapter,
  createTraefikCertificateDistributor,
  performEdgeOnboarding,
  rollbackEdgeOnboarding,
  preflightHostname,
  ZelavisEdgeConflictError,
  ZelavisEdgeSwitchError,
  ZelavisEdgeValidationError,
  createZelavisCertificateController,
  createAcmeChallengeService,
  createAcmeClient,
  AcmeError,
  type ZelavisCertificateController,
  type ZelavisEdgeCertificateRecord,
  type ZelavisEdgeCertificateSummary,
  type ZelavisEdgeResolvedCertificate,
  type AcmeChallengeStore,
  type OrderCertificateOptions,
  type CheckRenewalsOptions,
  type RenewalsResult,
  type ZelavisEdgeHostname,
  type ZelavisEdgeManager,
  type ZelavisEdgeOnboardingRequest,
  type ZelavisEdgePublication,
  type ZelavisEdgeRoute,
  type ZelavisEdgeRouteStore,
} from "./edge/index.js";
export {
  createTraefikEdgeAdapter,
  createTraefikCertificateDistributor,
  createZelavisCertificateController,
  createAcmeChallengeService,
  createAcmeClient,
  AcmeError,
  performEdgeOnboarding,
  rollbackEdgeOnboarding,
  preflightHostname,
  type ZelavisCertificateController,
  type ZelavisEdgeCertificateRecord,
  type ZelavisEdgeCertificateSummary,
  type ZelavisEdgeResolvedCertificate,
  type AcmeChallengeStore,
  type OrderCertificateOptions,
  type CheckRenewalsOptions,
  type RenewalsResult,
};
import { createDomainChallengeService } from "./domain-verifier.js";
import { synthesizeServiceAppService } from "./service-app.js";
import { createServiceStore } from "./platform/service-store.js";
export * from "./storage/s3.js";
export * from "./storage/conditions.js";
export * from "./platform/media-processing.js";
export * from "./platform/usage-metering.js";
export * from "./platform/planning.js";
export * from "./platform/collaboration.js";
import { createProductPillarRoutes } from "./platform/product-pillars-routes.js";
import { createPlanningController } from "./platform/planning.js";
import { createCollaborationController } from "./platform/collaboration.js";
export * from "./core/mcp/index.js";
export * from "./core/capabilities/index.js";
export * from "./app/app-capabilities-service.js";
import {
  createAppCapabilitiesEndpointGroup,
  type AppCapabilitiesServiceOptions,
} from "./app/app-capabilities-service.js";

export type {
  DatabaseRuntimeApi,
  JsonObject as DatabaseJsonObject,
} from "./db/index.js";
export {
  type ZelavisAnyRuntimeServiceInput,
  type ZelavisServerErrorHandler,
  type ZelavisServerRoute,
  type ZelavisServerRuntime,
  type ZelavisRuntimeService,
} from "./core/index.js";

export type {
  ZelavisFileReference,
  ZelavisFileStorage,
  ZelavisFileStorageCondition,
  ZelavisFileStorageScope,
  ZelavisFileStorageCapabilities,
  ZelavisFileStorageEntry,
  ZelavisFileStorageObject,
  ZelavisFileStoragePutInput,
  ZelavisStorageOptions,
  ZelavisStorageSubsystemOptions,
} from "./platform/storage-types.js";
import type {
  ZelavisFileStorage,
  ZelavisStorageOptions,
} from "./platform/storage-types.js";


export type { AuthServiceApi, ZelavisAuthOptions } from "./auth/subsystem.js";

/**
 * The face of an installation: the title and subtitle go straight into the
 * frontend factory, and `clientRoutes` falls back to the routes the frontend
 * declares for itself.
 *
 * There is no way to switch the frontend off. Having no frontend is expressed
 * by installing none, and the root path then says so — a state the API is
 * unaffected by. A second, code-level off switch meant the same thing twice
 * and let the two disagree: a factory could be supplied and then ignored.
 */
export type ZelavisFrontendInput =
  | ZelavisPlatformFrontendFactory
  | ZelavisFrontendOptions;

export interface ZelavisFrontendOptions {
  /** Supplies the frontend. Omit for an installation that ships none. */
  factory?: ZelavisPlatformFrontendFactory;
  title?: string;
  subtitle?: string;
  devServerUrl?: string;
  /** Overrides the client-side routes the frontend declares for itself. */
  clientRoutes?: readonly string[];
}

export type {
  ZelavisPlatformFrontend,
  ZelavisPlatformFrontendContext,
  ZelavisPlatformFrontendFactory,
} from "./platform/frontend-host.js";





export type ZelavisWorkloadsOptions =
  | boolean
  | WorkloadsServiceOptions;








/**
 * How the Platform gets its database.
 *
 * `zelavis/db` has no in-memory store, so there is no longer a database a runtime
 * can conjure without being told where to put it. Either the host names a
 * directory, or it hands over an already-open instance whose lifetime it owns;
 * anything else means this runtime has no database.
 */
export type ZelavisDatabaseOptions =
  | false
  | ZelavisDatabaseStorageOptions
  | DatabaseRuntimeApi
  | Promise<DatabaseRuntimeApi>;

export type ZelavisDatabaseStorageOptions = OpenNodeDatabaseOptions;

export type ZelavisFabricOptions = boolean | FabricServiceOptions;

export type ZelavisEmailOptions = false | { readonly send?: EmailSend; readonly now?: () => Date };

/**
 * Platform subsystems, composed by the host rather than installed.
 *
 * These are the Platform's own subsystems, not a second, privileged way to
 * install services: each is either infrastructure (a database, object storage)
 * or a policy switch. Services come from the services folder and the registry,
 * and only from there.
 *
 * They stay internal to `zelavis(...)`; the public constructor refuses them.
 */
export interface ZelavisSubsystemOptions {
  auth?: ZelavisAuthOptions;
  database?: ZelavisDatabaseOptions;
  /**
   * The Platform's own identity database (Platform users' Auth data). Never mounted as routes, never `core.database`,
   * never reported by `runtime/config`; kept on the runtime for Zelavis Auth (`platform/identity-database.ts`).
   */
  identityDatabase?: ZelavisDatabaseOptions;
  /** Host-owned private database handed only to services as `core.database`, never to runtime subsystems or routes. */
  servicesDatabase?: DatabaseRuntimeApi;
  /**
   * The runtime's email delivery: settings, outbox and worker in its own System
   * Store. On by default; `send` is the transport (the Node adapter supplies
   * SMTP), and without one settings can be kept but nothing is sent.
   */
  email?: ZelavisEmailOptions;
  fabric?: ZelavisFabricOptions;
  storage?: ZelavisStorageOptions;
  workloads?: ZelavisWorkloadsOptions;
  /**
   * App-plane Capability & Interface Lens surface (`/app/*`, `/app/mcp`, `/app/openapi.json`, `/app/types.d.ts`).
   * Enabled automatically when `role === "project"`, or explicitly on embedded App runtimes via `true` or options.
   */
  appCapabilities?:
    | boolean
    | Omit<AppCapabilitiesServiceOptions, "database" | "workloadsStore" | "getRuntimeDispatch">;
  edgeCertificates?: ZelavisCertificateController;
  /**
   * Whether this installation serves the public root.
   *
   * With it on, Zelavis mounts at `/` and a Project or bound domain can be
   * served from the root path; with it off the installation lives entirely
   * under its root path. Not a service — the placeholder it mounts is the
   * frontend one.
   */
  site?: boolean;
}

export interface ZelavisApiOptions {
  prefix?: string;
  version?: string;
}


export interface ZelavisServiceRegistryOptions {
  catalog?: readonly ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>[];
  /**
   * Services found in a folder on this server rather than composed in code.
   *
   * Kept separate from `catalog` because their trust story differs: a catalog
   * entry was written by whoever composed the runtime, while these arrived as
   * files an operator dropped in. They are loaded through the same importer
   * and validated the same way, and a discovered service never displaces one
   * the installation composed itself.
   */
  discovered?: readonly ZelavisServiceRegistryModuleEntry[];
  store?: ZelavisServiceRegistryStore;
  importer?: ZelavisServiceLoadOptions["importer"];
  /**
   * Resolves a `package.json` manifest for a service specifier.
   *
   * Supplied per runtime by the host adapter rather than installed process
   * globally, so two embedded runtimes in one process cannot affect each
   * other's service loading.
   */
  manifestResolver?: ZelavisServiceLoadOptions["manifestResolver"];
}

export interface ZelavisServiceContextOptions {
  platform?: ZelavisServiceSetupPlatformContext;
}

export interface ZelavisServerOptions {
  rootPath?: string;
  /**
   * How this host runs a Project the Fabric placed on another node.
   *
   * Without one, the local node id still comes from the Fabric options and a
   * Project placed elsewhere is left stopped rather than started here — which
   * is what makes placement authoritative rather than advisory. Supplying a
   * dispatcher is the Agent execution path.
   */
  projectDispatcher?: ZelavisProjectDispatcher;
  /** Remote App shard placement: the Nodes a Project's shards may be placed on (remote, dispatchable ones). Absent: none are. */
  appShards?: {
    readonly nodes: () => Promise<readonly AppShardPlacementNode[]>;
  };
  /** The App shard channel environment (`ZELAVIS_APP_SHARDS_*`) a Project started on a remote Node is given. Absent: remote shards are off. */
  appShardEnvironment?: (projectId: string, nodeId: string, epoch: number) => Promise<Readonly<Record<string, string>>>;
  /** Lease-guarding of the Projects this host starts: the standby node, and the environment each of a Project's processes gets. */
  projectLeases?: {
    readonly nodeId: string;
    readonly standbyNodeId: string;
    readonly environment: (projectId: string, nodeId: string, role: "writer" | "standby") => Promise<Readonly<Record<string, string>>>;
  };
  api?: ZelavisApiOptions;
  servicePackageInstaller?: ZelavisServicePackageInstaller;
  marketplace?: ZelavisMarketplaceControl;
  updates?: ZelavisUpdateControl;
  terminal?: ZelavisTerminalControl;
  /** The Platform's own scheduled, encrypted, off-site backups of its System Store. */
  platformBackups?: DatabaseBackupsHost;
  diagnostics?: ZelavisDiagnosticsControl;
  telemetry?: ZelavisTelemetryControl;
  serviceActivation?: ZelavisServiceActivationController;
  serviceContext?: ZelavisServiceContextOptions;
  subsystems?: ZelavisSubsystemOptions;
  /**
   * What this runtime is.
   *
   * A Platform is its own product and leads `/` to its root path, whether that
   * shows an installed frontend or the page explaining none is installed. A
   * Project exists to host something not yet chosen, so `/` serves its own
   * "no frontend yet" placeholder — a 503 that is deliberately not indexed —
   * rather than bouncing to a Platform page.
   */
  role?: "platform" | "project";
  /** Where Platform runtime settings persist. Supplied from host resources. */
  runtimeSettingsStore?: ZelavisDashboardSettingsStore;
  servicePrefixes?: Record<string, string>;
  pathOverrides?: Record<string, string>;
  onError?: ZelavisServerErrorHandler;
  /** Internal host authority bridge used by adapters and low-level composition. */
  resolvePrincipal?: ZelavisPrincipalResolver;
  /**
   * Backing store for service `app` bundles. When omitted, the runtime
   * tries to wrap `platform.resources.files` in a default
   * `SharedBundleStore`. Services that declare an `app` field but have no
   * `BundleStore` available will still mount, but their asset routes
   * return 404 until a store is configured.
   */
  bundleStore?: BundleStore;
  /**
   * Frontend serving this installation's root path.
   *
   * The Platform names no frontend of its own. Supply one — `@zelavis/ui` is
   * the default product choice — or leave it out: the API is identical either
   * way, and the root path says no frontend is installed rather than 404ing.
   */
  frontend?: ZelavisFrontendInput;
  /**
   * Domain bindings store. Extension service apps only get host-bound
   * routing for hosts with verified bindings owned by their project or
   * service. Service packages declare `app.domainPolicy`; concrete hostnames
   * live in runtime activation state.
   *
   * When omitted, the runtime falls through to
   * `platform.resources.domainBindings`; if neither is set, extension
   * services get no host-bound routing.
   */
  domainBindings?: DomainBindingStore;
  systemStore?: ZelavisSystemStore;
  projectRuntime?: ZelavisProjectRuntimeDriver;
  /** Host-provided isolation drivers and probes. Platform policy remains in the System Store. */
  isolationHost?: ZelavisIsolationHost;
  firecrackerMigration?: FirecrackerMigrationHost;
  /** Read-only connection to a separately supervised Agent operation journal. */
  agentOperations?: ZelavisAgentOperationReader;
  /** Issues authority for host operations on a supervised Agent. */
  hostOperations?: ZelavisHostOperationBroker;
  /** Cloud capacity: the provider connection and machines requested through it. */
  cloudCapacity?: CloudCapacityController;
  /** What this host can do for a recipe's install methods: its drivers, and the requirements it has or can install. */
  projectInstallHost?: () => Promise<ZelavisProjectInstallHost>;
  /** Provider-neutral remote environment boundary for agent execution. */
  remoteEnvironment?: ZelavisRemoteEnvironment;
  /** Proxy-neutral ingress authority. Concrete proxy execution stays host-provided. */
  edge?: ZelavisEdgeManager;
  /** Canonical route and hostname authority. Defaults to System Store backing. */
  edgeRoutes?: ZelavisEdgeRouteStore;
  /** Host-owned DNS and ingress configuration for Project domain management. */
  projectDomainIngress?: ProjectDomainIngress;
  /** Platform-owned public per-Project preview ingress, supplied by the host. */
  edgePreviews?: ZelavisEdgePreviews;
  publicSiteFetch?: (url: URL, init: RequestInit) => Promise<Response>;
  /** Edge certificate authority and ACME controller. */
  edgeCertificates?: ZelavisCertificateController;
  /** Built-in DNS provider drivers, supplied by the host adapter (Cloudflare under Node). Plugins add more through `zelavis/edge:dns`. */
  edgeDnsProviders?: readonly DnsProviderDefinition[];
  edgeRegistrars?: readonly RegistrarDefinition[];
  /** TXT read at every authoritative server of a zone, for DNS-01 propagation. Supplied by the host adapter. */
  edgeAuthoritativeTxt?: DnsAuthoritativeTxt;
  assistant?: false | ZelavisAssistantResponder | AssistantModelOption;
  mcp?: {
    /** Browser origins permitted to call the Streamable HTTP MCP endpoint alongside same-origin. */
    readonly allowedOrigins?: readonly string[];
  };
  bootstrap?: {
    /** One-time secret required to claim the first Platform owner account. */
    token: string;
  };
}

interface ZelavisRuntimeCompositionOptions extends ZelavisServerOptions {
  serviceRegistry?: ZelavisServiceRegistryOptions;
  [projectAuthSealingSecret]?: string;
  [platformReleaseCommitted]?: () => Promise<boolean>;
}



export interface ZelavisServicePackageInstallInput {
  fileName: string;
  contentType?: string;
  body: Uint8Array;
}

export interface ZelavisServicePackageInstallResult {
  specifier: string;
  message?: string;
}

export interface ZelavisServicePackageAcquireInput {
  /** `npm:<name>@<version>` or an https archive URL. */
  reference: string;
}

export interface ZelavisServicePackageAcquireResult
  extends ZelavisServicePackageInstallResult {
  /** What was installed, with any dist-tag resolved to a version. */
  resolved: string;
  /** The digest that was verified against the bytes received. */
  integrity: string;
}

export interface ZelavisServicePackageScaffoldInput {
  /** The create package: `npm:create-<name>@<version>`. */
  reference: string;
  /**
   * Which of the package's commands to run.
   *
   * Only needed when the package declares more than one. Guessing which
   * command scaffolds a project is how a run silently produces the wrong
   * thing, so an ambiguous package is refused instead.
   */
  command?: string;
  /** Arguments passed through to the create package. */
  args?: readonly string[];
}

/**
 * How a host takes delivery of a service package.
 *
 * Effect-returning, so the ways this fails are part of the type: a source the
 * policy refuses, bytes that did not match their digest, a fetch that failed,
 * an archive that is not a service, and a disk that would not take it. Each is
 * distinct so a caller can tell whether to fix the request or try again.
 *
 * Every method needs a `Scope`: packages are written to a temporary directory
 * and renamed into place, and the scope is what removes that directory however
 * the operation ends.
 */
export interface ZelavisServicePackageInstaller {
  install(
    input: ZelavisServicePackageInstallInput,
  ): Effect.Effect<
    ZelavisServicePackageInstallResult,
    UnusablePackage | MaterializationFailed,
    Scope.Scope
  >;
  /**
   * Acquires a package from a remote source.
   *
   * Optional: a host that only accepts uploads implements `install` alone, and
   * an installation without it refuses source references rather than silently
   * treating them as something else.
   */
  acquire?(
    input: ZelavisServicePackageAcquireInput,
  ): Effect.Effect<
    ZelavisServicePackageAcquireResult,
    SourceRefused | AcquisitionFailed | UnusablePackage | MaterializationFailed,
    Scope.Scope
  >;
  /**
   * Scaffolds a frontend package by running a `create-*` package.
   *
   * Optional, and gated on the same source policy as `acquire`, because it
   * begins with the same verified acquisition: a host that acquires nothing
   * has no create package to run. The result is a specifier the registry
   * installs like any other package.
   */
  scaffold?(
    input: ZelavisServicePackageScaffoldInput,
  ): Effect.Effect<
    ZelavisServicePackageAcquireResult,
    SourceRefused | AcquisitionFailed | UnusablePackage | MaterializationFailed,
    Scope.Scope
  >;
}

/** How an operator sees and refreshes the marketplace allow-list. */
export interface ZelavisMarketplaceControl {
  /** Whether installs are limited to what the allow-list vouches for. */
  readonly gated: boolean;
  /** Number of sources the list is fetched from. */
  readonly sources: number;
  status(): Promise<ZelavisMarketplaceAllowlistStatus>;
  refresh(): Promise<ZelavisMarketplaceRefreshReport>;
}

export { compareVersions, isExactVersion, ZelavisUpdateRefusal } from "./updates.js";
export type {
  ZelavisUpdateControl,
  ZelavisUpdateRun,
  ZelavisUpdateState,
  ZelavisUpdateStatus,
} from "./updates.js";

export interface ZelavisMarketplaceAllowlistStatus {
  /** Absent when no list is held at all. */
  readonly list?: {
    readonly sequence: number;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly origin: "remote" | "cache" | "bundled";
    readonly fetchedAt?: string;
    /** `fresh`, `stale` (installs paused until it refreshes), or `expired`. */
    readonly status: "fresh" | "stale" | "expired";
    readonly services: number;
  };
}

export interface ZelavisMarketplaceRefreshReport extends ZelavisMarketplaceAllowlistStatus {
  readonly updated: boolean;
  readonly attempts: readonly {
    readonly source: string;
    readonly outcome: string;
    readonly detail?: string;
  }[];
}

export interface ZelavisPlatformResources {
  edgePreviews?: ZelavisEdgePreviews;
  publicSiteFetch?: (url: URL, init: RequestInit) => Promise<Response>;
  systemStore?: ZelavisSystemStore;
  projectRuntime?: ZelavisProjectRuntimeDriver;
  isolationHost?: ZelavisIsolationHost;
  firecrackerMigration?: FirecrackerMigrationHost;
  agentOperations?: ZelavisAgentOperationReader;
  /** Issues authority for host operations on a supervised Agent. */
  hostOperations?: ZelavisHostOperationBroker;
  remoteEnvironment?: ZelavisRemoteEnvironment;
  /** Proxy-neutral ingress authority. */
  edge?: ZelavisEdgeManager;
  /** Canonical route and hostname authority. */
  edgeRoutes?: ZelavisEdgeRouteStore;
  /** Host-owned DNS and ingress configuration for Project domain management. */
  projectDomainIngress?: ProjectDomainIngress;
  /** Edge certificate authority and ACME controller. */
  edgeCertificates?: ZelavisCertificateController;
  edgeDnsProviders?: readonly DnsProviderDefinition[];
  edgeRegistrars?: readonly RegistrarDefinition[];
  edgeAuthoritativeTxt?: DnsAuthoritativeTxt;
  kv?: ZelavisKeyValueStore;
  files?: ZelavisFileStorage;
  services?: ZelavisServiceActivationController;
  /**
   * Hands traffic to a fresh engine of the release already serving, under the
   * persistent host's admission: requests wait, none are refused. Present only
   * where such a host serves this engine. It resolves once the reload is
   * scheduled, never waiting for it, because the request asking for it is one
   * the handover drains first.
   */
  engineReload?: () => Promise<void>;
  servicePackages?: ZelavisServicePackageInstaller;
  /** The marketplace allow-list: what may be installed, and how current it is. */
  marketplace?: ZelavisMarketplaceControl;
  /** Looking up and asking for a newer release of this installation. */
  updates?: ZelavisUpdateControl;
  /** A shell on this server for its owner, inside tmux. */
  terminal?: ZelavisTerminalControl;
  /** The Platform's own scheduled, encrypted, off-site backups of its System Store. */
  platformBackups?: DatabaseBackupsHost;
  /** Read-only answers to the questions that otherwise need a shell: which processes run, and which are copies. */
  diagnostics?: ZelavisDiagnosticsControl;
  /** Operational host and per-Project metrics, bounded history, alerts, and Prometheus/OTLP exporters. */
  telemetry?: ZelavisTelemetryControl;
  /** Cloud capacity: the provider connection and machines requested through it. */
  cloudCapacity?: CloudCapacityController;
  projectInstallHost?: () => Promise<ZelavisProjectInstallHost>;
  /**
   * TLS certificate provider. Adapters that terminate TLS in-process
   * (Node/Bun self-host) wire a real provider here; adapters behind a reverse
   * proxy can wire `createExternalTlsProvider()` so downstream code can distinguish
   * "intentionally handled elsewhere" from "not configured".
   */
  tls?: TlsProvider;
  /**
   * Domain-binding store. The synthesizer consults this for
   * extension-scoped service apps — only hosts with verified bindings
   * owned by the service's project or service are allowed through.
   * System-scope services skip this check (operator deployed them,
   * they're trusted).
   *
   * When undefined, extension services get no host-bound routing
   * (their path-based `/apps/<name>` mount still works).
   */
  domainBindings?: DomainBindingStore;
}

export interface ZelavisPlatformContext {
  presets: readonly string[];
  resources: ZelavisPlatformResources;
  metadata: Record<string, unknown>;
}

export interface ZelavisResolvedPlatformOptions
  extends Partial<ZelavisRuntimeCompositionOptions> {
  resources?: ZelavisPlatformResources;
  metadata?: Record<string, unknown>;
}

export interface ZelavisAdapterDefinition {
  name: string;
  /** Release host reservations after all runtime resources have closed. */
  close?(options?: ZelavisOptions): Promise<void>;
  resolve?(
    options: ZelavisOptions,
  ):
    | Promise<ZelavisResolvedPlatformOptions>
    | ZelavisResolvedPlatformOptions;
}

export interface ZelavisAdapter {
  name: string;
  close?(options?: ZelavisOptions): Promise<void>;
  resolve?(
    options: ZelavisOptions,
  ):
    | Promise<ZelavisResolvedPlatformOptions>
    | ZelavisResolvedPlatformOptions;
}

export interface ZelavisServiceActivationRequest {
  serviceName: string;
  /** What the service is, when the registry knows. Absent for a service no longer loadable. */
  kind?: ZelavisServiceKind;
  action: "register" | "install" | "uninstall" | "update";
  specifier?: string;
  registry: readonly ZelavisServiceRegistryStateEntry[];
}

export interface ZelavisServiceActivationResult {
  status: "active" | "pending";
  message?: string;
  /**
   * The change is live, but the Platform still holds the previous code in memory.
   * ES modules cannot be unloaded: an update runs the new version straight away
   * (it is a different folder, so a different module) and an uninstall stops the
   * service, yet the old module stays loaded until the process restarts.
   */
  restartRecommended?: boolean;
}

export interface ZelavisServiceActivationCapabilities {
  strategy: "runtime-graph" | "external";
  supportsRuntimeInstall: boolean;
  supportsUploadedSpecifiers: boolean;
  supportsPackageUploads: boolean;
  /**
   * Whether packages can be acquired from remote sources.
   *
   * False both when the host cannot acquire at all and when it can but has no
   * trusted sources configured — a caller offering an install action needs to
   * know whether it will work, not whether the code exists. Hosts express this
   * by exposing `acquire` only when acquisition is actually available.
   */
  supportsPackageAcquisition: boolean;
  /**
   * Whether a frontend can be scaffolded by running a `create-*` package.
   *
   * Separate from acquisition because it is a stronger claim: the host has to
   * be able to run a child process under the isolation the scaffold requires,
   * not only download and unpack bytes.
   */
  supportsFrontendScaffolding?: boolean;
  supportsIsolatedExecution: boolean;
  description?: string;
}

export interface ZelavisServiceActivationController {
  mode: "runtime" | "host";
  capabilities: ZelavisServiceActivationCapabilities;
  activate(
    request: ZelavisServiceActivationRequest,
  ): Promise<ZelavisServiceActivationResult> | ZelavisServiceActivationResult;
}

export interface ZelavisOptions {
  rootPath?: string;
  api?: ZelavisApiOptions;
  /**
   * Frontend serving this installation's root path.
   *
   * Omit it and the API is unchanged while the root path says no frontend is
   * installed. The Platform names none of its own.
   */
  frontend?: ZelavisFrontendInput;
  assistant?: false | ZelavisAssistantResponder | AssistantModelOption;
  onError?: ZelavisServerErrorHandler;
  adapter?: ZelavisAdapter;
  bootstrap?: {
    /** One-time secret required to claim the first Platform owner account. */
    token: string;
  };
}


export function defineAdapter(
  definition: ZelavisAdapterDefinition,
): ZelavisAdapter {
  return definition;
}

/** Native capability owners and the package identities selected by the host. */
function protectedServiceNames(
  registry: readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[],
  frontendName?: string,
): ReadonlySet<string> {
  return new Set([
    ...NATIVE_CAPABILITY_OWNERS,
    ...registry
      .filter((entry) => entry.source === "official")
      .map((entry) => entry.service.name),
    ...(frontendName ? [frontendName] : []),
  ]);
}

function readOptionalProcessEnv(name: string): string | undefined {
  const runtimeProcess = (
    globalThis as typeof globalThis & {
      process?: {
        env?: Record<string, string | undefined>;
        versions?: {
          node?: string;
        };
      };
    }
  ).process;

  return runtimeProcess?.env?.[name];
}

/** The host's environment, where a Platform's OAuth connections may be configured (`ZELAVIS_AUTH_<PROVIDER>_*`). */
function readProcessEnvironment(): Readonly<Record<string, string | undefined>> {
  return (globalThis as typeof globalThis & { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
}






function normalizeBundleAssetPath(path: string): string {
  const normalized = path.replace(/^\/+/, "").replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    throw new ZelavisValidationError(
      "Service page file must be a bundle-relative path.",
    );
  }

  return segments.join("/");
}

const SERVICE_ASSET_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function guessServiceAssetContentType(path: string): string {
  const dotIndex = path.lastIndexOf(".");
  if (dotIndex < 0) {
    return "application/octet-stream";
  }

  return (
    SERVICE_ASSET_CONTENT_TYPES[path.slice(dotIndex).toLowerCase()] ??
    "application/octet-stream"
  );
}


function normalizeExternalUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  try {
    return trimTrailing(new URL(trimmed).toString(), "/");
  } catch {
    return undefined;
  }
}



function detectCurrentRuntimeEngine(
  metadata?: Record<string, unknown>,
): ZelavisRuntimeEngine {
  const declared = metadata?.runtime;
  if (isRuntimeEngine(declared)) {
    return declared;
  }

  const globals = globalThis as typeof globalThis & {
    Bun?: unknown;
    Deno?: unknown;
  };

  if (globals.Bun) {
    return "bun";
  }

  if (globals.Deno) {
    return "deno";
  }

  return "node";
}





function toBase64(bytes: Uint8Array): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let result = "";

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const value = (first << 16) | (second << 8) | third;

    result += alphabet[(value >> 18) & 63];
    result += alphabet[(value >> 12) & 63];
    result += index + 1 < bytes.length ? alphabet[(value >> 6) & 63] : "=";
    result += index + 2 < bytes.length ? alphabet[value & 63] : "=";
  }

  return result;
}

function isServiceUploadFile(value: unknown): value is Blob & { name?: string } {
  return (
    typeof Blob !== "undefined" &&
    value instanceof Blob &&
    typeof value.arrayBuffer === "function"
  );
}























function readDashboardServiceRegistryUpdate(
  body: unknown,
): Omit<ZelavisServiceRegistryStateEntry, "name"> {
  const input = readBodyObject(body);
  const update: Omit<ZelavisServiceRegistryStateEntry, "name"> = {};

  if ("status" in input) {
    if (input.status !== "installed" && input.status !== "available") {
      throw new ZelavisValidationError(
        'Service status must be "installed" or "available".',
      );
    }

    update.status = input.status;
  }

  if ("source" in input) {
    if (
      input.source !== undefined &&
      input.source !== "official" &&
      input.source !== "community"
    ) {
      throw new ZelavisValidationError(
        'Service source must be "official" or "community" when provided.',
      );
    }

    update.source = input.source;
  }

  if ("order" in input) {
    if (
      input.order !== undefined &&
      (typeof input.order !== "number" ||
        !Number.isInteger(input.order) ||
        input.order < 0)
    ) {
      throw new ZelavisValidationError(
        "Service order must be a non-negative integer when provided.",
      );
    }

    update.order = input.order as number | undefined;
  }

  return update;
}

function readDashboardServiceRegistryCreate(
  body: unknown,
  options: {
    importer?: ZelavisServiceLoadOptions["importer"];
    manifestResolver?: ZelavisServiceLoadOptions["manifestResolver"];
    packageInstaller?: ZelavisServicePackageInstaller;
  } = {},
): Promise<ZelavisServiceRegistryStateEntry> {
  return present(Effect.gen(function* () {
  const input = readBodyObject(body);
  const explicitName = typeof input.name === "string" ? input.name.trim() : "";
  let specifier =
    typeof input.specifier === "string" ? input.specifier.trim() : "";
  const uploadedFile = input.file;
  const sourceReference =
    typeof input.packageSource === "string" ? input.packageSource.trim() : "";

  const scaffoldReference =
    typeof input.scaffoldFrom === "string" ? input.scaffoldFrom.trim() : "";

  if (!specifier && sourceReference) {
    if (!options.packageInstaller?.acquire) {
      return yield* new IntegrationFailure(new ZelavisValidationError(
        "This installation cannot acquire packages from remote sources.",
      ));
    }

    const acquired = yield* Effect.scoped(
      options.packageInstaller.acquire({ reference: sourceReference }),
    );
    specifier = acquired.specifier;
  }

  // Scaffolding produces a package the same way acquiring one does, so it
  // joins the registry through the same path rather than a parallel install
  // flow that would have to repeat the loading and naming below.
  if (!specifier && scaffoldReference) {
    if (!options.packageInstaller?.scaffold) {
      return yield* new IntegrationFailure(new ZelavisValidationError(
        "This installation cannot scaffold a frontend from a create package.",
      ));
    }

    const scaffolded = yield* Effect.scoped(
      options.packageInstaller.scaffold({
      reference: scaffoldReference,
      ...(typeof input.scaffoldCommand === "string" && input.scaffoldCommand.trim()
        ? { command: input.scaffoldCommand.trim() }
        : {}),
      ...(Array.isArray(input.scaffoldArgs)
        ? {
            args: input.scaffoldArgs.filter(
              (value): value is string => typeof value === "string",
            ),
          }
        : {}),
      }),
    );
    specifier = scaffolded.specifier;
  }

  if (!specifier && isServiceUploadFile(uploadedFile)) {
    const bytes = new Uint8Array(yield* integration(() => uploadedFile.arrayBuffer()));

    if (options.packageInstaller) {
      const installed = yield* Effect.scoped(
        options.packageInstaller.install({
        fileName:
          typeof uploadedFile.name === "string" && uploadedFile.name.trim()
            ? uploadedFile.name
            : "service.zip",
        contentType:
          typeof uploadedFile.type === "string" && uploadedFile.type.trim()
            ? uploadedFile.type
            : undefined,
          body: bytes,
        }),
      );
      specifier = installed.specifier;
    } else {
      specifier = `data:text/javascript;base64,${toBase64(bytes)}`;
    }
  }

  if (!specifier) {
    return yield* new IntegrationFailure(new ZelavisValidationError(
      "Service module file or ESM specifier is required.",
    ));
  }

  let serviceName = explicitName;

  if (!serviceName) {
    const loadedSpecifier = specifier;
    serviceName = yield* integration(() => loadService<ZelavisServiceSetupContext>(loadedSpecifier, {
      importer: options.importer,
      manifestResolver: options.manifestResolver,
    })).pipe(
      Effect.map((service) => service.name),
      Effect.mapError((failure) => {
        const error = unwrapFailure(failure);
        return new IntegrationFailure(new ZelavisValidationError(
          `Service module could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
        ));
      }),
    );
  }

  return parseStoredServiceRegistryStateEntry({
    name: serviceName,
    specifier,
    status: input.status ?? "available",
    source: input.source ?? "community",
    ...(input.order !== undefined ? { order: input.order } : {}),
  });
  }));
}

const defaultDashboardServiceRegistry = createServiceRegistry<ZelavisServiceSetupContext>([]);

/** A static frontend that serves a runtime's root. */
function isSiteFrontendService(service: { kind?: string; app?: unknown }): boolean {
  return service.kind === "frontend" && Boolean(service.app);
}

/**
 * A catalogue listing names a package on npm that the marketplace's allow-list
 * offers but nobody installed. It carries what the list says about the package,
 * never the package's own manifest (its install methods above all), and it is
 * never imported: that would run code nobody chose to install.
 */
function isCatalogueListing(
  entry: Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>,
): boolean {
  return entry.status === "available" && entry.specifier?.startsWith("npm:") === true;
}

/**
 * Merges a registry with the packages installed or discovered beside it.
 *
 * A name the registry already holds stays the registry's, so a mutable package
 * cannot replace what the operator composed. A listing is the exception: it only
 * advertised the package, and once that package is loaded the package is the
 * entry. A listing still present afterwards is not loaded code, so stored state
 * cannot mark it installed.
 */
function mergeServiceRegistry(
  registry: readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[],
  loaded: readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[],
  state: readonly ZelavisServiceRegistryStateEntry[] | undefined,
): readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[] {
  const loadedNames = new Set(loaded.map((entry) => entry.service.name));
  const kept = registry.filter(
    (entry) => !(isCatalogueListing(entry) && loadedNames.has(entry.service.name)),
  );
  const knownServiceNames = new Set(kept.map((entry) => entry.service.name));
  const added: Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[] = [];
  for (const entry of loaded) {
    if (knownServiceNames.has(entry.service.name)) continue;
    knownServiceNames.add(entry.service.name);
    added.push(entry);
  }
  const complete = createServiceRegistry([...kept, ...added]);
  const listedNames = new Set(
    complete.filter(isCatalogueListing).map((entry) => entry.service.name),
  );
  return applyServiceRegistryState(
    complete,
    state?.filter((entry) => !listedNames.has(entry.name)),
  );
}

/**
 * Runtime-installed and folder-discovered services are always extension-scoped
 * regardless of what `scope` or `menu.surface` their definition declares. Trust
 * is granted by the registration path (static), not the definition itself.
 */
function asExtensionScoped<T extends { service?: any }>(registryEntry: T): T {
  if (!registryEntry.service) {
    return registryEntry;
  }

  const service = registryEntry.service;
  const needsPatch =
    service.scope !== "extension" ||
    (service.menu && "surface" in service.menu && service.menu.surface !== undefined);

  if (!needsPatch) {
    return registryEntry;
  }

  return Object.freeze({
    ...registryEntry,
    service: Object.freeze({
      ...service,
      scope: "extension" as const,
      menu: service.menu
        ? Object.freeze({ ...service.menu, surface: undefined })
        : service.menu,
    }),
  }) as T;
}

function loadStoredServiceRegistryModules(
  entries: readonly ZelavisServiceRegistryStateEntry[] | undefined,
  importer?: ZelavisServiceLoadOptions["importer"],
  manifestResolver?: ZelavisServiceLoadOptions["manifestResolver"],
): Promise<readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[]> {
  const moduleEntries = (entries ?? [])
    .filter((entry) => entry.specifier && !NATIVE_CAPABILITY_OWNERS.has(entry.name))
    .map((entry) => ({
      specifier: entry.specifier as string,
      status: entry.status ?? "available",
      source: entry.source ?? "community",
      ...(entry.order !== undefined ? { order: entry.order } : {}),
    }));

  if (moduleEntries.length === 0) {
    return Promise.resolve([]);
  }

  return present(Effect.gen(function* () {
    const resolvedEntries: Readonly<
      ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>
    >[] = [];

    for (const entry of moduleEntries) {
      // A stored entry that cannot be loaded is left out and said so; the rest still load.
      const scoped = yield* integration(() => loadServiceRegistry<ZelavisServiceSetupContext>(
        [entry],
        { importer, ...(manifestResolver ? { manifestResolver } : {}) },
      )).pipe(
        Effect.map((loaded) => loaded.map(asExtensionScoped)),
        Effect.catch((failure) => Effect.sync((): Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[] => {
          const error = unwrapFailure(failure);
          console.warn(`Zelavis could not load installed service ${entry.specifier}: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        })),
      );

      resolvedEntries.push(...scoped);
    }

    return resolvedEntries;
  }));
}

/**
 * Resolves configured catalog entries.
 *
 * A specifier is authoritative when it resolves: callers such as the project
 * runner deliberately pass a metadata-only placeholder alongside the specifier
 * and rely on the loaded module for the real menu, setup, and runtime services.
 *
 * When the specifier cannot be resolved from this package the entry's own
 * service instance is used instead. A host application registering a plugin it
 * depends on (`services.catalog`) names that package by specifier for registry
 * identity, but the package is installed for the application, not for
 * `zelavis`, so importing it from here would fail.
 */
function loadConfiguredServiceRegistryModules(
  entries: readonly ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>[],
  importer?: ZelavisServiceLoadOptions["importer"],
  manifestResolver?: ZelavisServiceLoadOptions["manifestResolver"],
): Promise<readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[]> {
  return present(Effect.gen(function* () {
  const resolved: Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[] = [];

  for (const entry of entries) {
    // Official entries are supplied by the host adapter already loaded (bundled
    // packages through the package loader, in-tree recipes as objects);
    // re-importing them by specifier would only repeat that work.
    // A catalogue listing is listed from what the allow-list says, never imported.
    if (!entry.specifier || entry.manifest || entry.source === "official" || isCatalogueListing(entry)) {
      resolved.push(...createServiceRegistry([entry]));
      continue;
    }

    const specifier = entry.specifier;
    const attempt = yield* integration(() => loadServiceRegistry<ZelavisServiceSetupContext>(
      [
        {
          specifier,
          status: entry.status,
          source: entry.source,
          ...(entry.maintainer ? { maintainer: entry.maintainer } : {}),
          ...(entry.order !== undefined ? { order: entry.order } : {}),
        },
      ],
      { importer, ...(manifestResolver ? { manifestResolver } : {}) },
    )).pipe(
      Effect.map(([first]) => ({ loaded: first as Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>> | undefined })),
      Effect.catch((failure) => Effect.succeed({ failure: unwrapFailure(failure) })),
    );
    if ("failure" in attempt) {
      const error = attempt.failure;
      // A caller-supplied live instance stands in when the specifier cannot be
      // loaded as a module. Anything other than "not resolvable" is reported,
      // because a refused or throwing package replaced by its placeholder
      // otherwise looks exactly like one that was never installed.
      const code = (error as { code?: string } | undefined)?.code;
      const unresolvable =
        code === "ERR_MODULE_NOT_FOUND" ||
        code === "MODULE_NOT_FOUND" ||
        /Cannot find (module|package)|Unable to resolve|not installed/i.test(
          error instanceof Error ? error.message : String(error),
        );
      if (!unresolvable) {
        console.warn(
          `Zelavis could not load "${entry.specifier}" by specifier; using the supplied instance: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      resolved.push(...createServiceRegistry([entry]));
      continue;
    }

    const loaded = attempt.loaded as Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>;
    resolved.push(
      entry.service.scope === undefined
        ? loaded
        : Object.freeze({
            ...loaded,
            service: Object.freeze({
              ...loaded.service,
              scope: entry.service.scope,
            }),
          }),
    );
  }

  return createServiceRegistry(resolved);
  }));
}

function createServiceSetupPlatformContext(
  platform?:
    | Partial<ZelavisPlatformContext>
    | ZelavisServiceSetupPlatformContext,
): ZelavisServiceSetupPlatformContext {
  const resources = platform?.resources;
  const keyValueStore =
    resources && "keyValueStore" in resources
      ? resources.keyValueStore
      : resources && "kv" in resources
        ? Boolean(resources.kv)
        : false;
  const fileStorage =
    resources && "fileStorage" in resources
      ? resources.fileStorage
      : resources && "files" in resources
        ? Boolean(resources.files)
        : false;

  return {
    presets: Object.freeze([...(platform?.presets ?? [])]),
    resources: {
      keyValueStore,
      fileStorage,
    },
    metadata: Object.freeze({ ...(platform?.metadata ?? {}) }),
  };
}


function isDatabaseRuntimeApi(value: unknown): value is DatabaseRuntimeApi {
  return Boolean(
    value &&
    typeof value === "object" &&
    "forTenant" in value &&
    "topology" in value,
  );
}

interface ResolvedDatabaseSubsystem {
  readonly api: DatabaseRuntimeApi;
  /** Present only when this runtime opened the shards and therefore owns them. */
  readonly close?: () => Promise<void>;
}

/**
 * Opens the Platform's database, or adopts one it was handed.
 *
 * The opener lives behind a dynamic import because it is the one part of the
 * database that is host-specific — it reaches for `node:sqlite` and the
 * filesystem — and the composition entry point stays runtime-neutral. A host
 * that opens its own instance never loads it.
 */
function resolveDatabaseSubsystem(
  option: ZelavisDatabaseOptions | undefined,
  systemStore?: ZelavisSystemStore,
): Promise<ResolvedDatabaseSubsystem | undefined> {
    return present(Effect.gen(function* (): Effect.fn.Return<ResolvedDatabaseSubsystem | undefined, IntegrationFailure> {
  if (option === undefined || option === false) {
    return undefined;
  }

  const resolved = (yield* integrationValue(option));
  if (isDatabaseRuntimeApi(resolved)) {
    return { api: resolved };
  }

  const { openNodeDatabase } = (yield* integrationValue(import("./db/node-host.js")));
  // Writer leases are kept in this runtime's System Store unless the host brought its own authority.
  const leases = resolved.leases ?? (systemStore === undefined ? undefined : systemStoreLeaseStore(systemStore));
  const opened = (yield* integrationValue(openNodeDatabase({ ...resolved, ...(leases === undefined ? {} : { leases }) })));
  return { api: opened.api, close: opened.close };
}));
  }

/**
 * The in-memory Auth database of a runtime with no database of its own (embedded, tests): development only. Kept per
 * System Store, as Identity's records were, so a runtime composed again over the same store (service activation) keeps
 * its accounts; it lives as long as the store does.
 */
const memoryAuthDatabases = new WeakMap<ZelavisSystemStore, DatabaseApi>();
const memoryAuthDatabase = (store: ZelavisSystemStore) => Effect.suspend((): Effect.Effect<DatabaseApi, IntegrationFailure> => {
  const kept = memoryAuthDatabases.get(store);
  if (kept !== undefined) return Effect.succeed(kept);
  return Effect.gen(function* () {
    const scope = yield* Scope.make();
    const database = yield* makeDatabase({
      partitionMap: partitionMapFor(["auth-0"]),
      crossTenantRefresh: false,
      openShard: (shard) => openShardOverKv(shard, memoryKvEngine()),
    }).pipe(Scope.provide(scope));
    memoryAuthDatabases.set(store, database);
    return database;
  }).pipe(Effect.mapError((cause) => new IntegrationFailure(cause)));
});

/** The capability a plugin declares to supply a bearer authenticator to this runtime's Auth. */
export const ZELAVIS_AUTH_AUTHENTICATOR_CAPABILITY = serviceCapabilityFor(
  "zelavis/auth",
  "authenticator",
);

type DashboardServicePageReference = {
  id: string;
  title?: string;
  file?: string;
  src: string;
};

type DashboardSerializedServiceMenuDefinition = Omit<
  ZelavisServiceMenuDefinition,
  "items" | "page"
> & {
  page?: DashboardServicePageReference;
  items?: readonly DashboardSerializedServiceMenuDefinition[];
};

function createDashboardAccess(principal: NonNullable<ZelavisServerExecutionContext["principal"]>) {
  const mode = principal.roles?.includes("owner")
    ? "owner"
    : principal.roles?.includes("operator")
      ? "operator"
      : principal.roles?.includes("reseller")
        ? "reseller"
        : "customer";
  return {
    mode,
    label: mode[0].toUpperCase() + mode.slice(1),
    principal,
  };
}


/**
 * The owner names extensions use for native Platform subsystems. A subsystem is
 * composed rather than installed, so it never appears in the service registry,
 * yet a provider extending it is only usable while it is present.
 */
const NATIVE_EXTENSION_OWNERS: Readonly<Record<string, string>> = {
  auth: "zelavis/auth",
  fabric: "zelavis/fabric",
  database: "@zelavis/db",
  storage: "@zelavis/storage",
  workloads: "@zelavis/workloads",
};

const NATIVE_CAPABILITY_OWNERS: ReadonlySet<string> = new Set([
  ...Object.values(NATIVE_EXTENSION_OWNERS),
  "zelavis/runtime",
  "zelavis/db",
]);

function presentNativeExtensionOwners(
  capabilities: Readonly<Record<string, { available: boolean }>>,
): string[] {
  return Object.entries(NATIVE_EXTENSION_OWNERS)
    .filter(([capability]) => capabilities[capability]?.available)
    .map(([, owner]) => owner);
}

interface ZelavisRuntimeManagementCore {
  createRuntimeConfig: () => Promise<unknown>;
  routes: readonly ZelavisServerRoute<any>[];
  /** Brings an app recipe to the newest listed version before a Project uses it; whether anything changed. */
  acquireListedRecipe: (serviceName: string) => Promise<boolean>;
  closeMcp: () => Promise<void>;
}

const TERMINAL_STATUS = { unavailable: 503, "not-found": 404, limit: 429, invalid: 400 } as const;

/**
 * The owner's terminal over HTTP. Every route needs `server.terminal.use` in system scope, and a
 * session belongs to the principal that opened it. Opening and closing go to the Platform log with
 * the principal; typed input and printed output are never recorded.
 */
function terminalRoutes(context: {
  apiPrefix: string;
  apiVersion: string;
  terminal?: ZelavisTerminalControl;
  platformLog?: PlatformLog;
}) {
  const access = { permissions: ["server.terminal.use"], scope: { type: "system" as const } };
  const base = joinPathParts(context.apiPrefix, context.apiVersion, "runtime/terminal");
  const none = { status: 404, body: { error: "This runtime has no terminal." } };
  const guarded = <A>(run: (terminal: ZelavisTerminalControl, owner: string) => Effect.Effect<A, any>, principal: { id: string } | undefined) =>
    Effect.gen(function* () {
      const terminal = context.terminal;
      if (!terminal) return none;
      if (!principal) return { status: 401, body: { error: "Authentication is required." } };
      return yield* run(terminal, principal.id);
    }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
      const error = unwrapFailure(Cause.squash(cause));
      if (error instanceof ZelavisTerminalRefusal) return { status: TERMINAL_STATUS[error.code], body: { error: error.message, code: error.code } };
      throw error;
    })));
  const sessionId = (params: Record<string, string>) => (isTerminalSessionId(params.sessionId) ? params.sessionId : undefined);
  const spec = (operationId: string, summary: string) => ({ operationId, summary, tags: ["runtime"], responses: { 200: { description: summary }, 404: { description: "No terminal, or no such session" } } });
  const audit = (message: string, principal: { id: string } | undefined, sessionLabel?: string) =>
    context.platformLog?.record({ level: "info", source: "terminal", message: `${message} (principal ${principal?.id ?? "unknown"}${sessionLabel ? `, session ${sessionLabel}` : ""})` });
  return [
    {
      id: "runtime.terminal.status", method: "GET", path: base, access,
      spec: spec("getTerminal", "Whether a terminal is available here, and the caller's open sessions"),
      handler: ({ principal }: { principal?: { id: string } }) => present(guarded((terminal, owner) => Effect.all([integration(() => terminal.status()), integration(() => terminal.list(owner))]).pipe(
        Effect.map(([status, sessions]) => ({ status: 200, headers: { "cache-control": "no-store" }, body: { ...status, sessions } }))), principal)),
    },
    {
      id: "runtime.terminal.open", method: "POST", path: `${base}/sessions`, access,
      spec: spec("openTerminalSession", "Open a shell session of the given size"),
      handler: ({ body, principal }: { body: unknown; principal?: { id: string } }) => present(guarded((terminal, owner) => Effect.gen(function* () {
        const session = yield* integration(() => terminal.open(owner, readBodyObject(body) as { cols: number; rows: number }));
        audit("Terminal session opened", principal, session.id);
        return { status: 201, headers: { "cache-control": "no-store" }, body: { session } };
      }), principal)),
    },
    {
      id: "runtime.terminal.input", method: "POST", path: `${base}/sessions/:sessionId/input`, access,
      spec: spec("writeTerminalInput", "Type into a session"),
      handler: ({ body, params, principal }: { body: unknown; params: Record<string, string>; principal?: { id: string } }) => present(guarded((terminal, owner) => Effect.gen(function* () {
        const id = sessionId(params);
        if (!id) return { status: 404, body: { error: "No such terminal session.", code: "not-found" } };
        const data = readBodyObject(body).data;
        if (typeof data !== "string") return { status: 400, body: { error: "data must be a string.", code: "invalid" } };
        yield* integration(() => terminal.write(owner, id, data));
        return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true } };
      }), principal)),
    },
    {
      id: "runtime.terminal.output", method: "GET", path: `${base}/sessions/:sessionId/output`, access,
      spec: spec("readTerminalOutput", "Read what a session printed after a cursor"),
      handler: ({ request, params, principal }: { request: Request; params: Record<string, string>; principal?: { id: string } }) => present(guarded((terminal, owner) => Effect.gen(function* () {
        const id = sessionId(params);
        if (!id) return { status: 404, body: { error: "No such terminal session.", code: "not-found" } };
        const after = new URL(request.url).searchParams.get("after") ?? undefined;
        return { status: 200, headers: { "cache-control": "no-store" }, body: yield* integration(() => terminal.read(owner, id, after)) };
      }), principal)),
    },
    {
      id: "runtime.terminal.resize", method: "POST", path: `${base}/sessions/:sessionId/resize`, access,
      spec: spec("resizeTerminalSession", "Resize a session"),
      handler: ({ body, params, principal }: { body: unknown; params: Record<string, string>; principal?: { id: string } }) => present(guarded((terminal, owner) => Effect.gen(function* () {
        const id = sessionId(params);
        if (!id) return { status: 404, body: { error: "No such terminal session.", code: "not-found" } };
        yield* integration(() => terminal.resize(owner, id, readBodyObject(body) as { cols: number; rows: number }));
        return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true } };
      }), principal)),
    },
    {
      id: "runtime.terminal.close", method: "DELETE", path: `${base}/sessions/:sessionId`, access,
      spec: spec("closeTerminalSession", "Close a session"),
      handler: ({ params, principal }: { params: Record<string, string>; principal?: { id: string } }) => present(guarded((terminal, owner) => Effect.gen(function* () {
        const id = sessionId(params);
        if (!id) return { status: 404, body: { error: "No such terminal session.", code: "not-found" } };
        yield* integration(() => terminal.close(owner, id));
        audit("Terminal session closed", principal, id);
        return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true } };
      }), principal)),
    },
  ] as const;
}

/**
 * The service registry as it is now: what was composed, plus what has been
 * installed since, read from the registry store on every call.
 *
 * A running Platform serves the runtime it composed at start, so anything that
 * must see a package installed afterwards (the service list, the recipes a
 * Project is created from) reads through this rather than the composed list.
 */
function resolveLiveServiceRegistry(options: {
  composed: readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[];
  /**
   * Names the composed list holds only because they were installed when it was composed. The store is
   * their authority, so its current entries replace them: a package installed again at another version
   * is that version from then on, without a restart.
   */
  installed?: ReadonlySet<string>;
  store: ZelavisServiceRegistryStore;
  importer?: ZelavisServiceLoadOptions["importer"];
  manifestResolver?: ZelavisServiceLoadOptions["manifestResolver"];
  entries?: readonly ZelavisServiceRegistryStateEntry[];
}): Promise<readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[]> {
  return present(Effect.gen(function* () {
    const storedEntries = options.entries ?? (yield* integrationValue(options.store.read()));
    const storedServiceRegistry = (yield* integrationValue(loadStoredServiceRegistryModules(
      storedEntries,
      options.importer,
      options.manifestResolver,
    )));

    // Static services (passed directly to zelavis()) are system-scoped — they
    // can use any dashboard surface. The composed registry also holds the
    // packages installed or discovered when it was composed, already forced to
    // extension scope; an explicit scope is kept, or the dashboard would run
    // their pages unsandboxed and offer their menus inside every Project.
    const composedServiceRegistry = options.composed.filter((entry) => !options.installed?.has(entry.service.name)).map((entry) =>
      entry.service.scope
        ? entry
        : Object.freeze({
            ...entry,
            service: Object.freeze({ ...entry.service, scope: "system" as const }),
          }),
    );

    return mergeServiceRegistry(composedServiceRegistry, storedServiceRegistry, storedEntries);
  }));
}

function unavailableProjectsResponse() {
  return {
    status: 503,
    body: {
      error:
        "Project management requires a System Store and project runtime driver.",
    },
  };
}

function projectErrorResponse(error: unknown) {
  if (error instanceof ServicePrincipalError) return {
    status: error.status, body: { error: error.code, ...(error.permissions ? { permissions: error.permissions } : {}) },
  };
  if (error instanceof ZelavisProjectIsolationError) {
    // A stable code and the assessment, so SDK and CLI callers can act on
    // the refusal without parsing its message.
    return {
      status: 409,
      body: {
        error: error.message,
        code: "project.isolation.unsatisfied",
        isolation: error.assessment,
      },
    };
  }
  const status =
    error instanceof ZelavisProjectNotFoundError
      ? 404
      : error instanceof ZelavisProjectConflictError
        ? 409
        : error instanceof ZelavisProjectValidationError
          ? 400
          : error instanceof ZelavisProjectRuntimeError
            ? 503
          : 500;
  return createJsonErrorResponse(status, error);
}

function resolveRuntimeManagementCore(
  option: ZelavisFrontendInput | undefined,
  context: {
    apiPrefix: string;
    apiVersion: string;
    serviceRegistry: readonly Readonly<
      ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>
    >[];
    serviceRegistryStore: ZelavisServiceRegistryStore;
    servicePrincipals: ServicePrincipals;
    /** See `resolveLiveServiceRegistry`. */
    installedServiceNames?: ReadonlySet<string>;
    /** The version the marketplace's allow-list lists for each package it offers, by name. */
    listedServiceVersions?: ReadonlyMap<string, string>;
    /** Told after every registry change, so what reads installed recipes does not label Projects from the old set. */
    serviceRegistryChanged?: () => Promise<void>;
    serviceImporter?: ZelavisServiceLoadOptions["importer"];
    serviceManifestResolver?: ZelavisServiceLoadOptions["manifestResolver"];
    servicePackageInstaller?: ZelavisServicePackageInstaller;
    marketplace?: ZelavisMarketplaceControl;
    updates?: ZelavisUpdateControl;
    terminal?: ZelavisTerminalControl;
    platformBackups?: DatabaseBackupsHost;
    diagnostics?: ZelavisDiagnosticsControl;
    telemetry?: ZelavisTelemetryControl;
    /** Read by the Project diagnostic; the Project routes themselves are not part of the runtime management routes. */
    projects?: ZelavisProjectManager;
    /** The Platform's own recent log, read through `runtime/logs`. */
    platformLog?: PlatformLog;
    serviceActivation?: ZelavisServiceActivationController;
    rootPath: string;
    getServices: () => readonly ZelavisRuntimeService<any>[];
    getEndpointGroups?: () => readonly ZelavisEndpointGroup<any>[];
    /** A runtime with one root serves exactly one installed static frontend. */
    exclusiveSiteFrontend?: boolean;
    settingsStore?: ZelavisDashboardSettingsStore;
    siteEnabled: boolean;
    bundleStore?: BundleStore;
    platform?: ZelavisServiceSetupPlatformContext;
    /**
     * The routes this runtime actually mounted.
     *
     * Late-bound, because mounting happens after this core is composed. The
     * spec reads these rather than re-resolving endpoints, so it never publishes
     * a path that is not served (`/api/auth/accounts` for an endpoint at
     * `/zelavis/api/v1/auth/accounts`).
     */
    getMountedRoutes?: () => readonly ZelavisResolvedRoute[];
    dispatchRequest?: ZelavisServerFetchHandler;
    mcpAllowedOrigins?: readonly string[];
    /** Paths the installed frontend resolves client-side, if any. */
    frontendClientRoutes?: readonly string[];
    /** Design tokens the installed frontend supplies for service pages. */
    servicePageStylesheet?: string;
    serviceElementsScript?: string;
    /** Components the installed frontend adds to every HTML service page. */
    serviceUi?: ZelavisPlatformFrontend["serviceUi"];
    /** What lets a sandboxed extension page read its own files without credentials (`platform/page-capability.ts`). */
    pageCapability?: {
      readonly secret: string;
      /** Reads a file from a Project's runtime for a page capability, as the Platform's own service-page principal. */
      readonly forward: (options: ProjectForwardOptions) => Promise<ZelavisRouteResponse>;
    };
    /** Name of the service serving the root path, whichever frontend that is. */
    frontendServiceName?: string;
    role: "platform" | "project";
    systemStore?: ZelavisSystemStore;
    database?: DatabaseRuntimeApi;
    workloadsStore?: WorkloadsStore;
    capabilities: Readonly<Record<string, { available: boolean }>>;
  },
): Promise<ZelavisRuntimeManagementCore> { return presentProtocol(Effect.gen(function* () {
  const options = readFrontendOptions(option);
  const title = options.title ?? "zelavis";
  const rootPath = context.rootPath;
  const currentRuntimeEngine = detectCurrentRuntimeEngine(
    context.platform?.metadata,
  );
  const availableRuntimeEngines: readonly ZelavisRuntimeEngine[] = [
    "node",
    "bun",
    "deno",
  ];
  const settingsStore =
    context.settingsStore ?? createMemoryDashboardSettingsStore();

  const resolveCurrentRoutes = () => {
    const mounted = context.getMountedRoutes?.();
    if (mounted && mounted.length > 0) return mounted;
    return resolveMountedEndpoints(
      context.getServices().map(endpointGroupFromService),
      {
        prefix: joinPathParts(context.rootPath, context.apiPrefix, context.apiVersion),
        version: context.apiVersion,
      },
    );
  };

  let cachedProjectStorageRoutes: readonly ZelavisServerRoute<any>[] | undefined;
  const resolveProjectStorageRoutes = (): Promise<readonly ZelavisServerRoute<any>[]> => {
    if (cachedProjectStorageRoutes) return Promise.resolve(cachedProjectStorageRoutes);
    const noopStorage: ZelavisFileStorage = {
      get: () => undefined,
      put: () => ({ path: "", size: 0, updatedAt: new Date(0) }),
      delete: () => false,
      list: () => [],
    };
    return present(
      Effect.map(
        integrationValue(
          resolveStorageEndpointGroup(
            { storage: noopStorage },
            { rootPath: context.rootPath, apiPrefix: context.apiPrefix, apiVersion: context.apiVersion },
          ),
        ),
        (group) => {
          cachedProjectStorageRoutes = group?.api?.v1 ?? [];
          return cachedProjectStorageRoutes;
        },
      ),
    );
  };

  let cachedDatabaseRoutes: readonly ZelavisServerRoute<any>[] | undefined;
  let mcpHandler: ZelavisMcpHttpHandler | undefined;
  const getOrCreateMcpHandler = (): ZelavisMcpHttpHandler => {
    mcpHandler ??= createZelavisMcpHttpHandler({
      name: title,
      version: PLATFORM_VERSION,
      allowedOrigins: context.mcpAllowedOrigins,
      getTools: () =>
        present(
          Effect.gen(function* () {
            const resolved = resolveCurrentRoutes();
            cachedDatabaseRoutes ??= defineDatabaseService({} as DatabaseRuntimeApi).api?.v1 ?? [];
            const storageRoutes = yield* integrationValue(resolveProjectStorageRoutes());
            return deriveMcpToolsFromRoutes(resolved, {
              projectGatewayRoutes: {
                apiPrefixPath: joinPathParts(context.rootPath, context.apiPrefix, context.apiVersion),
                databaseRoutes: cachedDatabaseRoutes,
                storageRoutes,
              },
            });
          }),
        ),
      getOpenApiDocument: (baseOrigin) =>
        generateOpenApiSpec(resolveCurrentRoutes(), {
          title: "Zelavis API",
          version: context.apiVersion,
          description: "Auto-generated OpenAPI specification for this Zelavis instance.",
          servers: [{ url: baseOrigin }],
        }),
      dispatch: (req, execCtx) =>
        context.dispatchRequest
          ? context.dispatchRequest(req, execCtx)
          : Promise.resolve(
              new Response(JSON.stringify({ error: "Runtime dispatch is unavailable." }), {
                status: 503,
                headers: { "content-type": "application/json" },
              }),
            ),
    });
    return mcpHandler;
  };
  const clientRoutes = [
    ...new Set(
      (options.clientRoutes ?? context.frontendClientRoutes ?? [])
        .map((route: string) => normalizePath(route, "/"))
        .filter((route: string) => route !== "/"),
    ),
  ];
  const serviceRegistryError = (error: unknown) => error instanceof ServicePrincipalError
    ? { status: error.status, body: { error: error.code, ...(error.permissions ? { permissions: error.permissions } : {}) } }
    : zelavisErrorResponse(error, 400);
  const requireNoServiceExtenders = (serviceName: string, registry: readonly ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>[]) => {
    const extenders = registry.filter(entry => entry.status === "installed" && entry.service.name !== serviceName &&
      serviceExtensionOwners(entry.service).includes(serviceName)).map(entry => entry.service.name).sort();
    if (extenders.length) throw new ZelavisValidationError(`"${serviceName}" is extended by ${extenders.join(", ")}; disable them first.`);
  };
  const completeServiceInstall = <A, E>(name: string, granted: () => boolean | undefined, work: Effect.Effect<A, E>) =>
    work.pipe(Effect.onError(() => granted() ? context.servicePrincipals.retire(name).pipe(Effect.orDie) : Effect.void));
  const prepareServiceInstall = Effect.fn(function* (created: ZelavisServiceRegistryStateEntry, approval: unknown, principal: ZelavisPrincipal | undefined, updating = false) {
    if (created.status !== "installed") {
      requireNoServiceExtenders(created.name, yield* integration(() => readResolvedServiceRegistry()));
      yield* context.servicePrincipals.retire(created.name, principal);
      return;
    }
    const service = yield* integration(() => loadService<ZelavisServiceSetupContext>(created.specifier!, {
      importer: context.serviceImporter, manifestResolver: context.serviceManifestResolver,
    }));
    if (service.name !== created.name) throw new ZelavisValidationError("The registered name must match the loaded package identity.");
    return yield* context.servicePrincipals.approve(service, approval, principal, updating);
  });
  const readResolvedServiceRegistry = (
    entries?: readonly ZelavisServiceRegistryStateEntry[],
  ) => resolveLiveServiceRegistry({
    composed: context.serviceRegistry,
    ...(context.installedServiceNames ? { installed: context.installedServiceNames } : {}),
    store: context.serviceRegistryStore,
    importer: context.serviceImporter,
    manifestResolver: context.serviceManifestResolver,
    ...(entries ? { entries } : {}),
  });
  /** The newer version the allow-list lists for an installed package, if there is one. */
  const listedUpdate = (
    entry: Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>,
  ): string | undefined => {
    const listed = context.listedServiceVersions?.get(entry.service.name);
    const installed = entry.service.version;
    return entry.status === "installed" && listed && installed && isExactVersion(listed) && isExactVersion(installed)
      && compareVersions(listed, installed) > 0 ? listed : undefined;
  };
  /**
   * Acquires the listed version of a package and registers it in place of what the registry held, the way an
   * install does: the allow-list gate, the digest check and the activation are the same.
   */
  const installListedVersion = (serviceName: string, version: string, action: "install" | "update", approval?: unknown, principal?: ZelavisPrincipal) =>
    Effect.gen(function* () {
      const created = yield* integration(() => readDashboardServiceRegistryCreate(
        { packageSource: `npm:${serviceName}@${version}`, status: "installed" },
        {
          importer: context.serviceImporter,
          manifestResolver: context.serviceManifestResolver,
          packageInstaller: context.servicePackageInstaller,
        },
      ));
      if (created.name !== serviceName) {
        return yield* new IntegrationFailure(new ZelavisValidationError(`The package listed for "${serviceName}" names itself "${created.name}".`));
      }
      const granted = yield* prepareServiceInstall(created, approval, principal, action === "update");
      return yield* completeServiceInstall(serviceName, () => granted, integration(() => runServiceRegistryChange(
        applyServiceRegistryChange(
          (entries) => [
            ...entries.filter((entry) => entry.name !== serviceName),
            { ...entries.find((entry) => entry.name === serviceName), ...created },
          ],
          () => ({ serviceName, action, specifier: created.specifier }),
        ),
      )));
    });
  /**
   * A recipe is never run from its installed copy: every Project freezes its own. So the installed copy only
   * decides what a new Project or an upgrade gets, and it is brought to the newest version the allow-list lists
   * whenever one is about to be used. Plugins and frontends do run from theirs and update only when asked.
   */
  const acquireListedRecipe = (serviceName: string): Promise<boolean> => present(context.servicePrincipals.exclusive(Effect.gen(function* () {
    const listed = context.listedServiceVersions?.get(serviceName);
    if (!listed || !isExactVersion(listed) || !context.servicePackageInstaller?.acquire) return false;
    const current = (yield* integration(() => readResolvedServiceRegistry()))
      .find((entry) => entry.service.name === serviceName);
    if (!current || current.service.kind !== "app") return false;
    if (current.status === "installed") {
      if (!listedUpdate(current)) return false;
      yield* installListedVersion(serviceName, listed, "update");
      return true;
    }
    // Only a listing is acquired; a package the Platform bundled is switched on where it is, never fetched.
    if (!isCatalogueListing(current)) return false;
    yield* installListedVersion(serviceName, listed, "install");
    return true;
  })));
  const serializeServiceMenuForDashboard = (
    serviceName: string,
    menu: ZelavisServiceMenuDefinition | undefined,
  ): DashboardSerializedServiceMenuDefinition | undefined => {
    if (!menu) {
      return undefined;
    }

    return {
      ...menu,
      page: menu.page
        ? {
            id: menu.page.id,
            title: menu.page.title,
            file: menu.page.file,
            src: joinPathParts(
              rootPath,
              context.apiPrefix,
              context.apiVersion,
              "runtime",
              "service-page-assets",
              encodeURIComponent(serviceName),
              joinPathParts(
                encodeURIComponent(menu.page.bundle ?? "dist"),
                encodeStoragePath(normalizeBundleAssetPath(menu.page.file)),
              ).replace(/^\/+/, ""),
            ),
          }
        : undefined,
      items: menu.items?.map((item) =>
        serializeServiceMenuForDashboard(serviceName, item),
      ) as readonly DashboardSerializedServiceMenuDefinition[] | undefined,
    };
  };
  /**
   * Answers a shared service page asset (tokens, element library, component runtime). Public on purpose: a page an
   * extension ships runs in a sandboxed frame with an opaque origin, which sends no credentials and needs CORS to load a
   * module, so an authenticated asset would load for core pages only. These hold no installation data. An ETag lets an
   * unchanged asset be revalidated rather than sent again.
   */
  const sharedServiceAsset = (request: Request, contentType: string, text: string) => {
    const etag = `"${serviceUiRevision(text)}"`;
    const headers = new Headers({ "content-type": contentType, "cache-control": "no-cache", "access-control-allow-origin": "*", etag });
    return request.headers.get("if-none-match") === etag ? { status: 304, headers, body: "" } : { status: 200, headers, body: text };
  };
  /**
   * A module script a sandboxed page imports is a CORS request from an opaque
   * origin; the capability in the path is the authorization, and no credential
   * is involved. Active documents also carry a sandbox CSP so opening the
   * capability URL directly in a browser tab still executes in an opaque origin.
   */
  const crossOrigin = (response: ZelavisRouteResponse): ZelavisRouteResponse => {
    const headers = applyExtensionPageIsolationHeaders(new Headers(response.headers), {
      sandboxDocument: true,
      crossOrigin: true,
    });
    return { ...response, headers };
  };
  const injectIntoPage = (response: ZelavisRouteResponse): ZelavisRouteResponse => {
    const ui = context.serviceUi;
    const body = response.body;
    const type = response.headers ? new Headers(response.headers).get("content-type") ?? "" : "";
    if (!ui || response.status !== 200 || !type.startsWith("text/html") || !(typeof body === "string" || body instanceof Uint8Array)) return response;
    const base = joinPathParts(rootPath, context.apiPrefix, context.apiVersion, "runtime");
    const layout = ui.layoutModule;
    const layoutScript = layout && /^[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{8}\.js$/.test(layout) && Object.hasOwn(ui.modules, layout)
      ? `${base}/service-ui/${layout}` : undefined;
    return { ...response, body: injectServiceUi(typeof body === "string" ? body : new TextDecoder().decode(body), { stylesheet: `${base}/service-ui.css`, script: `${base}/service-ui.js`, layoutScript }) };
  };
  /** An HTML page gets the installed frontend's components unless it opts out (see `platform/service-page-ui.ts`). */
  const renderServicePageAsset = (serviceName: string, bundle: string, assetPath: string) =>
    readServicePageAsset(serviceName, bundle, assetPath).then(injectIntoPage);
  const readServicePageAsset = (
    serviceName: string,
    bundle: string,
    assetPath: string,
  ) => { return presentProtocol(Effect.gen(function* () {
    const serviceRegistry = (yield* integrationValue(readResolvedServiceRegistry()));
    const registryEntry = serviceRegistry.find(
      (candidate) => candidate.service.name === serviceName,
    );
    // System services are composed into the runtime rather than installed
    // through the registry, so they never appear above. They still own pages,
    // and a page must not depend on how its service arrived.
    const composedService = registryEntry
      ? undefined
      : context
          .getServices()
          .find((candidate) => candidate.name === serviceName);

    const entry =
      registryEntry?.status === "installed"
        ? registryEntry
        : composedService
          ? { service: composedService as ZelavisServiceRegistryEntry<any>["service"] }
          : undefined;

    if (!entry) {
      return {
        status: 404,
        body: {
          error: "Service asset not found.",
        },
      };
    }

    const isExtension = (entry.service.scope ?? (composedService ? "system" : "extension")) !== "system";
    const normalizedPath = normalizeBundleAssetPath(assetPath);

    // Validate every namespace independently, even when disk rather than object storage serves the file.
    buildBundleStorageKey({ serviceName, bundle }, normalizedPath);
    const body = yield* readServicePageFile(
      entry.service.packageDir ?? (entry as any).packageDir,
      (entry as any).specifier,
      bundle,
      normalizedPath,
    );
    if (body) return {
      status: 200,
      headers: applyExtensionPageIsolationHeaders(
        new Headers({ "content-type": guessServiceAssetContentType(normalizedPath), "cache-control": "no-cache" }),
        { sandboxDocument: isExtension },
      ),
      body,
    };

    const asset = (yield* integrationValue(context.bundleStore?.read(
      {
        serviceName: entry.service.name,
        bundle,
      },
      normalizedPath,
    )));

    if (!asset) {
      return {
        status: 404,
        body: {
          error: "Service asset not found.",
        },
      };
    }

    const headers = new Headers();
    headers.set(
      "content-type",
      asset.contentType ?? guessServiceAssetContentType(normalizedPath),
    );
    headers.set("cache-control", asset.cacheControl ?? "no-cache");
    if (asset.contentDisposition) {
      headers.set("content-disposition", asset.contentDisposition);
    }
    applyExtensionPageIsolationHeaders(headers, { sandboxDocument: isExtension });

    return {
      status: 200,
      headers,
      body: asset.body,
    };
  }).pipe(Effect.withSpan("resolveRuntimeManagementCore/renderServicePageAsset/callback"))); };
  const listPluginOperations = () => {
    const services = context.getServices();
    const fromServices = services.flatMap((service) =>
      service.namespace
        ? Object.values(service.api ?? {}).flatMap((routes) => routes.flatMap((route) =>
            typeof route.meta?.pluginResource === "string" && typeof route.meta?.pluginAction === "string"
              ? [{
                  namespace: service.namespace,
                  resource: route.meta.pluginResource,
                  action: route.meta.pluginAction,
                  method: route.method,
                  path: joinPathParts(service.basePath, route.path),
                  spec: route.spec,
                }]
              : []))
        : []);
    // A package's setup mounts its API as endpoint groups owned by the package.
    const fromEndpointGroups = (context.getEndpointGroups?.() ?? []).flatMap((group) => {
      const origin = group.origin;
      if (origin.type !== "service") return [];
      const namespace = services.find((service) => service.name === origin.serviceName)
        ?.namespace;
      if (!namespace) return [];
      return Object.values(group.api ?? {}).flatMap((routes) => routes.flatMap((route) =>
        typeof route.meta?.pluginResource === "string" && typeof route.meta?.pluginAction === "string"
          ? [{
              namespace,
              resource: route.meta.pluginResource,
              action: route.meta.pluginAction,
              method: route.method,
              path: joinPathParts(group.basePath, route.path),
              spec: route.spec,
            }]
          : []));
    });
    return [...fromServices, ...fromEndpointGroups];
  };
  const createDashboardRuntimeConfig = () => present(Effect.gen(function* () {
    const serviceRegistry = (yield* integrationValue(readResolvedServiceRegistry()));
    // The loaded service object may carry no scope even when the registry composed it as the operator's (a static service is
    // `system`), so the registry is asked too, and the two cannot disagree about one service.
    const registryScopes = new Map(serviceRegistry.map((entry) => [entry.service.name, entry.service.scope] as const));
    const serializedServices = serviceRegistry.map((entry) => ({
      ...publicServiceRegistryIdentity(entry),
      marketplace: entry.service.marketplace,
      // Present only on a service that extends another. A client listing a
      // general catalogue leaves these out and shows them beside the plugin
      // they extend instead.
      extends: serviceExtensionPoints(entry.service),
      project: publicProjectRecipe(entry.service.project),
      menu: serializeServiceMenuForDashboard(entry.service.name, entry.service.menu),
      menus: entry.service.menus?.map((menu) =>
        serializeServiceMenuForDashboard(entry.service.name, menu),
      ),
    }));

    return {
      name: "zelavis",
      pluginOperations: listPluginOperations(),
      rootPath,
      api: {
        prefix: context.apiPrefix,
        version: context.apiVersion,
        basePath: joinPathParts(rootPath, context.apiPrefix, context.apiVersion),
      },
      dashboard: {
        title,
        clientRoutes,
        assetRoot: joinPathParts(rootPath, "assets"),
      },
      runtime: {
        engine: currentRuntimeEngine,
        availableEngines: availableRuntimeEngines,
      },
      capabilities: context.capabilities,
      services: context.getServices().map((service) => ({
        name: service.name,
        namespace: service.namespace,
        kind: service.kind,
        // Services the operator composed in code are trusted; a runtime-installed or folder-discovered package was forced
        // to `extension` when it was loaded (`asExtensionScoped`), and must be reported as it is, or the dashboard would
        // frame its page with the operator's own session. Native Platform capabilities are reported separately above.
        scope: (service as { scope?: "system" | "extension" }).scope ?? registryScopes.get(service.name) ?? ("extension" as const),
        apiPath:
          service.name === "@zelavis/frontend"
            ? "/"
            : service.name === context.frontendServiceName
              ? rootPath
              : joinPathParts(
                  rootPath,
                  context.apiPrefix,
                  context.apiVersion,
                  service.basePath ?? service.name,
                ),
        // Serialized the same way registry menus are: a system service's page
        // needs a resolvable `src` too, or the dashboard mounts a frame with
        // nothing in it.
        menu: serializeServiceMenuForDashboard(service.name, service.menu),
        menus: service.menus?.map((menu) =>
          serializeServiceMenuForDashboard(service.name, menu),
        ),
      })),
      serviceRegistry: serializedServices,
      serviceActivation: context.serviceActivation
        ? {
            mode: context.serviceActivation.mode,
            capabilities: {
              ...context.serviceActivation.capabilities,
              supportsPackageUploads: Boolean(context.servicePackageInstaller),
              supportsPackageAcquisition: Boolean(
                context.servicePackageInstaller?.acquire,
              ),
              supportsFrontendScaffolding: Boolean(
                context.servicePackageInstaller?.scaffold,
              ),
            },
          }
        : {
            mode: "host",
            capabilities: {
              strategy: "custom",
              supportsRuntimeInstall: false,
              supportsUploadedSpecifiers: false,
              supportsPackageUploads: false,
              supportsIsolatedExecution: false,
              description:
                "No service activation controller is configured for this runtime.",
            },
      },
    };
  }));
  const serializeServiceRegistryForDashboard = () =>
    present(Effect.gen(function* () {
      const serviceRegistry = (yield* integrationValue(readResolvedServiceRegistry()));
      const serialized = yield* Effect.forEach(serviceRegistry, (entry) => Effect.gen(function* () {
        const principal = yield* context.servicePrincipals.view(entry.service);
        return ({
        ...publicServiceRegistryIdentity(entry),
        // The trust boundary a client needs to render this service's page
        // safely. "extension" means the service was installed at runtime and is
        // not part of what the operator composed; the dashboard sandboxes its
        // page rather than running it with the operator's ambient session.
        scope: entry.service.scope ?? "extension",
        // The API namespace this service owns, which is the only surface a
        // sandboxed page of its own may be brokered access to.
        apiPath: joinPathParts(
          rootPath,
          context.apiPrefix,
          context.apiVersion,
          entry.service.basePath ?? entry.service.name,
        ),
        marketplace: entry.service.marketplace,
        ...(principal ? { principal } : {}),
        // How an available entry is installed: acquired from the marketplace's
        // allow-list, or activated in place. A yes/no, never the reference.
        ...(entry.status === "available"
          ? { installVia: entry.specifier?.startsWith("npm:") ? "acquire" : "activate" }
          : {}),
        // An installed package the allow-list now lists at a newer version; `runtime/services/:name/update`
        // installs that version.
        ...(listedUpdate(entry) ? { update: { version: listedUpdate(entry)! } } : {}),
        // Present only on a service that extends another. A client listing a
        // general catalogue leaves these out and shows them beside the plugin
        // they extend instead.
        extends: serviceExtensionPoints(entry.service),
        project: entry.service.project,
        menu: serializeServiceMenuForDashboard(entry.service.name, entry.service.menu),
        menus: entry.service.menus?.map((menu) =>
          serializeServiceMenuForDashboard(entry.service.name, menu),
        ),
      });
      }), { concurrency: 1 });
      const seen = new Set(serialized.map((entry) => entry.name));
      const storedEntries = (yield* integrationValue(context.serviceRegistryStore.read()));

      return [
        ...serialized,
        ...(storedEntries ?? [])
          .filter((entry) => !seen.has(entry.name))
          .map((entry) => ({
            ...publicServiceRegistryIdentity(entry),
          })),
      ];
    }));
  /**
   * Changes the registry and activates the result, or leaves neither changed.
   *
   * The registry was written first and activation run after, so an activation
   * that threw left the registry claiming a service was installed over a
   * runtime that had never mounted it -- and the caller got a 400 suggesting
   * their request was at fault. Putting the previous entries back is what
   * makes the pair one outcome rather than two.
   *
   * A restore that itself fails is reported rather than swallowed: the state
   * really is split at that point, and saying so is the only honest answer.
   */
  /**
   * Runs a registry change at the route boundary.
   *
   * Typed failures become the errors the platform's status rules already
   * know, so a contended registry is still the 409 the route documents and a
   * failed activation is a 500 rather than a 400 blaming the caller.
   */
  const runServiceRegistryChange = <A>(
    change: Effect.Effect<A, RegistryContended | RegistryUnavailable | ActivationFailed>,
  ): Promise<A> =>
    Effect.runPromise(
      change.pipe(
        Effect.catchTag("RegistryContended", (error) =>
          Effect.die(
            new ZelavisConflictError(
              `Service registry changed during all ${error.attempts} mutation attempts; retry the request.`,
            ),
          )),
        Effect.catchTag("RegistryUnavailable", (error) => Effect.die(error.cause)),
        Effect.catchTag("ActivationFailed", (error) => Effect.die(error)),
      ),
    );

  const applyServiceRegistryChange = (
    mutation: (entries: readonly ZelavisServiceRegistryStateEntry[]) =>
      readonly ZelavisServiceRegistryStateEntry[] | Promise<readonly ZelavisServiceRegistryStateEntry[]>,
    describe: (
      entries: readonly ZelavisServiceRegistryStateEntry[],
    ) => Omit<ZelavisServiceActivationRequest, "registry">,
  ) =>
    Effect.gen(function* () {
      const before = yield* Effect.tryPromise({
        try: () => present(integration(() => context.serviceRegistryStore.read())),
        catch: (cause) => new RegistryUnavailable({ cause }),
      });
      const entries = yield* mutateServiceRegistryEffect(context.serviceRegistryStore, mutation);
      const request = describe(entries);

      const activation = yield* Effect.tryPromise({
        try: () => present(integration(() => activateServiceRegistryChange(request, entries))),
        catch: (cause) =>
          new ActivationFailed({
            serviceName: request.serviceName,
            message: cause instanceof Error ? cause.message : String(cause),
          }),
      }).pipe(
        Effect.tapError(() =>
          mutateServiceRegistryEffect(context.serviceRegistryStore, () => before).pipe(
            Effect.catch((restoreError) =>
              Effect.logError(
                `Service registry could not be restored after "${request.serviceName}" failed to activate; `
                  + `the registry and the runtime now disagree: ${String(restoreError)}`,
              )),
          )),
      );
      if (context.serviceRegistryChanged) {
        const changed = context.serviceRegistryChanged;
        yield* Effect.tryPromise({ try: () => changed(), catch: (cause) => new RegistryUnavailable({ cause }) });
      }
      return { entries, activation };
    });

  const activateServiceRegistryChange = (
    request: Omit<ZelavisServiceActivationRequest, "registry">,
    registry: readonly ZelavisServiceRegistryStateEntry[],
  ): Promise<ZelavisServiceActivationResult> => present(Effect.gen(function* (): Effect.fn.Return<ZelavisServiceActivationResult, IntegrationFailure> {
    if (!context.serviceActivation) {
      return {
        status: "pending",
        message:
          "Service registry state changed. This host has not configured runtime service activation yet.",
      };
    }

    const entry = (yield* integrationValue(readResolvedServiceRegistry(registry)))
      .find((candidate) => candidate.service.name === request.serviceName);
    return (yield* integrationValue(context.serviceActivation.activate({
      ...request,
      ...(entry?.service.kind === "app" || entry?.service.kind === "plugin" || entry?.service.kind === "frontend"
        ? { kind: entry.service.kind }
        : {}),
      registry,
    })));
  }));
  const readDashboardSettings = (): Promise<ZelavisDashboardSettings> => present(Effect.gen(function* (): Effect.fn.Return<ZelavisDashboardSettings, IntegrationFailure> {
    const stored = parseStoredDashboardSettingsUpdate(
      readBodyObject(((yield* integrationValue(settingsStore.read()))) ?? {}),
    );
    const storedRootPath = normalizeEditableRootPath(stored.rootPath);
    const pendingRootPath =
      storedRootPath && storedRootPath !== rootPath
        ? storedRootPath
        : undefined;
    const theme = isDashboardThemeMode(stored.theme) ? stored.theme : "auto";
    const pageBuilderEnabled = isBoolean(stored.pageBuilderEnabled)
      ? stored.pageBuilderEnabled
      : false;
    const preferences = stored.preferences ?? {};
    const desiredRuntimeEngine = stored.runtimeEngine ?? currentRuntimeEngine;
    const runtimeEngineRestartRequired =
      desiredRuntimeEngine !== currentRuntimeEngine;

    return {
      rootPath,
      pendingRootPath,
      apiBasePath: joinPathParts(
        rootPath,
        context.apiPrefix,
        context.apiVersion,
      ),
      runtimeEngine: {
        current: currentRuntimeEngine,
        desired: desiredRuntimeEngine,
        available: availableRuntimeEngines,
        restartRequired: runtimeEngineRestartRequired,
      },
      theme,
      pageBuilderEnabled,
      preferences,
      persistence: "runtime",
      editable: {
        rootPath: true,
        runtimeEngine: true,
        theme: true,
        pageBuilder: context.siteEnabled,
      },
      restartRequired: Boolean(pendingRootPath) || runtimeEngineRestartRequired,
    };
  }));
  const routes: ZelavisServerRoute<any>[] = [
        {
          id: "runtime.config",
          spec: {
            operationId: "getRuntimeConfig",
            summary: "Read this installation's runtime configuration",
            tags: ["runtime"],
            responses: {
              200: { description: "Runtime configuration, services and menus" },
            },
          },
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/config",
          ),
          handler: () => present(Effect.gen(function* () {
    return {
            status: 200,
            body: (yield* integrationValue(createDashboardRuntimeConfig())),
          };
  })),
        },
        {
          id: "runtime.menu",
          spec: {
            operationId: "getRuntimeMenu",
            summary: "Read this Zelavis instance's versioned navigation menu",
            description:
              "Returns the caller-filtered, instance-relative navigation menu owned by this Zelavis runtime version (Platform or Project), including live dynamic children such as database tables, content types, workloads, system-store namespaces, and installed extensions.",
            tags: ["runtime"],
            queryParams: {
              includeDynamic: {
                type: "boolean",
                description: "Include live dynamic items (tables, content types, workloads, namespaces). Default: true.",
              },
              projectId: {
                type: "string",
                description: "Optional Project ID when filtering workloads on a single-project runtime.",
              },
            },
            responses: {
              200: { description: "Versioned runtime navigation menu" },
            },
          },
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/menu",
          ),
          handler: ({ principal, query }: { principal?: ZelavisPrincipal; query: URLSearchParams }) =>
            present(
              Effect.gen(function* () {
                const serviceRegistry = yield* integrationValue(readResolvedServiceRegistry());
                const registryScopes = new Map(
                  serviceRegistry.map((entry) => [entry.service.name, entry.service.scope] as const),
                );
                const serializedServices = context.getServices().map((service) => ({
                  name: service.name,
                  scope:
                    (service as { scope?: "system" | "extension" }).scope ??
                    registryScopes.get(service.name) ??
                    ("extension" as const),
                  menu: serializeServiceMenuForDashboard(service.name, service.menu),
                  menus: service.menus?.map((menu) =>
                    serializeServiceMenuForDashboard(service.name, menu),
                  ),
                }));
                const settingsRecord = readBodyObject(
                  (yield* integrationValue(settingsStore.read())) ?? {},
                );
                const includeDynamic = query.get("includeDynamic") !== "false";
                const requestedProjectId = query.get("projectId") ?? undefined;
                const menu = yield* integration(() =>
                  buildRuntimeMenu({
                    role: context.role,
                    zelavisVersion: PLATFORM_VERSION,
                    principal,
                    capabilities: context.capabilities,
                    services: serializedServices,
                    systemStore: context.systemStore,
                    database: context.database,
                    workloadsStore: context.workloadsStore,
                    settings: settingsRecord,
                    ...(requestedProjectId ? { projectId: requestedProjectId } : {}),
                    includeDynamic,
                  }),
                );
                return {
                  status: 200,
                  headers: {
                    "cache-control": "private, no-store",
                    "x-zelavis-menu-type": menu.menuType,
                    "x-zelavis-menu-version": String(menu.menuVersion),
                    "x-zelavis-content-version": String(menu.contentContract.version),
                    "x-zelavis-menu-revision": menu.revision,
                    "x-zelavis-version": menu.zelavisVersion,
                  },
                  body: menu,
                };
              }),
            ),
        },
        {
          id: "runtime.plugin-operations.list",
          spec: {
            operationId: "listPluginOperations",
            summary: "The installed plugin operation catalogue",
            description:
              "Revisioned by an ETag. Clients revalidate with If-None-Match on every call, so a disabled or uninstalled operation disappears immediately while an unchanged catalogue costs a bodyless 304.",
            tags: ["runtime"],
            responses: {
              200: { description: "Operations and their revision" },
              304: { description: "Unchanged since the revision the client holds" },
            },
          },
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/plugin-operations",
          ),
          handler: ({ request }: { request: Request }) => present(Effect.gen(function* () {
            const operations = listPluginOperations();
            const serialized = JSON.stringify(operations);
            const digest = (yield* integrationValue(crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(serialized),
            )));
            const revision = [...new Uint8Array(digest)]
              .map((value) => value.toString(16).padStart(2, "0"))
              .join("");
            const etag = `"${revision}"`;
            // Never cached by intermediaries without revalidation: an
            // uninstalled operation must not stay callable from a cache.
            const headers = { etag, "cache-control": "no-cache" };
            const presented = request.headers.get("if-none-match");
            if (presented?.split(",").some((value) => value.trim() === etag)) {
              return { status: 304, headers };
            }
            return { status: 200, headers, body: { revision, operations } };
          })),
        },
        {
          id: "runtime.services.read",
          spec: {
            operationId: "listRuntimeServices",
            summary: "List the service registry",
            tags: ["runtime"],
            responses: {
              200: { description: "Registered services and their install state" },
            },
          },
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/services",
          ),
          handler: ()  => present(Effect.gen(function* () {
              return {
                status: 200,
                body: {
                  services: yield* integration(() => serializeServiceRegistryForDashboard()),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(zelavisErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "runtime.services.sources",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/services/sources"),
          access: { permissions: ["system.services.manage"] },
          spec: {
            operationId: "listRuntimeServiceSources",
            summary: "Inspect private service acquisition references",
            tags: ["runtime"],
            responses: { 200: { description: "Administrative source diagnostics" } },
          },
          handler: () => present(Effect.gen(function* () {
            const registry = (yield* integrationValue(readResolvedServiceRegistry()));
            const names = new Set(registry.map((entry) => entry.service.name));
            const stored = (yield* integrationValue(context.serviceRegistryStore.read()));
            return {
              status: 200,
              headers: { "cache-control": "no-store" },
              body: { sources: [
                ...registry.map((entry) => ({ ...publicServiceRegistryIdentity(entry), specifier: entry.specifier })),
                ...(stored ?? []).filter((entry) => !names.has(entry.name))
                  .map((entry) => ({ ...publicServiceRegistryIdentity(entry), specifier: entry.specifier })),
              ] },
            };
          })),
        },
        {
          id: "runtime.marketplace.allowlist.read",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/marketplace/allowlist"),
          access: { permissions: ["marketplace.view"], scope: { type: "system" } },
          spec: {
            operationId: "getMarketplaceAllowlist",
            summary: "How current the marketplace allow-list is",
            tags: ["marketplace"],
            responses: { 200: { description: "Allow-list status" }, 404: { description: "This installation has no marketplace" } },
          },
          handler: () => present(Effect.gen(function* () {
            if (!context.marketplace) {
              return { status: 404, body: { error: "This installation has no marketplace allow-list." } };
            }
            return {
              status: 200,
              headers: { "cache-control": "no-store" },
              body: {
                gated: context.marketplace.gated,
                sources: context.marketplace.sources,
                ...((yield* integrationValue(context.marketplace.status()))),
              },
            };
          })),
        },
        {
          id: "runtime.marketplace.allowlist.refresh",
          method: "POST",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/marketplace/allowlist/refresh"),
          access: { permissions: ["system.services.manage"] },
          spec: {
            operationId: "refreshMarketplaceAllowlist",
            summary: "Fetch the allow-list again from its sources",
            tags: ["marketplace"],
            responses: { 200: { description: "What each source answered" }, 404: { description: "This installation has no marketplace" } },
          },
          handler: () => present(Effect.gen(function* () {
            if (!context.marketplace) {
              return { status: 404, body: { error: "This installation has no marketplace allow-list." } };
            }
            return { status: 200, headers: { "cache-control": "no-store" }, body: (yield* integrationValue(context.marketplace.refresh())) };
          })),
        },
        ...terminalRoutes(context),
        ...platformBackupRoutes({ apiPrefix: context.apiPrefix, apiVersion: context.apiVersion, ...(context.platformBackups === undefined ? {} : { backups: context.platformBackups }) }),
        {
          id: "runtime.debug.processes",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/debug/processes"),
          access: { permissions: ["server.debug.read"], scope: { type: "system" } },
          spec: {
            operationId: "getDebugProcesses",
            summary: "The Platform account's Zelavis processes, with command lines redacted and copies of one command flagged",
            tags: ["runtime"],
            responses: { 200: { description: "Processes and duplicates" }, 404: { description: "This runtime has no diagnostics" } },
          },
          handler: ({ principal }: { principal?: { id: string } }) => present(Effect.gen(function* () {
            if (!context.diagnostics) return { status: 404, body: { error: "This runtime has no diagnostics." } };
            context.platformLog?.record({ level: "info", source: "diagnostics", message: `Processes read (principal ${principal?.id ?? "unknown"})` });
            return { status: 200, headers: { "cache-control": "no-store" }, body: yield* integration(() => context.diagnostics!.processes()) };
          })),
        },
        {
          id: "runtime.debug.project",
          spec: {
            operationId: "getProjectDiagnostics",
            summary: "One Project's record, runtime log, Platform log entries and processes in a single read-only answer",
            tags: ["runtime"],
            responses: { 200: { description: "Project diagnostics" }, 404: { description: "No such Project, or no diagnostics here" } },
          },
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/debug/projects/:projectId"),
          access: { permissions: ["server.debug.read"], scope: { type: "system" } },
          handler: ({ params, principal }: { params: Record<string, string>; principal?: { id: string } }) => present(Effect.gen(function* () {
            const projects = context.projects;
            if (!projects) return { status: 404, body: { error: "This runtime has no Projects." } };
            const id = params.projectId ?? "";
            const project = yield* integration(() => projects.get(id));
            if (!project) return { status: 404, body: { error: `Project "${id}" was not found.` } };
            context.platformLog?.record({ level: "info", source: "diagnostics", message: `Project ${id} read (principal ${principal?.id ?? "unknown"})` });
            const logs = (yield* integration(() => projects.logs(id)).pipe(Effect.catch(() => Effect.succeed([] as readonly unknown[])))).slice(-DIAGNOSTICS_PROJECT_LOG_LINES);
            const named = (context.platformLog?.read({ limit: 1000 }).entries ?? []).filter((entry: { message: string }) => entry.message.includes(id)).slice(-DIAGNOSTICS_PLATFORM_LOG_ENTRIES);
            const listed = context.diagnostics ? yield* integration(() => context.diagnostics!.processes()).pipe(Effect.catch(() => Effect.succeed(undefined))) : undefined;
            const mine = (listed?.processes ?? []).filter((entry) => entry.projectId === id);
            const body: ZelavisProjectDiagnostics = {
              generatedAt: new Date().toISOString(), project: project as unknown as Record<string, unknown>, logs, platformLog: named,
              processes: mine, duplicates: (listed?.duplicates ?? []).filter((copy) => copy.projectId === id),
            };
            return { status: 200, headers: { "cache-control": "no-store" }, body };
          })),
        },
        {
          id: "runtime.debug.updates",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/debug/updates"),
          access: { permissions: ["server.debug.read"], scope: { type: "system" } },
          spec: {
            operationId: "getUpdateHistory",
            summary: "The current update status and the last finished updates with the installer's output tail",
            tags: ["runtime"],
            responses: { 200: { description: "Update status and history" }, 404: { description: "This runtime does not manage updates" } },
          },
          handler: () => present(Effect.gen(function* () {
            if (!context.updates) return { status: 404, body: { error: "This runtime does not manage updates." } };
            const status = yield* integration(() => context.updates!.status());
            const history = context.updates.history ? yield* integration(() => context.updates!.history!()) : [];
            return { status: 200, headers: { "cache-control": "no-store" }, body: { status, history } };
          })),
        },
        {
          id: "runtime.metrics.host",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/metrics"),
          access: { permissions: ["server.resources.view"], scope: { type: "system" } },
          spec: {
            operationId: "getHostMetrics",
            summary: "Host and per-Project operational metrics, bounded history, alerts, and Prometheus/OTLP export",
            tags: ["runtime"],
            queryParams: {
              limit: { type: "integer", description: `Maximum number of retained samples to return (1..${TELEMETRY_MAX_QUERY_LIMIT})` },
              since: { type: "string", description: "Return only samples at or after this ISO-8601 timestamp" },
              format: { type: "string", description: "Output format: json (default), prometheus, or otlp" },
            },
            responses: {
              200: { description: "Host operational metrics snapshot or exported telemetry" },
              400: { description: "Invalid query parameters" },
            },
          },
          handler: ({ query }: { query: URLSearchParams }): Promise<ZelavisRouteResponse> => present(Effect.gen(function* (): Effect.fn.Return<ZelavisRouteResponse, IntegrationFailure> {
            const parsed = parseTelemetryQueryParams(query);
            if ("error" in parsed) return { status: 400, body: { error: parsed.error } };
            const telemetry = context.telemetry;
            if (!telemetry) return { status: 404, body: { error: "This runtime does not expose telemetry." } };
            if (parsed.format === "prometheus") {
              const text = yield* integration(() => telemetry.exportPrometheus());
              return { status: 200, headers: new Headers({ "content-type": "text/plain; version=0.0.4; charset=utf-8", "cache-control": "no-store" }), body: text };
            }
            if (parsed.format === "otlp") {
              const otlp = yield* integration(() => telemetry.exportOtlpJson());
              return { status: 200, headers: new Headers({ "cache-control": "no-store" }), body: otlp };
            }
            const snapshot = yield* integration(() => telemetry.host(parsed.query));
            return { status: 200, headers: new Headers({ "cache-control": "no-store" }), body: snapshot };
          })),
        },
        {
          id: "runtime.metrics.project",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/projects/:projectId/metrics"),
          access: { permissions: ["project.view"], scope: { type: "project", projectIdParam: "projectId" } },
          spec: {
            operationId: "getProjectMetrics",
            summary: "Scoped operational metrics, bounded history, alerts, and Prometheus/OTLP export for one Project",
            tags: ["projects"],
            pathParams: {
              projectId: { type: "string", required: true, description: "Project identifier" },
            },
            queryParams: {
              limit: { type: "integer", description: `Maximum number of retained samples to return (1..${TELEMETRY_MAX_QUERY_LIMIT})` },
              since: { type: "string", description: "Return only samples at or after this ISO-8601 timestamp" },
              format: { type: "string", description: "Output format: json (default), prometheus, or otlp" },
            },
            responses: {
              200: { description: "Project operational metrics snapshot or exported telemetry" },
              400: { description: "Invalid query parameters" },
              404: { description: "Project not found" },
            },
          },
          handler: ({ params, query }: { params: Record<string, string>; query: URLSearchParams }): Promise<ZelavisRouteResponse> => present(Effect.gen(function* (): Effect.fn.Return<ZelavisRouteResponse, IntegrationFailure> {
            const parsed = parseTelemetryQueryParams(query);
            if ("error" in parsed) return { status: 400, body: { error: parsed.error } };
            const telemetry = context.telemetry;
            if (!telemetry) return { status: 404, body: { error: "This runtime does not expose telemetry." } };
            const projectId = params.projectId?.trim() ?? "";
            if (!projectId) return { status: 400, body: { error: "Project id is required." } };
            if (context.projects) {
              const found = yield* integration(() => context.projects!.view(projectId));
              if (!found) return { status: 404, body: { error: `Project "${projectId}" was not found.` } };
            }
            if (parsed.format === "prometheus") {
              const text = yield* integration(() => telemetry.exportPrometheus({ projectId }));
              return { status: 200, headers: new Headers({ "content-type": "text/plain; version=0.0.4; charset=utf-8", "cache-control": "no-store" }), body: text };
            }
            if (parsed.format === "otlp") {
              const otlp = yield* integration(() => telemetry.exportOtlpJson({ projectId }));
              return { status: 200, headers: new Headers({ "cache-control": "no-store" }), body: otlp };
            }
            const snapshot = yield* integration(() => telemetry.project(projectId, parsed.query));
            return { status: 200, headers: new Headers({ "cache-control": "no-store" }), body: snapshot };
          })),
        },
        {
          id: "runtime.logs.read",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/logs"),
          access: { permissions: ["server.logs.read"], scope: { type: "system" } },
          spec: {
            operationId: "readPlatformLogs",
            summary: "Read the Platform's recent log, including the cause behind an error reference",
            tags: ["runtime"],
            responses: { 200: { description: "Log entries, newest last" }, 400: { description: "Invalid query" }, 404: { description: "This runtime keeps no log" } },
          },
          handler: ({ request }: { request: Request }) => present(Effect.gen(function* () {
            if (!context.platformLog) return { status: 404, body: { error: "This runtime keeps no log." } };
            const query = readPlatformLogQuery(new URL(request.url).searchParams);
            if (typeof query === "string") return { status: 400, body: { error: query } };
            return { status: 200, headers: { "cache-control": "no-store" }, body: context.platformLog.read(query) };
          })),
        },
        {
          id: "runtime.updates.read",
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/updates"),
          access: { permissions: ["system.updates.view"], scope: { type: "system" } },
          spec: {
            operationId: "getUpdateStatus",
            summary: "Which version is running and whether a newer one is available",
            tags: ["runtime"],
            responses: { 200: { description: "Update status" }, 404: { description: "This runtime does not manage updates" } },
          },
          handler: () => present(Effect.gen(function* () {
            if (!context.updates) return { status: 404, body: { error: "This runtime does not manage updates." } };
            return { status: 200, headers: { "cache-control": "no-store" }, body: (yield* integrationValue(context.updates.status())) };
          })),
        },
        {
          id: "runtime.updates.check",
          method: "POST",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/updates/check"),
          access: { permissions: ["system.updates.manage"] },
          spec: {
            operationId: "checkForUpdate",
            summary: "Look up the newest version on this installation's channel",
            tags: ["runtime"],
            responses: { 200: { description: "Update status after the lookup" }, 404: { description: "This runtime does not manage updates" } },
          },
          handler: () => present(Effect.gen(function* () {
            if (!context.updates) return { status: 404, body: { error: "This runtime does not manage updates." } };
            return { status: 200, headers: { "cache-control": "no-store" }, body: (yield* integrationValue(context.updates.check())) };
          })),
        },
        {
          id: "runtime.updates.apply",
          method: "POST",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/updates/apply"),
          access: { permissions: ["system.updates.manage"] },
          spec: {
            operationId: "applyUpdate",
            summary: "Ask for the update to the newest version; it runs as root and survives a restart",
            tags: ["runtime"],
            responses: {
              202: { description: "Requested; poll the status for progress" },
              404: { description: "This runtime does not manage updates" },
              409: { description: "Cannot update: unmanaged, already newest, unchecked, or one is in progress" },
            },
          },
          handler: ({ principal })  => present(Effect.gen(function* () {
            const updates = context.updates;
            if (!updates) return { status: 404, body: { error: "This runtime does not manage updates." } };
 return yield* Effect.gen(function* () {
              return { status: 202, headers: { "cache-control": "no-store" }, body: yield* integration(() => updates.apply(principal?.id ?? "unknown")) };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              if (error instanceof ZelavisUpdateRefusal) return { status: 409, body: { error: error.message, code: error.code } };
              throw error;
            })));
})),
        },
        {
          id: "runtime.extensions.read",
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/extensions",
          ),
          spec: {
            operationId: "listServiceExtensions",
            summary: "List services that extend another, grouped by what they extend",
            tags: ["runtime"],
            queryParams: {
              owner: {
                type: "string",
                description:
                  "Limit the result to extensions of this service, such as zelavis/auth.",
              },
            },
            responses: {
              200: { description: "Extension points and the services declaring them" },
            },
          },
          handler: ({ request }: { request: Request })  => present(Effect.gen(function* () {
              const wanted = new URL(request.url).searchParams.get("owner") ?? undefined;
              const services = yield* integration(() => serializeServiceRegistryForDashboard());
              // Composed services and native subsystems count as present. A
              // subsystem such as `zelavis/auth` never appears in the
              // registry, so a listing built from that alone would report the
              // one thing every auth extension points at as missing.
              const installed = new Set<string>([
                ...services
                  .filter((service: any) => service.status === "installed")
                  .map((service: any) => service.name as string),
                ...context.getServices().map((service) => service.name),
                ...presentNativeExtensionOwners(context.capabilities),
              ]);

              const points = new Map<string, { -readonly [Key in keyof ServiceExtensionPoint]: Key extends "capabilities" ? Set<string> : Key extends "extensions" ? ServiceExtensionEntry[] : ServiceExtensionPoint[Key] }>();
              for (const service of services as any[]) {
                for (const point of service.extends ?? []) {
                  if (wanted && point.owner !== wanted) continue;
                  const group = points.get(point.owner) ?? {
                    owner: point.owner,
                    // An extension is only usable once what it extends is
                    // there, so a client can say so rather than offering an
                    // install that would do nothing.
                    ownerInstalled: installed.has(point.owner),
                    // And whether anything answers to that name at all. Without
                    // this the two are the same story — an owner nobody is
                    // reads exactly like one that is merely not installed yet,
                    // which is what lets a misspelled owner pass unnoticed.
                    ownerKnown:
                      installed.has(point.owner)
                      || NATIVE_CAPABILITY_OWNERS.has(point.owner)
                      || (services as any[]).some(
                        (candidate: any) => candidate.name === point.owner,
                      ),
                    capabilities: new Set<string>(),
                    extensions: [] as ServiceExtensionEntry[],
                  };
                  for (const capability of point.capabilities) {
                    group.capabilities.add(capability);
                  }
                  group.extensions.push({
                    name: service.name,
                    version: service.version,
                    status: service.status,
                    source: service.source,
                    capabilities: point.capabilities,
                    marketplace: service.marketplace,
                  });
                  points.set(point.owner, group);
                }
              }

              return {
                status: 200,
                body: {
                  extensionPoints: [...points.values()]
                    .map((group) => ({
                      ...group,
                      capabilities: [...group.capabilities].sort(),
                    }))
                    .sort((left, right) => left.owner.localeCompare(right.owner)),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(zelavisErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "runtime.services.create",
          spec: {
            operationId: "registerRuntimeService",
            summary: "Register a service by specifier or package source",
            tags: ["runtime"],
            responses: {
              200: { description: "Service registered" },
              400: { description: "Invalid registration" },
              409: { description: "Registry mutation conflicted after bounded retries" },
            },
          },
          method: "POST",
          access: { permissions: ["system.services.manage"] },
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/services",
          ),
          handler: ({ body, principal }: { body: unknown; principal?: ZelavisPrincipal }) => present(context.servicePrincipals.exclusive(Effect.gen(function* () {
              const created = yield* integration(() => readDashboardServiceRegistryCreate(body, {
                importer: context.serviceImporter,
                manifestResolver: context.serviceManifestResolver,
                packageInstaller: context.servicePackageInstaller,
              }));
              // Only the host may supply a service under a reserved identity.
              if (
                protectedServiceNames(
                  yield* integration(() => readResolvedServiceRegistry()),
                  context.frontendServiceName,
                ).has(created.name)
              ) {
                throw new ZelavisValidationError(
                  `"${created.name}" is a reserved service identity and cannot be registered from another source.`,
                );
              }
              const granted = yield* prepareServiceInstall(created, readBodyObject(body).approvePermissions, principal);
              const { activation } = yield* completeServiceInstall(created.name, () => granted, integration(() => runServiceRegistryChange(
                applyServiceRegistryChange(
                  (entries) => [
                    ...entries.filter((entry) => entry.name !== created.name),
                    { ...entries.find((entry) => entry.name === created.name), ...created },
                  ],
                  () => ({
                    serviceName: created.name,
                    action: created.status === "installed" ? "install" : "register",
                    specifier: created.specifier,
                  }),
                ),
              )));

              return {
                status: 201,
                body: {
                  services: yield* integration(() => serializeServiceRegistryForDashboard()),
                  activation,
                },
              };
            })).pipe(Effect.catchCause((cause) => Effect.succeed(serviceRegistryError(unwrapFailure(Cause.squash(cause))))))),
        },
        {
          id: "runtime.services.updateToListed",
          spec: {
            operationId: "updateRuntimeServiceToListed",
            summary: "Update an installed service to the version the marketplace allow-list lists",
            tags: ["runtime"],
            responses: {
              200: { description: "Service updated" },
              400: { description: "Not an installed service, or the package could not be acquired" },
              409: { description: "Already the newest listed version, or the registry mutation conflicted" },
            },
          },
          method: "POST",
          access: { permissions: ["system.services.manage"] },
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/services/:name/update",
          ),
          // The version comes from the allow-list, never from the request, as for the Platform's own updates.
          // It is acquired and registered exactly as an install is, so the gate, the digest check and the
          // activation are the same; a recipe is then read live and a Project offers its upgrade at once.
          handler: ({ params, body, principal }: { params: Record<string, string>; body: unknown; principal?: ZelavisPrincipal }) => present(context.servicePrincipals.exclusive(Effect.gen(function* () {
              const serviceName = params.name?.trim();
              if (!serviceName) {
                throw new ZelavisValidationError("Service name is required.");
              }
              const current = (yield* integration(() => readResolvedServiceRegistry()))
                .find((entry) => entry.service.name === serviceName);
              if (!current || current.status !== "installed") {
                throw new ZelavisValidationError(`"${serviceName}" is not an installed service.`);
              }
              const version = listedUpdate(current);
              if (!version) {
                return {
                  status: 409,
                  body: { error: `${serviceName}@${current.service.version ?? "unknown"} is the newest version the marketplace lists.` },
                };
              }
              const { activation } = yield* installListedVersion(serviceName, version, "update", readBodyObject(body ?? {}).approvePermissions, principal);
              return {
                status: 200,
                body: {
                  service: { name: serviceName, from: current.service.version, version },
                  services: yield* integration(() => serializeServiceRegistryForDashboard()),
                  activation,
                },
              };
            })).pipe(Effect.catchCause((cause) => Effect.succeed(serviceRegistryError(unwrapFailure(Cause.squash(cause))))))),
        },
        {
          // Linked by service pages, which render in their own document and so
          // inherit nothing from the dashboard. Serving the design tokens at a
          // stable path is what lets a service ship a plain HTML page that
          // still looks like it belongs, without depending on the dashboard's
          // component classes or shipping its own palette.
          id: "runtime.service-page-styles.read",
          spec: {
            operationId: "getServicePageStylesheet",
            summary: "Read the design tokens service pages render against",
            tags: ["runtime"],
            responses: {
              200: { description: "Stylesheet" },
            },
          },
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/service-page.css",
          ),
          handler: ({ request }: { request: Request }) => sharedServiceAsset(
            request,
            "text/css; charset=utf-8",
            context.servicePageStylesheet ?? ZELAVIS_BASELINE_SERVICE_PAGE_STYLESHEET,
          ),
        },
        {
          // The components half of the same contract as the stylesheet above.
          // Served as a module so a page's `<script type="module">` has the
          // elements defined before its own first line runs.
          id: "runtime.service-elements.read",
          spec: {
            operationId: "getServicePageElements",
            summary: "Read the component library service pages render with",
            tags: ["runtime"],
            responses: {
              200: { description: "JavaScript module" },
            },
          },
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/service-elements.js",
          ),
          handler: ({ request }: { request: Request }) => sharedServiceAsset(
            request,
            "text/javascript; charset=utf-8",
            context.serviceElementsScript ?? ZELAVIS_BASELINE_SERVICE_ELEMENTS,
          ),
        },
        ...(["js", "css"] as const).map((kind) => ({
          // The components the frontend adds to service pages (see `platform/service-page-ui.ts`).
          id: `runtime.service-ui-${kind}.read`,
          spec: {
            operationId: kind === "js" ? "getServiceUiScript" : "getServiceUiStylesheet",
            summary: kind === "js" ? "Read the component runtime service pages load" : "Read the stylesheet of the components service pages load",
            tags: ["runtime"],
            responses: {
              200: { description: kind === "js" ? "Module" : "Stylesheet" },
              404: { description: "The installed frontend supplies no service page components" },
            },
          },
          method: "GET" as const,
          // Public, like the other shared service page assets (see `sharedServiceAsset`).
          path: joinPathParts(context.apiPrefix, context.apiVersion, `runtime/service-ui.${kind}`),
          handler: ({ request }: { request: Request }) => context.serviceUi
            ? sharedServiceAsset(request, kind === "js" ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8", kind === "js" ? context.serviceUi.script : context.serviceUi.stylesheet)
            : { status: 404, body: { error: "The installed frontend supplies no service page components." } },
        })),
        {
          // Public build code only. An exact own-key lookup never reads a service bundle or the filesystem.
          id: "runtime.service-ui-module.read",
          spec: {
            operationId: "getServiceUiModule",
            summary: "Read a static component module from the installed frontend build",
            tags: ["runtime"],
            pathParams: { file: { type: "string" as const, required: true, description: "A flat content-hashed JavaScript build filename" } },
            responses: { 200: { description: "JavaScript module" }, 404: { description: "No such frontend build module" } },
          },
          method: "GET",
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/service-ui/:file"),
          handler: ({ request, params }: { request: Request; params: Record<string, string> }) => {
            const file = params.file ?? "";
            const modules = context.serviceUi?.modules;
            return file.length <= 160 && /^[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{8}\.js$/.test(file) && modules && Object.hasOwn(modules, file)
              ? sharedServiceAsset(request, "text/javascript; charset=utf-8", modules[file]!)
              : { status: 404, body: { error: "No such frontend build module." } };
          },
        },
        ...(context.pageCapability ? [
          {
            // Hands the dashboard the URL a sandboxed extension page is framed at. The caller needs what reading the page
            // through the authenticated routes needed: a session, and `project.view` for a Project's page.
            id: "runtime.service-page-capability.read",
            spec: {
              operationId: "getServicePageCapability",
              summary: "Mint the URL of a service page for a sandboxed frame",
              description: "A read, not a change: it returns a URL and records nothing, so the dashboard can ask for it while rendering.",
              tags: ["runtime"],
              queryParams: {
                service: { type: "string" as const, required: true, description: "The service that ships the page" },
                bundle: { type: "string" as const, description: "The bundle holding it; `dist` when omitted" },
                file: { type: "string" as const, required: true, description: "The page's entry file" },
                projectId: { type: "string" as const, description: "The Project the page is shown in, when it is a Project's" },
              },
              responses: { 200: { description: "The page's URL" }, 400: { description: "Invalid request" }, 403: { description: "No access to that Project" } },
            },
            method: "GET" as const,
            access: { authenticated: true },
            path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/service-page-capability"),
            handler: ({ query, principal }: { query: URLSearchParams; principal?: ZelavisPrincipal }) => present(Effect.gen(function* () {
              const service = query.get("service")?.trim() ?? "";
              const bundle = query.get("bundle")?.trim() || "dist";
              const file = query.get("file") ? normalizeBundleAssetPath(query.get("file")!) : "";
              const projectId = query.get("projectId")?.trim() || undefined;
              if (!service || !file || service.length > 214 || bundle.length > 128) throw new ZelavisValidationError("A service, a bundle and a page file are required.");
              buildBundleStorageKey({ serviceName: service, bundle, projectId }, file);
              if (projectId && !principalHasPermission(principal, "project.view", { type: "project", projectId })) {
                return { status: 403, body: { error: "You cannot view that Project." } };
              }
              const token = yield* integration(() => mintPageCapability(context.pageCapability!.secret, {
                service, bundle, ...(projectId ? { projectId } : {}), expiresAt: Date.now() + PAGE_CAPABILITY_LIFETIME_MS,
              }));
              const src = joinPathParts(rootPath, context.apiPrefix, context.apiVersion, "runtime", "page-capabilities", token, encodeURIComponent(bundle), encodeStoragePath(file)).replace(/\/\/+/g, "/");
              return { status: 200, body: { src } };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(zelavisErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
          },
          {
            // Public by design: the token in the path is the whole authorization (see `platform/page-capability.ts`).
            id: "runtime.page-capability.read",
            spec: {
              operationId: "getPageCapabilityFile",
              summary: "Read a service page file through a page capability",
              tags: ["runtime"],
              responses: { 200: { description: "The file" }, 404: { description: "No such file, or the capability is not valid" } },
            },
            method: "GET" as const,
            path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/page-capabilities/:token/:bundle/*path"),
            handler: ({ params, request, query }: { params: Record<string, string>; request: Request; query: URLSearchParams }) => present(Effect.gen(function* () {
              const capability = context.pageCapability!;
              const claims = yield* integration(() => verifyPageCapability(capability.secret, params.token ?? ""));
              const file = params.path?.trim();
              // The bundle is in the path so a page's relative links (`../../../service-page.css`) climb the same number of
              // levels as they do under `service-page-assets/<service>/<bundle>/`; the token already says which one it is.
              if (!claims || !file || params.bundle !== encodeURIComponent(claims.bundle) && params.bundle !== claims.bundle) return { status: 404, body: { error: "Service asset not found." } };
              if (!claims.projectId) return crossOrigin(yield* integration(() => renderServicePageAsset(claims.service, claims.bundle, file)));
              // A Project's page lives in its own runtime. The path is built here from the claims, and the request goes
              // as the Platform's service-page principal, which holds no permission: only the page files are reachable.
              const response = yield* integration(() => capability.forward({
                ...projectPageRequest({ ...claims, projectId: claims.projectId! }, file),
                query,
                request,
                allowFrontend: false,
              }));
              return crossOrigin(injectIntoPage(response));
            }).pipe(Effect.catchCause((cause) => Effect.succeed(zelavisErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
          },
        ] : []),
        {
          id: "runtime.service-page-asset.read",
          spec: {
            operationId: "getServicePageAsset",
            summary: "Read a page a service ships itself",
            tags: ["runtime"],
            responses: {
              200: { description: "Page asset" },
              404: { description: "No such asset" },
            },
          },
          method: "GET",
          access: { authenticated: true },
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/service-page-assets/:service/:bundle/*path",
          ),
          handler: ({
            params,
          }: {
            params: Record<string, string>;
          })  => present(Effect.gen(function* () {
              const serviceName = params.service?.trim();
              const bundle = params.bundle?.trim();
              const assetPath = params.path?.trim();
              if (!serviceName || !bundle || !assetPath) {
                throw new ZelavisValidationError(
                  "Service name, bundle, and asset path are required.",
                );
              }

              return yield* integration(() => renderServicePageAsset(
                serviceName,
                bundle,
                assetPath,
              ));
            }).pipe(Effect.catchCause((cause) => Effect.succeed(zelavisErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "runtime.services.update",
          spec: {
            operationId: "updateRuntimeService",
            summary: "Install, disable or reorder a registered service",
            tags: ["runtime"],
            responses: {
              200: { description: "Service updated" },
              400: { description: "Invalid update or unmet extension owner" },
              409: { description: "Registry mutation conflicted after bounded retries" },
            },
          },
          method: "PATCH",
          access: { permissions: ["system.services.manage"] },
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/services/:name",
          ),
          handler: ({ body, params, principal }: { body: unknown; params: Record<string, string>; principal?: ZelavisPrincipal }) => present(context.servicePrincipals.exclusive(Effect.gen(function* () {
              const serviceName = params.name?.trim();
              if (!serviceName) {
                throw new ZelavisValidationError("Service name is required.");
              }

              const update = readDashboardServiceRegistryUpdate(body);
              if (update.status === "installed") {
                const current = (yield* integration(() => readResolvedServiceRegistry())).find(entry => entry.service.name === serviceName);
                if (current && isCatalogueListing(current)) {
                  const version = context.listedServiceVersions?.get(serviceName);
                  if (!version || !isExactVersion(version)) throw new ZelavisValidationError("The catalogue must list an exact service version.");
                  // A catalogue advertises identity, not the executable manifest. Acquire through the same
                  // gate as POST, so approval always covers the package that will actually run.
                  const { activation } = yield* installListedVersion(serviceName, version, "install", readBodyObject(body).approvePermissions, principal);
                  return { status: 200, body: { services: yield* integration(() => serializeServiceRegistryForDashboard()), activation } };
                }
              }
              let granted: boolean | undefined;
              const { activation } = yield* completeServiceInstall(serviceName, () => granted, integration(() => runServiceRegistryChange(applyServiceRegistryChange((currentEntries) => present(Effect.gen(function* () {
                const currentRegistry = (yield* integrationValue(readResolvedServiceRegistry(currentEntries)));
                const nextRegistry = createServiceRegistry(
                  currentRegistry.map((entry) =>
                    entry.service.name === serviceName
                      ? {
                          ...entry,
                          ...(update.status ? { status: update.status } : {}),
                          ...(update.source !== undefined
                            ? { source: update.source }
                            : {}),
                          ...(update.order !== undefined
                            ? { order: update.order }
                            : {}),
                        }
                      : entry,
                  ),
                );
                const updatedRegistryEntry = nextRegistry.find(
                  (entry) => entry.service.name === serviceName,
                );
                const updatedStoredEntry = currentEntries.find(
                  (entry) => entry.name === serviceName,
                );

                if (!updatedRegistryEntry && !updatedStoredEntry) {
                  throw new ZelavisValidationError(
                    `Unknown service "${serviceName}".`,
                  );
                }

                if (update.status === "available") requireNoServiceExtenders(serviceName, currentRegistry);

                // An extension does nothing until what it extends is running:
                // the plugin it points at is what discovers it. Installing one
                // on its own would look like it worked and quietly do nothing.
                if (update.status === "installed" && updatedRegistryEntry) {
                  // Composed services as well as installed registry entries. A
                  // system service like `zelavis/auth` never appears in the
                  // registry, so checking only that would refuse every extension
                  // of one — which is most of them.
                  const installedNames = new Set([
                    ...nextRegistry
                      .filter((entry) => entry.status === "installed")
                      .map((entry) => entry.service.name),
                    ...context.getServices().map((service) => service.name),
                    ...presentNativeExtensionOwners(context.capabilities),
                  ]);
                  const missing = serviceExtensionOwners(
                    updatedRegistryEntry.service,
                  ).filter((owner) => !installedNames.has(owner));
                  if (missing.length > 0) {
                    throw new ZelavisValidationError(
                      `"${serviceName}" extends ${missing.join(", ")}, which ${
                        missing.length === 1 ? "is" : "are"
                      } not installed.`,
                    );
                  }
                }

                if (update.status === "installed" && updatedRegistryEntry) {
                  granted = yield* context.servicePrincipals.approve(updatedRegistryEntry.service, readBodyObject(body).approvePermissions, principal);
                }
                if (update.status === "available") yield* context.servicePrincipals.retire(serviceName, principal);

                const base = updatedStoredEntry ?? (updatedRegistryEntry
                  ? serializeServiceRegistryState([updatedRegistryEntry])[0]
                  : undefined);
                const changed = { ...base, name: serviceName, ...update };
                let nextState = updatedStoredEntry
                  ? currentEntries.map((entry) => entry.name === serviceName ? changed : entry)
                  : [...currentEntries, changed];

                // Selecting a frontend is installing it. A runtime has one root,
                // so the frontend it served until now is set aside rather than
                // left to compete for it; no second selection API exists.
                if (
                  context.exclusiveSiteFrontend &&
                  update.status === "installed" &&
                  updatedRegistryEntry &&
                  isSiteFrontendService(updatedRegistryEntry.service)
                ) {
                  for (const other of nextRegistry) {
                    if (
                      other.service.name === serviceName ||
                      other.status !== "installed" ||
                      !isSiteFrontendService(other.service)
                    ) {
                      continue;
                    }
                    const stored = nextState.find((entry) => entry.name === other.service.name);
                    const demoted = {
                      ...(stored ?? serializeServiceRegistryState([other])[0]),
                      name: other.service.name,
                      status: "available" as const,
                    };
                    nextState = stored
                      ? nextState.map((entry) => entry.name === other.service.name ? demoted : entry)
                      : [...nextState, demoted];
                  }
                }
                return nextState;
              })), (entries) => ({
                serviceName,
                action:
                  update.status === "installed"
                    ? "install"
                    : update.status === "available"
                      ? "uninstall"
                      : "update",
                specifier: entries.find((entry) => entry.name === serviceName)?.specifier,
              })))));

              return {
                status: 200,
                body: {
                  services: yield* integration(() => serializeServiceRegistryForDashboard()),
                  activation,
                },
              };
            })).pipe(Effect.catchCause((cause) => Effect.succeed(serviceRegistryError(unwrapFailure(Cause.squash(cause))))))),
        },
        {
          id: "runtime.settings.read",
          spec: {
            operationId: "getRuntimeSettings",
            summary: "Read Platform runtime settings",
            tags: ["runtime"],
            responses: {
              200: { description: "Current settings" },
              400: { description: "Stored settings are invalid" },
            },
          },
          method: "GET",
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/settings",
          ),
          handler: ()  => present(Effect.gen(function* () {
              return {
                status: 200,
                body: yield* integration(() => readDashboardSettings()),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(zelavisErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "runtime.settings.update",
          spec: {
            operationId: "updateRuntimeSettings",
            summary: "Update Platform runtime settings",
            tags: ["runtime"],
            responses: {
              200: { description: "Settings updated" },
              400: { description: "Invalid settings" },
            },
          },
          method: "PATCH",
          access: { permissions: ["system.settings.manage"] },
          path: joinPathParts(
            context.apiPrefix,
            context.apiVersion,
            "runtime/settings",
          ),
          handler: ({ body }: { body: unknown })  => present(Effect.gen(function* () {
              const update = readDashboardSettingsUpdate(body);
              yield* integration(() => settingsStore.write(update));

              return {
                status: 200,
                body: yield* integration(() => readDashboardSettings()),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(zelavisErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        // Served at both `runtime/openapi` and `runtime/openapi.json`. The
        // extensionless path is what a reader tries first, and answering it
        // with a 404 reads as "this Platform publishes no spec".
        ...["runtime/openapi", "runtime/openapi.json"].map((suffix) => ({
          id: `runtime.openapi${suffix.endsWith(".json") ? "" : ".bare"}`,
          spec: {
            operationId: suffix.endsWith(".json")
              ? "getOpenApiDocumentJson"
              : "getOpenApiDocument",
            summary: "Read the OpenAPI document for this installation",
            description:
              "Describes every route this runtime actually serves, including the ones installed services contribute.",
            tags: ["runtime"],
            responses: {
              200: { description: "OpenAPI 3.1 document" },
            },
          },
          method: "GET" as const,
          path: joinPathParts(context.apiPrefix, context.apiVersion, suffix),
          handler: ({ request }: { request: Request }) => {
            const mounted = context.getMountedRoutes?.();
            const resolved =
              mounted ??
              resolveMountedEndpoints(
                context.getServices().map(endpointGroupFromService),
                {
                prefix: joinPathParts(
                  context.rootPath,
                  context.apiPrefix,
                  context.apiVersion,
                ),
                  version: context.apiVersion,
                },
              );
            return {
              status: 200,
              headers: { "content-type": "application/json" },
              body: generateOpenApiSpec(resolved, {
                title: "Zelavis API",
                version: context.apiVersion,
                description:
                  "Auto-generated OpenAPI specification for this Zelavis instance.",
                // Paths are absolute from the host root, so the server is the
                // origin this document was fetched from. Without it a client
                // has to guess where to send the requests it just read about.
                servers: [{ url: new URL(request.url).origin }],
              }),
            };
          },
        })),
        ...(["POST", "GET", "DELETE"] as const).map((mcpMethod) => ({
          id: `runtime.mcp.${mcpMethod.toLowerCase()}`,
          rawRequestBody: true,
          spec: {
            operationId: mcpMethod === "POST" ? "invokeMcpRpc" : `mcpMethod${mcpMethod}`,
            summary:
              mcpMethod === "POST"
                ? "Model Context Protocol (MCP) Streamable HTTP / SSE JSON-RPC endpoint"
                : `Model Context Protocol Streamable HTTP ${mcpMethod} method negotiation`,
            description:
              "Serves the auto-generated Zelavis MCP Server over Streamable HTTP / SSE (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`).",
            tags: ["runtime", "mcp"],
            mcp: { exclude: true },
            responses: (mcpMethod === "POST"
              ? {
                  200: { description: "JSON-RPC 2.0 or SSE stream response" },
                  202: { description: "Notification accepted" },
                }
              : {
                  405: { description: "Method not allowed; send POST JSON-RPC requests" },
                }) as Record<number, { description: string }>,
          },
          method: mcpMethod,
          path: joinPathParts(context.apiPrefix, context.apiVersion, "runtime/mcp"),
          handler: ({ request, principal, platform }: { request: Request; principal?: ZelavisPrincipal; platform?: unknown }) =>
            present(
              Effect.gen(function* () {
                const response = yield* integrationValue(
                  getOrCreateMcpHandler().handle(request, {
                    ...(principal ? { principal } : {}),
                    ...(platform !== undefined ? { platform } : {}),
                  }),
                );
                return {
                  status: response.status,
                  headers: response.headers,
                  body: response.body ?? undefined,
                };
              }),
            ),
        })),
      ];

  const routePrefix = joinPathParts(
    context.apiPrefix,
    context.apiVersion,
    "runtime",
  );

  return {
    createRuntimeConfig: createDashboardRuntimeConfig,
    acquireListedRecipe,
    closeMcp: () => (mcpHandler ? mcpHandler.close() : Promise.resolve()),
    routes: routes.map((route) => ({
      ...route,
      path:
        route.path === routePrefix
          ? "/"
          : route.path.slice(routePrefix.length) || "/",
    })),
  };
}).pipe(Effect.withSpan("resolveRuntimeManagementCore"))); }

/**
 * Resolves the frontend serving this installation's root path.
 *
 * The Platform names no frontend. A caller supplies one — `@zelavis/ui` is the
 * default product choice, a theme from the marketplace is another — and an
 * installation with none is a supported state rather than a broken one: the
 * API is unaffected, and the root path explains itself.
 */
/**
 * Reads the frontend option in its three accepted forms.
 *
 * `frontend` is a factory for the common case, an object when an installation
 * wants to name itself or point at a dev server, and `false` for a Platform
 * that serves nothing at its root.
 */
function readFrontendOptions(
  option: ZelavisFrontendInput | undefined,
): ZelavisFrontendOptions {
  if (option === undefined) return {};
  return typeof option === "function" ? { factory: option } : option;
}

function readFrontendTitle(
  option: ZelavisFrontendInput | undefined,
): string | undefined {
  return readFrontendOptions(option).title;
}

function resolvePlatformFrontend(
  option: ZelavisFrontendInput | undefined,
  context: {
    rootPath: string;
    apiBasePath: string;
    createRuntimeConfig: () => Promise<unknown>;
    fetch: (request: Request) => Promise<Response>;
  },
): Promise<ZelavisPlatformFrontend | undefined> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisPlatformFrontend | undefined, IntegrationFailure> {
  const options = readFrontendOptions(option);
  if (!options.factory) {
    return undefined;
  }

  return (yield* integrationValue(options.factory({
    rootPath: context.rootPath,
    apiBasePath: context.apiBasePath,
    ...(options.title ? { title: options.title } : {}),
    ...(options.subtitle ? { subtitle: options.subtitle } : {}),
    ...(() => {
      const devServerUrl = normalizeExternalUrl(
        options.devServerUrl ?? readOptionalProcessEnv("ZELAVIS_UI_DEV_SERVER"),
      );
      return devServerUrl ? { devServerUrl } : {};
    })(),
    createRuntimeConfig: context.createRuntimeConfig,
    fetch: context.fetch,
  })));
}));
  }

function resolveWorkloadsSubsystem(
  option: ZelavisWorkloadsOptions | undefined,
): Promise<ZelavisEndpointGroup<any> | undefined> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisEndpointGroup<any> | undefined, IntegrationFailure> {
  const workloadsOption = option ?? true;

  if (workloadsOption === false) {
    return undefined;
  }

  return (yield* integrationValue(workloadsEndpointGroup(workloadsOption === true ? {} : workloadsOption)));
}));
  }

/**
 * Projects a Project runtime status onto a Fabric placement state.
 *
 * Deliberately an allow-list: only a running Project is `active`. The previous
 * default-to-active mapping reported `stopping` and `stopped` Projects as
 * active placements, and would have reported any future status the same way.
 * Inventory accuracy matters more as the Gateway comes to rely on authoritative
 * Fabric state for routing.
 */
function placementStateFromRuntimeStatus(
  status: string,
): FabricPlacementState {
  switch (status) {
    case "running":
      return "active";
    case "provisioning":
    case "starting":
      return "preparing";
    case "failed":
    case "stopping":
    case "stopped":
      return "unavailable";
    default:
      return "unavailable";
  }
}

/**
 * The node this host is.
 *
 * The same default the Fabric service uses, read separately because the
 * Project manager needs it before the Fabric is composed — it is composed
 * after the Projects it plans for.
 */
function resolveLocalNodeId(option: ZelavisFabricOptions | undefined): string {
  const fabricOption = option ?? true;
  if (fabricOption === false) return "local";
  const configured = fabricOption === true ? {} : fabricOption;
  return configured.localNode?.id ?? "local";
}

function resolveFabricSubsystem(
  option: ZelavisFabricOptions | undefined,
  context: {
    projects?: ZelavisProjectManager;
    placementAuthority?: ProjectPlacementAuthority;
    runtimeEngine: ZelavisRuntimeEngine;
  },
): ZelavisEndpointGroup<FabricApi> | undefined {
  const fabricOption = option ?? true;
  if (fabricOption === false) {
    return undefined;
  }

  const configured = fabricOption === true ? {} : fabricOption;
  const localNodeId = configured.localNode?.id ?? "local";
  const platformScopeId = configured.authority?.scopeId ?? "local-platform";
  const projectPlacements = (): Promise<
    readonly FabricProjectPlacement[]
  > => present(Effect.gen(function* (): Effect.fn.Return<readonly FabricProjectPlacement[], IntegrationFailure> {
    if (!context.projects) {
      return [];
    }
    const projects = context.projects;

    const listed = yield* integration(() => projects.list());
    return yield* Effect.forEach(
      listed,
      (project) => integrationValue(toPlacement(project)),
      { concurrency: Math.max(1, listed.length) },
    );
  }));
  const toPlacement = (
    project: ZelavisProjectRecord,
  ): Promise<FabricProjectPlacement> => present(Effect.gen(function* (): Effect.fn.Return<FabricProjectPlacement, IntegrationFailure> {
    const committed = (yield* integrationValue(context.placementAuthority?.current(project.id)));
    const active = committed?.state === "active" && committed.leaseExpiresAt > Date.now();
    const nodeId = committed?.nodeId ?? project.placement?.nodeId ?? localNodeId;
    return {
    identity: {
      scopeId: platformScopeId,
      workloadId: project.id,
      type: "project" as const,
    },
    projectKind: project.kind,
    // The node it is actually on. A Project the planner placed elsewhere is
    // recorded as such by the Project manager, and reporting it as local here
    // would have the Fabric's own inventory contradict its placement decision.
    runtimeNodeId: nodeId,
    ...(project.capabilities.managedDatabase
      ? { databaseNodeId: nodeId }
      : {}),
    generation: committed?.epoch ?? 0,
    state: active ? placementStateFromRuntimeStatus(project.runtime.status) : "unavailable",
    runtimeStatus: project.runtime.status,
    };
  }));
  const projectPlacement = (
    projectId: string,
  ): Promise<FabricProjectPlacement | undefined> => present(Effect.gen(function* (): Effect.fn.Return<FabricProjectPlacement | undefined, IntegrationFailure> {
    // A view: routing asks for placement on every request, and must not wait out a live update.
    const project = (yield* integrationValue(context.projects?.view(projectId)));
    return project ? (yield* integrationValue(toPlacement(project))) : undefined;
  }));

  return createFabricEndpointGroup({
    ...configured,
    localNode:
      configured.localNode ??
      {
        id: localNodeId,
        status: "ready",
        roles: ["gateway", "control", "worker"],
        runtimeEngine: context.runtimeEngine,
        runtimeDriver: context.projects?.runtime.driver ?? "local",
      },
    inventory: {
      ...configured.inventory,
      projectPlacements:
        configured.inventory?.projectPlacements ?? projectPlacements,
      ...(configured.inventory?.projectPlacement
        ? { projectPlacement: configured.inventory.projectPlacement }
        : configured.inventory?.projectPlacements
          ? {}
          : { projectPlacement }),
    },
  });
}

function hostOperationErrorResponse(error: unknown) {
  if (error instanceof ZelavisHostPackageProvisioningError) return { status: 502, body: { error: error.message, code: "HOST_PACKAGES_FAILED", operationId: error.operationId } };
  if (error instanceof ZelavisHostOperationRateLimitedError) {
    return {
      status: 429,
      headers: { "retry-after": String(error.retryAfterSeconds) },
      body: { error: error.message, retryAfterSeconds: error.retryAfterSeconds },
    };
  }
  if (error instanceof ZelavisHostOperationForbiddenError) {
    return { status: error.status, body: { error: error.message } };
  }
  if (error instanceof ZelavisHostOperationNotFoundError) {
    return { status: 404, body: { error: error.message } };
  }
  if (error instanceof ZelavisHostOperationValidationError) {
    return { status: 400, body: { error: error.message } };
  }
  return createJsonErrorResponse(502, error);
}

/**
 * Host operations: catalog, request, status. Authentication is
 * the route requirement; the permission comes from each operation's installed
 * manifest and is checked by the broker for the requested scope.
 */
function hostOperationRoutes(
  broker: ZelavisHostOperationBroker | undefined,
): ZelavisServerRoute<any>[] {
  const unavailable = () => ({
    status: 503,
    body: { error: "Host operations require a supervised Agent with installed operations." },
  });
  type Context = {
    principal?: HostOperationPrincipal;
    body?: unknown;
    params: Record<string, string>;
    query: URLSearchParams;
  };
  return [
    {
      id: "runtime.host-operations.catalog",
      spec: {
        operationId: "listHostOperations",
        summary: "Host operations the caller may request",
        tags: ["host-operations"],
        responses: { 200: { description: "Requestable operations" } },
      },
      method: "GET",
      path: "/host-operations",
      access: { authenticated: true },
      handler: ({ principal }: Context)  => present(Effect.gen(function* () {
        if (!broker) return unavailable();
 return yield* Effect.gen(function* () {
          return { status: 200, body: { operations: yield* integration(() => broker.catalog(principal)) } };
        }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
          return hostOperationErrorResponse(error);
        })));
})),
    },
    {
      id: "runtime.host-operations.submit",
      spec: {
        operationId: "submitHostOperation",
        summary: "Request a host operation",
        tags: ["host-operations"],
        responses: {
          202: { description: "Accepted by the Agent" },
          400: { description: "Invalid request" },
          403: { description: "Missing the operation's permission" },
          404: { description: "Not installed or not requestable" },
        },
      },
      method: "POST",
      path: "/host-operations",
      access: { authenticated: true },
      handler: ({ principal, body }: Context)  => present(Effect.gen(function* () {
        if (!broker) return unavailable();
 return yield* Effect.gen(function* () {
          const input = (body && typeof body === "object" && !Array.isArray(body)
            ? body
            : {}) as Record<string, unknown>;
          const args = input.arguments;
          if (
            args !== undefined &&
            (!args || typeof args !== "object" || Array.isArray(args) ||
              Object.values(args).some((value) => typeof value !== "string"))
          ) {
            throw new ZelavisHostOperationValidationError("arguments must be an object of strings.");
          }
          const operation = yield* integration(() => broker.submit({
            operation: typeof input.operation === "string" ? input.operation : "",
            ...(typeof input.version === "string" ? { version: input.version } : {}),
            ...(typeof input.projectId === "string" ? { projectId: input.projectId } : {}),
            ...(args ? { arguments: args as Record<string, string> } : {}),
            ...(typeof input.deadlineMs === "number" ? { deadlineMs: input.deadlineMs } : {}),
          }, principal));
          return { status: 202, body: { operation } };
        }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
          return hostOperationErrorResponse(error);
        })));
})),
    },
    {
      id: "runtime.host-operations.audit",
      spec: {
        operationId: "listHostOperationAudit",
        summary: "Host operation issuance records (never argument values)",
        tags: ["host-operations"],
        responses: { 200: { description: "Records, newest first" }, 403: { description: "Missing audit permission" } },
      },
      method: "GET",
      path: "/host-operations/audit",
      access: { authenticated: true },
      handler: ({ principal, query }: Context)  => present(Effect.gen(function* () {
        if (!broker) return unavailable();
 return yield* Effect.gen(function* () {
          const limit = query.get("limit");
          const projectId = query.get("projectId");
          return {
            status: 200,
            body: {
              records: yield* integration(() => broker.audit({
                ...(projectId ? { projectId } : {}),
                ...(limit !== null ? { limit: Number(limit) } : {}),
              }, principal)),
            },
          };
        }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
          return hostOperationErrorResponse(error);
        })));
})),
    },
    {
      id: "runtime.host-operations.get",
      spec: {
        operationId: "getHostOperation",
        summary: "Read a requested host operation",
        tags: ["host-operations"],
        responses: { 200: { description: "Operation" }, 404: { description: "Not found" } },
      },
      method: "GET",
      path: "/host-operations/:operationId",
      access: { authenticated: true },
      handler: ({ principal, params }: Context)  => present(Effect.gen(function* () {
        if (!broker) return unavailable();
 return yield* Effect.gen(function* () {
          return { status: 200, body: { operation: yield* integration(() => broker.get(params.operationId ?? "", principal)) } };
        }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
          return hostOperationErrorResponse(error);
        })));
})),
    },
  ];
}

function remoteEnvironmentRoutes(
  environment: ZelavisRemoteEnvironment | undefined,
  database?: DatabaseRuntimeApi,
): ZelavisServerRoute<any>[] {
  const unavailable = () => ({
    status: 503,
    body: { error: "Remote environment execution is unavailable." },
  });
  const principalTenant = (principal: NonNullable<ZelavisServerExecutionContext["principal"]>) => {
    const claimed = principal.metadata?.tenantId;
    return typeof claimed === "string" && claimed.trim() ? claimed : principal.id;
  };
  const ensureCollection = (tenantId: string, name: string): Promise<void> => present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
    if (!database) return;
    const tenant = database.forTenant(tenantId);
    if (yield* integration(() => tenant.documents.collectionExists(name))) return;
    yield* integration(() => tenant.documents.createCollection({ name, surface: "database" })).pipe(
      Effect.catchIf((failure) => unwrapFailure(failure) instanceof CollectionExists, () => Effect.void),
    );
  }));
  const readSession = (tenantId: string, sessionId: string) => present(Effect.gen(function* () {
    if (!database) return undefined;
    return (yield* integrationValue(database.forTenant(tenantId).documents.findById({ collection: "zelavis_agent_sessions", id: sessionId })));
  }));
  const readProcess = (tenantId: string, processId: string) => present(Effect.gen(function* () {
    if (!database) return undefined;
    return (yield* integrationValue(database.forTenant(tenantId).documents.findById({ collection: "zelavis_agent_processes", id: processId })));
  }));
  const readUsage = (tenantId: string, usageId: string) => present(Effect.gen(function* () {
    if (!database) return undefined;
    return (yield* integrationValue(database.forTenant(tenantId).documents.findById({ collection: "zelavis_agent_usage", id: usageId })));
  }));
  const sessionFromRecord = (record: NonNullable<Awaited<ReturnType<typeof readSession>>>): ZelavisEnvironmentSession => {
    const data = record.data as Record<string, unknown>;
    return {
      id: record.id,
      version: record.version,
      status: data.status === "closed" ? "closed" as const : "active" as const,
      createdAt: typeof data.createdAt === "string" ? data.createdAt : "",
      ...(typeof data.closedAt === "string" ? { closedAt: data.closedAt } : {}),
      ...(data.scope && typeof data.scope === "object" ? { scope: data.scope } : {}),
      ...(data.metadata && typeof data.metadata === "object" ? { metadata: data.metadata } : {}),
    } as ZelavisEnvironmentSession;
  };
  const processFromRecord = (record: NonNullable<Awaited<ReturnType<typeof readProcess>>>): ZelavisEnvironmentProcess => {
    const data = record.data as Record<string, unknown>;
    const status = data.status === "starting" || data.status === "running" || data.status === "exited" || data.status === "failed"
      ? data.status
      : "failed";
    return {
      id: record.id,
      sessionId: String(data.sessionId ?? ""),
      status,
      ...(typeof data.startedAt === "string" && data.startedAt ? { startedAt: data.startedAt } : {}),
      ...(typeof data.exitCode === "number" ? { exitCode: data.exitCode } : {}),
    };
  };
  const processData = (process: ZelavisEnvironmentProcess): JsonObject => ({
    processId: process.id,
    sessionId: process.sessionId,
    status: process.status,
    startedAt: process.startedAt ?? "",
    exitCode: process.exitCode ?? null,
  });
  const usageFromRecord = (
    record: NonNullable<Awaited<ReturnType<typeof readUsage>>>,
  ): ZelavisEnvironmentUsageRecord => ({
    id: record.id,
    version: record.version,
    ...(record.data as unknown as Omit<ZelavisEnvironmentUsageRecord, "id" | "version">),
  });
  const reconcilePersistedProcesses = (tenantId: string, sessionId: string): Promise<void> => present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
    if (!database || !environment?.listProcesses) return;
    const listProcesses = environment.listProcesses;
    const attached = (yield* integration(() => listProcesses(sessionId)))
      .filter((process) => process.sessionId === sessionId);
    const documents = database.forTenant(tenantId).documents;
    const collectionExists = yield* integration(() => documents.collectionExists("zelavis_agent_processes"));
    const persisted = collectionExists
      ? yield* integration(() => documents.findMany({
          collection: "zelavis_agent_processes",
          where: [{ path: "sessionId", value: sessionId }],
        }))
      : [];
    if (!collectionExists && attached.length > 0) {
      yield* integrationValue(ensureCollection(tenantId, "zelavis_agent_processes"));
    }

    const persistedById = new Map(persisted.map((record) => [record.id, record]));
    const attachedById = new Map(attached.map((process) => [process.id, process]));
    for (const process of attached) {
      const record = persistedById.get(process.id);
      if (!record) {
        yield* integration(() => documents.insert({
          collection: "zelavis_agent_processes",
          id: process.id,
          data: processData(process),
        })).pipe(
          Effect.catchIf((failure) => unwrapFailure(failure) instanceof DocumentConflict, () => Effect.void),
        );
        continue;
      }
      const current = processFromRecord(record);
      if (
        current.status !== process.status
        || current.startedAt !== process.startedAt
        || current.exitCode !== process.exitCode
      ) {
        yield* integration(() => documents.update({
          collection: "zelavis_agent_processes",
          id: process.id,
          data: processData(process),
          mode: "merge",
        }));
      }
    }

    for (const record of persisted) {
      if (attachedById.has(record.id)) continue;
      const process = processFromRecord(record);
      if (process.status !== "starting" && process.status !== "running") continue;
      yield* integration(() => documents.update({
        collection: "zelavis_agent_processes",
        id: record.id,
        data: { status: "failed", exitCode: null },
        mode: "merge",
      }));
    }
  }));
  const resumePersistedSession = (
    tenantId: string,
    record: NonNullable<Awaited<ReturnType<typeof readSession>>>,
  ) => present(Effect.gen(function* () {
    const session = sessionFromRecord(record);
    const resumed = environment?.resumeSession ? (yield* integrationValue(environment.resumeSession(session))) : session;
    if (session.status === "active") (yield* integrationValue(reconcilePersistedProcesses(tenantId, session.id)));
    return resumed;
  }));
  return [
    {
      id: "runtime.environment.identity",
      method: "GET",
      path: "/environment",
      access: { authenticated: true },
      spec: { operationId: "getEnvironment", summary: "Read remote environment identity", tags: ["environment"] },
      handler: () => present(Effect.gen(function* () {
    return environment
        ? { status: 200, body: { environment: typeof environment.identity === "function" ? (yield* integrationValue(environment.identity())) : environment.identity } }
        : unavailable();
  })),
    },
    {
      id: "runtime.environment.health",
      method: "GET",
      path: "/environment/health",
      access: { authenticated: true },
      spec: { operationId: "getEnvironmentHealth", summary: "Read remote environment health", tags: ["environment"] },
      handler: () => present(Effect.gen(function* () {
    return environment
        ? { status: 200, body: (yield* integrationValue(environment.health())) }
        : unavailable();
  })),
    },
    {
      id: "runtime.environment.sessions.create",
      method: "POST",
      path: "/environment/sessions",
      access: { authenticated: true },
      spec: { operationId: "createEnvironmentSession", summary: "Create an agent session", tags: ["environment"] },
      handler: ({ body, principal }) => { return presentProtocol(Effect.gen(function* () {
        if (!environment) return (yield* integrationValue(unavailable()));
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        const input = body && typeof body === "object" && !Array.isArray(body)
          ? body as Record<string, unknown>
          : {};
        const scope = input.scope && typeof input.scope === "object" && !Array.isArray(input.scope)
          ? input.scope as Record<string, unknown>
          : undefined;
        const tenantId = principalTenant(principal);
        if (
          typeof scope?.tenantId !== "string" || !scope.tenantId.trim()
          || scope.tenantId !== tenantId
          || typeof scope.projectId !== "string" || !scope.projectId.trim()
          || typeof scope.laneId !== "string" || !scope.laneId.trim()
        ) {
          return { status: 403, body: { error: "Session scope must match the authenticated tenant and include project and lane ids." } };
        }
        const session = (yield* integrationValue(environment.createSession({
          scope: {
            tenantId,
            projectId: scope.projectId,
            laneId: scope.laneId,
          },
          metadata: input.metadata as Readonly<Record<string, unknown>> | undefined,
        })));
        if (database) {
          try {
            unwrapIntegrationResult(yield* Effect.result(integrationValue(ensureCollection(tenantId, "zelavis_agent_sessions"))));
            unwrapIntegrationResult(yield* Effect.result(integrationValue(database.forTenant(tenantId).documents.insert({
              collection: "zelavis_agent_sessions",
              id: session.id,
              data: {
                sessionId: session.id,
                status: session.status,
                createdAt: session.createdAt,
                scope: { tenantId, projectId: scope.projectId, laneId: scope.laneId },
                metadata: (input.metadata ?? {}) as JsonObject,
              },
            }))));
          } catch (error) {
            // Provider and tenant storage are deliberately different systems,
            // so no database transaction can cover both. Compensate a failed
            // projection write instead of leaving an unowned live session.
            try {
              unwrapIntegrationResult(yield* Effect.result(integrationValue(environment.closeSession?.(session.id))));
            } catch {
              // Keep the persistence failure as the request's primary error.
              // A provider that cannot clean up is handled by reconciliation.
              console.warn("Provider session cleanup failed after a persistence error; reconciliation is required.");
            }
            throw error;
          }
        }
        return { status: 201, body: { session } };
      }).pipe(Effect.withSpan("remoteEnvironmentRoutes/handler/callback"))); },
    },
    {
      id: "runtime.environment.sessions.update",
      method: "PATCH",
      path: "/environment/sessions/:sessionId",
      access: { authenticated: true },
      spec: { operationId: "updateEnvironmentSession", summary: "Update an agent session projection", tags: ["environment"] },
      handler: ({ params, body, principal })  => present(Effect.gen(function* () {
        if (!environment) return unavailable();
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        if (!database) return { status: 503, body: { error: "Environment session persistence is unavailable." } };
        const tenantId = principalTenant(principal);
        const sessionId = params.sessionId ?? "";
        const current = yield* integration(() => readSession(tenantId, sessionId));
        if (!current) return { status: 404, body: { error: "Environment session was not found." } };
        if (current.data.status === "closed") {
          return { status: 409, body: { error: "Environment session is closed." } };
        }
        const input = body && typeof body === "object" && !Array.isArray(body)
          ? body as Record<string, unknown>
          : {};
        if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 0) {
          return { status: 400, body: { error: "expectedVersion must be a non-negative integer." } };
        }
        if (!input.metadata || typeof input.metadata !== "object" || Array.isArray(input.metadata)) {
          return { status: 400, body: { error: "Session metadata must be an object." } };
        }
 return yield* Effect.gen(function* () {
          const updated = yield* integration(() => database.forTenant(tenantId).documents.update({
            collection: "zelavis_agent_sessions",
            id: sessionId,
            data: { metadata: input.metadata as JsonObject },
            mode: "merge",
            expectedVersion: Number(input.expectedVersion),
          }));
          return { status: 200, body: { session: sessionFromRecord(updated) } };
        }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
          if (error instanceof DocumentConflict) {
            return { status: 409, body: { error: "Environment session changed concurrently." } };
          }
          throw error;
        })));
})),
    },
    {
      id: "runtime.environment.sessions.get",
      method: "GET",
      path: "/environment/sessions/:sessionId",
      access: { authenticated: true },
      spec: { operationId: "getEnvironmentSession", summary: "Read an agent session", tags: ["environment"] },
      handler: ({ params, principal }) => present(Effect.gen(function* () {
        if (!environment) return (yield* integrationValue(unavailable()));
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        if (!database) return { status: 503, body: { error: "Environment session persistence is unavailable." } };
        const session = (yield* integrationValue(readSession(principalTenant(principal), params.sessionId ?? "")));
        if (!session) return { status: 404, body: { error: "Environment session was not found." } };
        const resumed = (yield* integrationValue(resumePersistedSession(principalTenant(principal), session)));
        return { status: 200, body: { session: resumed } };
      })),
    },
    {
      id: "runtime.environment.sessions.usage.record",
      method: "POST",
      path: "/environment/sessions/:sessionId/usage",
      access: { authenticated: true },
      spec: { operationId: "recordEnvironmentSessionUsage", summary: "Record usage for an agent run", tags: ["environment"] },
      handler: ({ params, body, principal }) => present(Effect.gen(function* () {
        if (!environment) return yield* integrationValue(unavailable());
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        if (!database) return { status: 503, body: { error: "Environment usage persistence is unavailable." } };
        const tenantId = principalTenant(principal);
        const sessionId = params.sessionId ?? "";
        const session = yield* integrationValue(readSession(tenantId, sessionId));
        if (!session) return { status: 404, body: { error: "Environment session was not found." } };
        const input = body && typeof body === "object" && !Array.isArray(body)
          ? body as Record<string, unknown>
          : {};
        if (typeof input.runId !== "string" || !input.runId.trim() || input.runId.length > 256) {
          return { status: 400, body: { error: "Usage runId must be a non-empty string of at most 256 characters." } };
        }
        if (input.source !== "provider" && input.source !== "estimated") {
          return { status: 400, body: { error: "Usage source must be provider or estimated." } };
        }
        const counterNames = [
          "contextTokens",
          "contextLimit",
          "inputTokens",
          "outputTokens",
          "cacheReadTokens",
          "cacheWriteTokens",
        ] as const;
        for (const name of counterNames) {
          const value = input[name];
          if (value !== undefined && (!Number.isSafeInteger(value) || Number(value) < 0)) {
            return { status: 400, body: { error: `Usage ${name} must be a non-negative safe integer.` } };
          }
        }
        if (
          input.premiumRequests !== undefined
          && (typeof input.premiumRequests !== "number" || !Number.isFinite(input.premiumRequests) || input.premiumRequests < 0)
        ) {
          return { status: 400, body: { error: "Usage premiumRequests must be a non-negative finite number." } };
        }
        if (input.model !== undefined && (typeof input.model !== "string" || !input.model.trim() || input.model.length > 256)) {
          return { status: 400, body: { error: "Usage model must be a non-empty string of at most 256 characters." } };
        }
        if (![...counterNames, "premiumRequests", "model"].some((name) => input[name] !== undefined)) {
          return { status: 400, body: { error: "Usage must include at least one metric or model." } };
        }
        const sessionScope = session.data.scope;
        if (!sessionScope || typeof sessionScope !== "object" || Array.isArray(sessionScope)) {
          return { status: 409, body: { error: "Environment session has no durable scope." } };
        }
        const projectId = (sessionScope as Record<string, unknown>).projectId;
        const laneId = (sessionScope as Record<string, unknown>).laneId;
        if (typeof projectId !== "string" || typeof laneId !== "string") {
          return { status: 409, body: { error: "Environment session has no durable project and lane scope." } };
        }
        const usageId = JSON.stringify([sessionId, input.runId]);
        const metrics = Object.fromEntries(
          [...counterNames, "premiumRequests", "model"]
            .filter((name) => input[name] !== undefined)
            .map((name) => [name, input[name]]),
        ) as JsonObject;
        const usageData: JsonObject = {
          sessionId,
          projectId,
          laneId,
          runId: input.runId,
          source: input.source,
          recordedAt: new Date().toISOString(),
          ...metrics,
        };
        yield* integrationValue(ensureCollection(tenantId, "zelavis_agent_usage"));
        const documents = database.forTenant(tenantId).documents;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const current = yield* integrationValue(readUsage(tenantId, usageId));
          const outcome = yield* integration(() => current
            ? documents.update({
                collection: "zelavis_agent_usage",
                id: usageId,
                data: usageData,
                mode: "merge",
                expectedVersion: current.version,
              })
            : documents.insert({
                collection: "zelavis_agent_usage",
                id: usageId,
                data: usageData,
              })).pipe(
            Effect.map((stored) => ({ stored })),
            Effect.catch((failure) => {
              if (!(unwrapFailure(failure) instanceof DocumentConflict) || attempt === 2) return Effect.fail(failure);
              return Effect.succeed(undefined);
            }),
          );
          if (outcome) {
            return { status: current ? 200 : 201, body: { usage: usageFromRecord(outcome.stored) } };
          }
        }
        throw new Error("Environment usage persistence retry exhausted.");
      })),
    },
    {
      id: "runtime.environment.sessions.close",
      method: "DELETE",
      path: "/environment/sessions/:sessionId",
      access: { authenticated: true },
      spec: { operationId: "closeEnvironmentSession", summary: "Close an agent session", tags: ["environment"] },
      handler: ({ params, principal }) => present(Effect.gen(function* () {
        if (!environment) return (yield* integrationValue(unavailable()));
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        const tenantId = principalTenant(principal);
        const sessionId = params.sessionId ?? "";
        const session = (yield* integrationValue(readSession(tenantId, sessionId)));
        if (database && !session) return { status: 404, body: { error: "Environment session was not found." } };
        if (session) (yield* integrationValue(resumePersistedSession(tenantId, session)));
        if (environment.closeSession) (yield* integrationValue(environment.closeSession(sessionId)));
        if (database && session) {
          (yield* integrationValue(database.forTenant(tenantId).documents.update({
            collection: "zelavis_agent_sessions",
            id: sessionId,
            data: { status: "closed", closedAt: new Date().toISOString() },
            mode: "merge",
          })));
        }
        return { status: 200, body: { closed: true } };
      })),
    },
    {
      id: "runtime.environment.sessions.events",
      method: "GET",
      path: "/environment/sessions/:sessionId/events",
      access: { authenticated: true },
      spec: { operationId: "readEnvironmentSessionEvents", summary: "Replay agent process events", tags: ["environment"] },
      handler: ({ params, principal, request }) => present(Effect.gen(function* () {
        if (!environment) return (yield* integrationValue(unavailable()));
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        if (!environment.readEvents) return { status: 503, body: { error: "Environment event replay is unavailable." } };
        if (!database) return { status: 503, body: { error: "Environment session persistence is unavailable." } };
        const sessionId = params.sessionId ?? "";
        const session = (yield* integrationValue(readSession(principalTenant(principal), sessionId)));
        if (!session) return { status: 404, body: { error: "Environment session was not found." } };
        (yield* integrationValue(resumePersistedSession(principalTenant(principal), session)));
        const search = new URL(request.url).searchParams;
        const after = search.get("after") ?? undefined;
        const rawLimit = search.get("limit");
        const limit = rawLimit === null ? undefined : Number(rawLimit);
        if (after !== undefined && after.length > 512) {
          return { status: 400, body: { error: "Environment event cursor is too long." } };
        }
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) {
          return { status: 400, body: { error: "Environment event limit must be an integer from 1 to 1000." } };
        }
        const options: ZelavisEnvironmentEventReadOptions = {
          ...(after === undefined ? {} : { after }),
          ...(limit === undefined ? {} : { limit }),
        };
        return { status: 200, body: (yield* integrationValue(environment.readEvents(sessionId, options))) };
      })),
    },
    {
      id: "runtime.environment.processes.start",
      method: "POST",
      path: "/environment/sessions/:sessionId/processes",
      access: { authenticated: true },
      spec: { operationId: "startEnvironmentProcess", summary: "Start a process in an agent session", tags: ["environment"] },
      handler: ({ params, body, principal }) => { return presentProtocol(Effect.gen(function* () {
        if (!environment) return (yield* integrationValue(unavailable()));
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        const session = (yield* integrationValue(readSession(principalTenant(principal), params.sessionId ?? "")));
        if (database && !session) return { status: 404, body: { error: "Environment session was not found." } };
        if (database && session?.data.status === "closed") {
          return { status: 409, body: { error: "Environment session is closed." } };
        }
        if (session) (yield* integrationValue(resumePersistedSession(principalTenant(principal), session)));
        const input = body && typeof body === "object" && !Array.isArray(body)
          ? body as Record<string, unknown>
          : {};
        if (typeof input.command !== "string" || !input.command.trim()) {
          return { status: 400, body: { error: "Process command is required." } };
        }
        if (typeof input.cwd !== "string" || !input.cwd.trim()) {
          return { status: 400, body: { error: "Process cwd is required." } };
        }
        if (input.args !== undefined && (!Array.isArray(input.args) || input.args.some((value) => typeof value !== "string"))) {
          return { status: 400, body: { error: "Process args must be an array of strings." } };
        }
        if (
          input.env !== undefined
          && (
            !input.env || typeof input.env !== "object" || Array.isArray(input.env)
            || Object.values(input.env).some((value) => typeof value !== "string")
          )
        ) {
          return { status: 400, body: { error: "Process env must contain only string values." } };
        }
        const process = (yield* integrationValue(environment.startProcess(
          params.sessionId ?? "",
          input as unknown as ZelavisEnvironmentProcessInput,
        )));
        if (database) {
          const tenantId = principalTenant(principal);
          try {
            unwrapIntegrationResult(yield* Effect.result(integrationValue(ensureCollection(tenantId, "zelavis_agent_processes"))));
            unwrapIntegrationResult(yield* Effect.result(integrationValue(database.forTenant(tenantId).documents.insert({
              collection: "zelavis_agent_processes",
              id: process.id,
              data: {
                processId: process.id,
                sessionId: process.sessionId,
                status: process.status,
                startedAt: process.startedAt ?? "",
                exitCode: process.exitCode ?? null,
              },
            }))));
          } catch (error) {
            // Starting a provider process and writing its tenant projection
            // cannot be atomic. Terminate on a failed write so the provider
            // does not keep work the control plane cannot subsequently own.
            try {
              unwrapIntegrationResult(yield* Effect.result(integrationValue(environment.operateProcess(process.id, { type: "terminate" }))));
            } catch {
              // Reconciliation remains responsible if termination also fails.
              console.warn("Provider process termination failed after a persistence error; reconciliation is required.");
            }
            throw error;
          }
        }
        return { status: 201, body: { process } };
      }).pipe(Effect.withSpan("remoteEnvironmentRoutes/handler/callback"))); },
    },
    {
      id: "runtime.environment.processes.get",
      method: "GET",
      path: "/environment/processes/:processId",
      access: { authenticated: true },
      spec: { operationId: "getEnvironmentProcess", summary: "Read an agent process", tags: ["environment"] },
      handler: ({ params, principal }) => present(Effect.gen(function* () {
        if (!environment) return (yield* integrationValue(unavailable()));
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        if (!database) return { status: 503, body: { error: "Environment process persistence is unavailable." } };
        const process = (yield* integrationValue(readProcess(principalTenant(principal), params.processId ?? "")));
        return process
          ? { status: 200, body: { process: processFromRecord(process) } }
          : { status: 404, body: { error: "Environment process was not found." } };
      })),
    },
    {
      id: "runtime.environment.processes.operate",
      method: "POST",
      path: "/environment/processes/:processId/operations",
      access: { authenticated: true },
      spec: { operationId: "operateEnvironmentProcess", summary: "Send an operation to an agent process", tags: ["environment"] },
      handler: ({ params, body, principal }) => present(Effect.gen(function* () {
        if (!environment) return (yield* integrationValue(unavailable()));
        if (!principal) return { status: 401, body: { error: "Authentication required" } };
        const tenantId = principalTenant(principal);
        const processRecord = (yield* integrationValue(readProcess(tenantId, params.processId ?? "")));
        if (database && !processRecord) return { status: 404, body: { error: "Environment process was not found." } };
        if (processRecord && database) {
          const session = (yield* integrationValue(readSession(tenantId, String(processRecord.data.sessionId ?? ""))));
          if (session) (yield* integrationValue(resumePersistedSession(tenantId, session)));
        }
        const operation = body && typeof body === "object" && !Array.isArray(body)
          ? body as Record<string, unknown>
          : {};
        const operationType = operation.type;
        if (operationType !== "stdin" && operationType !== "signal" && operationType !== "terminate") {
          return { status: 400, body: { error: "Process operation type must be stdin, signal, or terminate." } };
        }
        if ((operationType === "stdin" || operationType === "signal") && typeof operation.data !== "string") {
          return { status: 400, body: { error: `Process ${operationType} requires string data.` } };
        }
        const operationInput: ZelavisEnvironmentOperationInput = {
          type: operationType,
          ...(typeof operation.data === "string" ? { data: operation.data } : {}),
        };
        const result = (yield* integrationValue(environment.operateProcess(
          params.processId ?? "",
          operationInput,
        )));
        if (database && processRecord) {
          (yield* integrationValue(database.forTenant(tenantId).documents.update({
            collection: "zelavis_agent_processes",
            id: params.processId ?? "",
            data: {
              status: result.process.status,
              exitCode: result.process.exitCode ?? null,
            },
            mode: "merge",
          })));
        }
        return { status: 202, body: { result } };
      })),
    },
  ];
}

function resolvePlatformEndpointGroup(
  readProjectRecipes: () => Promise<readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[]>,
  projects?: ZelavisProjectManager,
  fabric?: FabricApi,
  systemStore?: ZelavisSystemStore,
  isolation?: ZelavisIsolationManager,
  agentOperations?: ZelavisAgentOperationReader,
  hostOperations?: ZelavisHostOperationBroker,
  edge?: ZelavisEdgeManager,
  runtimeManagementRoutes: readonly ZelavisServerRoute<any>[] = [],
  assistantOption?: false | ZelavisAssistantResponder | AssistantModelOption,
  edgeRoutes?: ZelavisEdgeRouteStore,
  edgeCertificates?: ZelavisCertificateController,
  remoteEnvironment?: ZelavisRemoteEnvironment,
  database?: DatabaseRuntimeApi,
  cloudCapacity?: CloudCapacityController,
  projectInstallHost?: () => Promise<ZelavisProjectInstallHost>,
  appShards?: { readonly authority: AppShardPlacementAuthority; readonly allocations: AppShardAllocationStore; readonly activation: AppShardActivation },
  projectDomains?: ProjectDomainController,
  edgeDns?: EdgeDnsController,
  registrar?: RegistrarController,
  platformLog?: PlatformLog,
  diagnostics?: ZelavisDiagnosticsControl,
  telemetry?: ZelavisTelemetryControl,
  projectDns?: ProjectDnsController,
): Promise<ZelavisEndpointGroup<any>> {
  return present(Effect.gen(function* () {
  // The Assistant reaches a Project through the same forwarder as the Gateway,
  // carrying only the database read authority the caller already holds.
  const assistantProjectReader = createAssistantProjectReader(
    createProjectForwarder({
      projects,
      fabric,
      unavailableProjectsResponse,
      projectErrorResponse,
    }),
  );
  const assistantApprovals = systemStore
    ? createAssistantApprovalStore(systemStore)
    : undefined;
  const assistantToolbox = systemStore
    ? createAssistantToolbox({
        tools: [
          ...createProjectReadTools(() => projects),
          createPlatformStatusTool(() => projects),
          ...createServerReadTools({
            platformLog: () => platformLog,
            diagnostics: () => diagnostics,
          }),
          ...createProjectDatabaseTools(assistantProjectReader),
          ...createProjectLifecycleTools(() => projects),
        ],
        audit: createAssistantToolAudit(systemStore),
        approvals: assistantApprovals!,
      })
    : undefined;
  // An explicit responder or model in code wins. Otherwise the model is
  // whatever the environment or an owner configured, decided per message.
  const assistantProvider = systemStore && assistantOption === undefined
    ? createAssistantProviderConfig({
        store: systemStore,
        masterSecret: yield* integration(() => loadPlatformMasterSecret(systemStore!)),
      })
    : undefined;
  const assistantResponder = !assistantOption
    ? assistantProvider
      ? createConfiguredAssistantResponder({
          provider: assistantProvider,
          ...(assistantToolbox ? { toolbox: assistantToolbox } : {}),
        })
      : undefined
    : isAssistantModelOption(assistantOption)
      ? createModelAssistantResponder({
          model: assistantOption.model,
          ...(assistantOption.system ? { system: assistantOption.system } : {}),
          ...(assistantOption.maxSteps ? { maxSteps: assistantOption.maxSteps } : {}),
          ...(assistantToolbox ? { toolbox: assistantToolbox } : {}),
        })
      : assistantOption;
  const assistantAudit = systemStore ? createAssistantAuditReader(systemStore) : undefined;
  if (assistantAudit && systemStore && !auditPrunedStores.has(systemStore)) {
    auditPrunedStores.add(systemStore);
    // Retention: expired records are removed at start and then every few hours,
    // a bounded batch at a time so a large backlog never stalls the runtime.
    void assistantAudit.prune().catch(() => undefined);
    setInterval(() => void assistantAudit.prune().catch(() => undefined), 6 * 60 * 60_000).unref?.();
  }
  const assistantTurns = createAssistantTurnLimiter();
  const assistantSpend = systemStore ? createAssistantSpendController({ store: systemStore }) : undefined;
  const tooManyAssistantTurns = (retryAfterSeconds: number, reason?: string): ZelavisRouteResponse => ({
    status: 429,
    headers: { "retry-after": String(retryAfterSeconds) },
    body: { error: reason ?? "You are sending messages too quickly. Try again shortly." },
  });
  const assistant =
    systemStore && assistantOption !== false
      ? createAssistantManager({
          store: systemStore,
          ...(assistantResponder ? { responder: assistantResponder } : {}),
        })
      : undefined;

  function assistantErrorResponse(error: unknown) {
    const status =
      error instanceof ZelavisAssistantNotFoundError
        ? 404
        : error instanceof ZelavisAssistantValidationError
          ? 400
          : 500;
    return createJsonErrorResponse(status, error);
  }

  /**
   * A Project thread is only as reachable as the Project. `assistant.use`
   * says the caller may chat; it says nothing about which Projects, so the
   * Project's own view permission is checked on every touch, not only creation.
   */
  function assistantProjectDenied(
    principal: ZelavisPrincipal | undefined,
    projectId: string | undefined,
  ) {
    if (projectId === undefined) return undefined;
    if (
      principalHasPermission(principal, "project.view", {
        type: "project",
        projectId,
      })
    ) {
      return undefined;
    }
    return { status: 403, body: { error: "Missing required permission" } };
  }

  function isolationErrorResponse(error: unknown) {
    const status = error instanceof ZelavisIsolationValidationError
      ? 400
      : error instanceof ZelavisIsolationConflictError
        ? 409
        : 500;
    return createJsonErrorResponse(status, error);
  }

  function edgeErrorResponse(error: unknown) {
    const status = error instanceof ZelavisEdgeValidationError
      ? 400
      : error instanceof ZelavisEdgeConflictError
        ? 409
        : error instanceof ZelavisEdgeSwitchError
          ? 503
          : 500;
    return createJsonErrorResponse(status, error);
  }

  function readEdgeSwitchInput(body: unknown): {
    adapterId: string;
    publication: ZelavisEdgePublication;
  } {
    const input = readBodyObject(body);
    if (typeof input.adapterId !== "string") {
      throw new ZelavisEdgeValidationError("Edge switch requires adapterId.");
    }
    if (!input.publication ||
        typeof input.publication !== "object" ||
        Array.isArray(input.publication)) {
      throw new ZelavisEdgeValidationError(
        "Edge switch requires a publication object.",
      );
    }
    return {
      adapterId: input.adapterId,
      publication: input.publication as unknown as ZelavisEdgePublication,
    };
  }

  // A Project's lease capability: its lease routes and, as the Project's follower credential, its followers routes.
  const leaseCapability = systemStore === undefined ? undefined : {
    secret: () => loadPlatformMasterSecret(systemStore),
    // Without a Project manager there is no Project whose lease could be held. `view`, not `get`: a Project's start
    // holds its lifecycle until it is ready, and the start waits for the lease this check authorizes.
    projectExists: (scope: string) => projects === undefined ? Promise.resolve(false) : present(Effect.map(integration(() => projects.view(scope)), (record) => record !== undefined)),
    onProjectWriterChanged: (scope: string) => projects === undefined ? Promise.resolve() : projects.followWriterLease(scope),
  };

  return createPlatformEndpointGroup({
    context: { projects },
    routes: [
        ...runtimeManagementRoutes,
        ...createSystemStoreInspectionRoutes(systemStore),
        ...createNodeRoutes({ store: systemStore, platformVersion: PLATFORM_VERSION }),
        ...createProductPillarRoutes({
          store: systemStore,
          diagnostics,
          telemetry,
          projects,
          platformVersion: PLATFORM_VERSION,
        }),
        ...createAppShardOperatorRoutes({
          authority: appShards?.authority,
          allocations: appShards?.allocations,
          projectExists: (projectId) => projects === undefined ? Promise.resolve(false) : present(Effect.map(integration(() => projects.view(projectId)), (record) => record !== undefined)),
        }),
        ...(systemStore ? createAppShardProjectRoutes({
          authority: appShards?.authority,
          activation: appShards?.activation,
          store: systemStore,
          secret: () => loadPlatformMasterSecret(systemStore),
          projectExists: (projectId) => projects === undefined ? Promise.resolve(false) : present(Effect.map(integration(() => projects.view(projectId)), (record) => record !== undefined)),
        }) : []),
        ...(systemStore ? createWriterLeaseRoutes(systemStoreLeaseStore(systemStore), systemStoreLeaseAudit(systemStore), leaseCapability) : []),
        ...createCloudRoutes({ controller: cloudCapacity }),
        {
          id: "runtime.agent.read",
          spec: {
            operationId: "getAgentStatus",
            summary: "Read the Agent's identity and status",
            tags: ["runtime"],
            responses: {
              200: { description: "Agent status" },
            },
          },
          method: "GET",
          path: "/agent",
          access: { permissions: ["server.agents.view"] },
          handler: () => present(Effect.gen(function* () {
    return agentOperations
            ? {
                status: 200,
                body: {
                  identity: agentOperations.identity,
                  operations: (yield* integrationValue(agentOperations.list({ limit: 100 }))),
                },
              }
            : {
                status: 503,
                body: { error: "Agent operation journal is unavailable." },
              };
  })),
        },
        {
          id: "runtime.agent.operations.list",
          spec: {
            operationId: "listAgentOperations",
            summary: "List entries in the Agent operation journal",
            tags: ["runtime"],
            responses: {
              200: { description: "Operations" },
            },
          },
          method: "GET",
          path: "/agent/operations",
          access: { permissions: ["server.agents.view"] },
          handler: () => present(Effect.gen(function* () {
    return agentOperations
            ? {
                status: 200,
                body: { operations: (yield* integrationValue(agentOperations.list({ limit: 100 }))) },
              }
            : {
                status: 503,
                body: { error: "Agent operation journal is unavailable." },
              };
  })),
        },
        {
          id: "runtime.agent.operations.get",
          spec: {
            operationId: "getAgentOperation",
            summary: "Read one Agent operation",
            tags: ["runtime"],
            responses: {
              200: { description: "Operation" },
              404: { description: "No such operation" },
            },
          },
          method: "GET",
          path: "/agent/operations/:operationId",
          access: { permissions: ["server.agents.view"] },
          handler: ({ params }: { params: Record<string, string> }) => present(Effect.gen(function* () {
            if (!agentOperations) {
              return { status: 503, body: { error: "Agent operation journal is unavailable." } };
            }
            const operation = (yield* integrationValue(agentOperations.get(params.operationId ?? "")));
            return operation
              ? { status: 200, body: { operation } }
              : { status: 404, body: { error: "Agent operation was not found." } };
          })),
        },
        {
          id: "runtime.terminal.install",
          method: "POST",
          path: "/terminal/install",
          access: { permissions: ["server.terminal.use"], scope: { type: "system" } },
          spec: {
            operationId: "installTerminalPackages",
            summary: "Install tmux, which the terminal runs inside, through the audited host package operation",
            tags: ["runtime"],
            responses: { 200: { description: "Installed" }, 502: { description: "The package operation failed" }, 503: { description: "No operation Agent" } },
          },
          handler: ({ principal }: { principal?: ZelavisPrincipal }) => present(Effect.gen(function* () {
            if (!hostOperations) return { status: 503, body: { error: "Host package installation requires the system installation's operation Agent. Update or repair the system installation, then retry." } };
            // The broker checks `server.packages.install` against the manifest for this principal.
            const provisioned = yield* Effect.result(integration(() => provisionProjectHostPackages(hostOperations, ["terminal"], principal)));
            if (provisioned._tag === "Failure") return hostOperationErrorResponse(unwrapFailure(provisioned.failure));
            return { status: 200, headers: { "cache-control": "no-store" }, body: { installed: true } };
          })),
        },
        ...hostOperationRoutes(hostOperations),
        ...remoteEnvironmentRoutes(remoteEnvironment, database),
        {
          id: "runtime.edge.read",
          spec: {
            operationId: "getEdgeStatus",
            summary: "Read Edge proxy policy, adapters, and active cutover",
            tags: ["edge"],
            responses: {
              200: { description: "Edge status" },
              503: { description: "Edge management unavailable" },
            },
          },
          method: "GET",
          path: "/edge",
          access: { permissions: ["server.edge.view"] },
          handler: () => present(Effect.gen(function* () {
    return edge
            ? {
                status: 200,
                body: {
                  policy: (yield* integrationValue(edge.getPolicy())),
                  adapters: (yield* integrationValue(edge.listAdapters())),
                  activeSwitch: (yield* integrationValue(edge.getActiveSwitch())),
                },
              }
            : {
                status: 503,
                body: { error: "Edge management is unavailable." },
              };
  })),
        },
        ...(["plan", "switch"] as const).map((action) => ({
          id: `runtime.edge.${action}`,
          spec: {
            operationId: action === "plan" ? "planEdgeSwitch" : "switchEdgeAdapter",
            summary: action === "plan"
              ? "Preflight an Edge adapter cutover"
              : "Run a staged, verified Edge adapter cutover",
            tags: ["edge"],
            responses: {
              200: { description: action === "plan" ? "Cutover plan" : "Cutover result" },
              400: { description: "Invalid publication or unsupported target" },
              409: { description: "Another cutover is active" },
              503: { description: "Edge management unavailable or cutover failed" },
            },
          },
          method: "POST" as const,
          path: `/edge/${action}`,
          access: { permissions: ["server.edge.manage"] },
          handler: ({ body }: { body: unknown })  => present(Effect.gen(function* () {
            if (!edge) {
              return {
                status: 503,
                body: { error: "Edge management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const input = readEdgeSwitchInput(body);
              return action === "plan"
                ? {
                    status: 200,
                    body: {
                      plan: yield* integration(() => edge.planSwitch(
                        input.adapterId,
                        input.publication,
                      )),
                    },
                  }
                : {
                    status: 200,
                    body: {
                      edgeSwitch: yield* integration(() => edge.switchAdapter(
                        input.adapterId,
                        input.publication,
                      )),
                    },
                  };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        })),
        {
          id: "runtime.edge.routes.list",
          spec: {
            operationId: "listEdgeRoutes",
            summary: "List canonical Edge routes, hostnames, and current publication",
            tags: ["edge"],
            responses: {
              200: { description: "Edge routes, hostnames, and publication" },
              503: { description: "Edge route management unavailable" },
            },
          },
          method: "GET",
          path: "/edge/routes",
          access: { permissions: ["server.edge.view"] },
          handler: ({ query }: { query: URLSearchParams })  => present(Effect.gen(function* () {
            if (!edgeRoutes) {
              return {
                status: 503,
                body: { error: "Edge route management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const scope = query.get("scope") ?? undefined;
              const projectId = query.get("projectId") ?? undefined;
              const hostname = query.get("hostname") ?? undefined;
              const [routes, hostnames, publication] = yield* Effect.all([
                integration(() => edgeRoutes.listRoutes({
                  ...(scope === "platform" || scope === "project" ? { scope } : {}),
                  ...(projectId ? { projectId } : {}),
                  ...(hostname ? { hostname } : {}),
                })),
                integration(() => edgeRoutes.listHostnames({
                  ...(scope === "platform" || scope === "project" ? { scope } : {}),
                  ...(projectId ? { projectId } : {}),
                })),
                integration(() => edgeRoutes.getCurrentPublication()),
              ], { concurrency: 3 });
              return {
                status: 200,
                body: { routes, hostnames, publication },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.edge.routes.put",
          spec: {
            operationId: "putEdgeRoute",
            summary: "Create or update a canonical Edge route and optional hostname",
            tags: ["edge"],
            responses: {
              200: { description: "Stored Edge route and optional hostname" },
              400: { description: "Invalid route or hostname definition" },
              503: { description: "Edge route management unavailable" },
            },
          },
          method: "POST",
          path: "/edge/routes",
          access: { permissions: ["server.edge.manage"] },
          handler: ({ body }: { body: unknown })  => present(Effect.gen(function* () {
            if (!edgeRoutes) {
              return {
                status: 503,
                body: { error: "Edge route management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              const routeInput = "route" in input ? (input.route as ZelavisEdgeRoute) : (input as unknown as ZelavisEdgeRoute);
              const hostnameInput = "hostname" in input && input.hostname && typeof input.hostname === "object"
                ? (input.hostname as ZelavisEdgeHostname)
                : undefined;
              let storedHostname: ZelavisEdgeHostname | undefined;
              if (hostnameInput) {
                storedHostname = yield* integration(() => edgeRoutes.putHostname(hostnameInput));
              }
              const storedRoute = yield* integration(() => edgeRoutes.putRoute(routeInput));
              return {
                status: 200,
                body: {
                  route: storedRoute,
                  ...(storedHostname ? { hostname: storedHostname } : {}),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.edge.routes.delete",
          spec: {
            operationId: "deleteEdgeRoute",
            summary: "Delete a canonical Edge route",
            tags: ["edge"],
            responses: {
              200: { description: "Deletion result" },
              404: { description: "Route not found" },
              503: { description: "Edge route management unavailable" },
            },
          },
          method: "DELETE",
          path: "/edge/routes/:routeId",
          access: { permissions: ["server.edge.manage"] },
          handler: ({ params }: { params: Record<string, string> })  => present(Effect.gen(function* () {
            if (!edgeRoutes) {
              return {
                status: 503,
                body: { error: "Edge route management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const deleted = yield* integration(() => edgeRoutes.deleteRoute(params.routeId));
              return deleted
                ? { status: 200, body: { deleted: true } }
                : { status: 404, body: { error: `Route "${params.routeId}" was not found.` } };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.edge.publish",
          spec: {
            operationId: "publishEdgeRoutes",
            summary: "Compile canonical routes and hostnames into an immutable publication",
            tags: ["edge"],
            responses: {
              200: { description: "Compiled Edge publication" },
              503: { description: "Edge route management unavailable" },
            },
          },
          method: "POST",
          path: "/edge/publish",
          access: { permissions: ["server.edge.manage"] },
          handler: ()  => present(Effect.gen(function* () {
            if (!edgeRoutes) {
              return {
                status: 503,
                body: { error: "Edge route management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const publication = yield* integration(() => edgeRoutes.compile());
              return {
                status: 200,
                body: { publication },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.edge.onboard.preflight",
          spec: {
            operationId: "preflightEdgeHostname",
            summary: "Preflight validate hostname syntax and DNS resolution",
            tags: ["edge"],
            responses: {
              200: { description: "Hostname preflight check result" },
            },
          },
          method: "GET",
          path: "/edge/onboard/preflight",
          access: { permissions: ["server.edge.view"] },
          handler: ({ query }: { query: URLSearchParams }) => present(Effect.gen(function* () {
            const hostname = query.get("hostname") ?? "";
            const result = (yield* integrationValue(preflightHostname(hostname)));
            return { status: 200, body: result };
          })),
        },
        {
          id: "runtime.edge.onboard",
          spec: {
            operationId: "onboardEdgeHostname",
            summary: "Onboard a Platform hostname or defer public routing",
            tags: ["edge"],
            responses: {
              200: { description: "Hostname onboarding result" },
              400: { description: "Invalid onboarding request" },
              503: { description: "Edge route management unavailable" },
            },
          },
          method: "POST",
          path: "/edge/onboard",
          access: { permissions: ["server.edge.manage"] },
          handler: ({ body }: { body: unknown })  => present(Effect.gen(function* () {
            if (!edgeRoutes) {
              return {
                status: 503,
                body: { error: "Edge route management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const input = readBodyObject(body) as unknown as ZelavisEdgeOnboardingRequest;
              const result = yield* integration(() => performEdgeOnboarding(
                {
                  routeStore: edgeRoutes,
                  edgeManager: edge,
                  certificateController: edgeCertificates,
                },
                input,
              ));
              return {
                status: result.status === "failed" ? 400 : 200,
                body: result,
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.edge.certificates.list",
          spec: {
            operationId: "listEdgeCertificates",
            summary: "List managed and manual TLS certificates",
            tags: ["edge"],
            responses: {
              200: { description: "Certificate records" },
              503: { description: "Certificate management unavailable" },
            },
          },
          method: "GET",
          path: "/edge/certificates",
          access: { permissions: ["server.edge.view"] },
          handler: ()  => present(Effect.gen(function* () {
            if (!edgeCertificates) {
              return {
                status: 503,
                body: { error: "Certificate management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const certificates = yield* integration(() => edgeCertificates.listCertificates());
              return { status: 200, body: { certificates } };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.edge.certificates.renew",
          spec: {
            operationId: "renewEdgeCertificates",
            summary: "Renew certificates nearing expiry or order a specific certificate",
            tags: ["edge"],
            responses: {
              200: { description: "Renewal result" },
              400: { description: "Renewal failed" },
              503: { description: "Certificate management unavailable" },
            },
          },
          method: "POST",
          path: "/edge/certificates/renew",
          access: { permissions: ["server.edge.manage"] },
          handler: ({ body }: { body: unknown })  => present(Effect.gen(function* () {
            if (!edgeCertificates) {
              return {
                status: 503,
                body: { error: "Certificate management is unavailable." },
              };
            }
 return yield* Effect.gen(function* () {
              const input = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
              const hostname = typeof input.hostname === "string" ? input.hostname : undefined;
              if (hostname) {
                const current = yield* integration(() => edgeCertificates.getCertificate(`certificate:${hostname.trim().toLowerCase()}`));
                const certificate = yield* integration(() => edgeCertificates.orderCertificate({
                  hostname,
                  sanHostnames: current?.sanHostnames,
                  forceRenew: true,
                  signal: AbortSignal.timeout(90_000),
                }));
                yield* applyRenewedEdgeCertificates({ routes: edgeRoutes, manager: edge, renewed: [certificate.ref] });
                return { status: 200, body: { renewed: [certificate.ref], certificate } };
              }
              const result = yield* integration(() => edgeCertificates.checkRenewals({
                renewIfWithinDays: typeof input.renewIfWithinDays === "number" ? input.renewIfWithinDays : undefined,
              }));
              yield* applyRenewedEdgeCertificates({ routes: edgeRoutes, manager: edge, renewed: result.renewed });
              return { status: 200, body: result };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return edgeErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.isolation.list",
          spec: {
            operationId: "listIsolation",
            summary: "Read Project isolation policy and host readiness",
            tags: ["runtime"],
            responses: {
              200: { description: "Project isolation" },
              503: { description: "Project isolation is unavailable" },
            },
          },
          method: "GET",
          path: "/isolation",
          access: { permissions: ["server.isolation.view"] },
          handler: () => present(Effect.gen(function* () {
            if (!isolation) return { status: 503, body: { error: "Project isolation is unavailable." } };
            return yield* Effect.gen(function* () {
              return { status: 200, body: yield* integration(isolation.snapshot) };
            }).pipe(Effect.catchCause(cause => Effect.succeed(isolationErrorResponse(unwrapFailure(Cause.squash(cause))))));
          })),
        },
        {
          id: "runtime.isolation.detect",
          spec: {
            operationId: "detectIsolation",
            summary: "Probe Project isolation capabilities",
            tags: ["runtime"],
            responses: {
              200: { description: "Project isolation" },
              503: { description: "Project isolation is unavailable" },
            },
          },
          method: "POST",
          path: "/isolation/detect",
          access: { permissions: ["server.isolation.manage"] },
          handler: () => present(Effect.gen(function* () {
            if (!isolation) return { status: 503, body: { error: "Project isolation is unavailable." } };
            return yield* Effect.gen(function* () {
              return { status: 200, body: yield* integration(isolation.snapshot) };
            }).pipe(Effect.catchCause(cause => Effect.succeed(isolationErrorResponse(unwrapFailure(Cause.squash(cause))))));
          })),
        },
        {
          id: "runtime.isolation.storage",
          spec: {
            operationId: "maintainIsolationStorage",
            summary: "Snapshot or restore a stopped Project's local data",
            tags: ["runtime"],
            responses: {
              200: { description: "Storage operation completed" },
              400: { description: "Invalid request or restore confirmation" },
              409: { description: "Storage operation refused" },
              503: { description: "Project isolation is unavailable" },
            },
          },
          method: "POST",
          path: "/isolation/storage",
          access: { permissions: ["server.isolation.manage"] },
          handler: ({ body, principal }: { body: unknown; principal?: ZelavisPrincipal }) => present(Effect.gen(function* () {
            if (!isolation) return { status: 503, body: { error: "Project isolation is unavailable." } };
            if (isRecord(body) && typeof body.projectId === "string" &&
                !principalHasPermission(principal, "project.runtime.manage", { type: "project", projectId: body.projectId })) {
              return { status: 403, body: { error: "Missing required permission" } };
            }
            return yield* integration(() => isolation.storage(body)).pipe(
              Effect.map(result => ({ status: 200, body: result })),
              Effect.catchCause(cause => Effect.succeed(isolationErrorResponse(unwrapFailure(Cause.squash(cause))))),
            );
          })),
        },
        {
          id: "runtime.isolation.policy",
          spec: {
            operationId: "setIsolationPolicy",
            summary: "Update isolation policy for new Projects",
            tags: ["runtime"],
            responses: {
              200: { description: "Project isolation" },
              503: { description: "Project isolation is unavailable" },
            },
          },
          method: "POST",
          path: "/isolation/policy",
          access: { permissions: ["server.isolation.manage"] },
          handler: ({ body }: { body: unknown }) => present(Effect.gen(function* () {
            if (!isolation) return { status: 503, body: { error: "Project isolation is unavailable." } };
            return yield* Effect.gen(function* () {
              return { status: 200, body: { policy: yield* integration(() => isolation.setPolicy(body)) } };
            }).pipe(Effect.catchCause(cause => Effect.succeed(isolationErrorResponse(unwrapFailure(Cause.squash(cause))))));
          })),
        },
        {
          id: "runtime.access",
          spec: {
            operationId: "getRuntimeAccess",
            summary: "Describe the caller's access to this installation",
            tags: ["runtime"],
            responses: {
              200: { description: "Access mode and principal" },
            },
          },
          method: "GET",
          path: "/access",
          access: { authenticated: true },
          handler: ({ principal }) => principal
            ? {
                status: 200,
                body: createDashboardAccess(principal),
              }
            : { status: 401, body: { error: "Authentication required" } },
        },
        {
          id: "runtime.project-recipes.list",
          spec: {
            operationId: "listProjectRecipes",
            summary: "List the recipes a Project can be created from",
            tags: ["runtime"],
            responses: {
              200: { description: "Installed recipes" },
            },
          },
          method: "GET",
          path: "/project-recipes",
          access: { authenticated: true },
          handler: () => present(Effect.gen(function* () {
            const platform = projectInstallHost ? (yield* integration(() => projectInstallHost!())).platform : undefined;
            const projectRecipes = yield* integration(() => readProjectRecipes());
            return {
            status: 200,
            body: {
              projectRecipes: projectRecipes
                .filter((entry) => entry.service.kind === "app")
                .map((entry) => ({
                  ...publicServiceRegistryIdentity(entry),
                  title:
                    entry.service.marketplace?.title ??
                    entry.service.menu?.title ??
                    entry.service.name,
                  summary: entry.service.marketplace?.summary,
                  marketplace: entry.service.marketplace,
                  // As in the service list: how a recipe that is not installed yet is installed.
                  ...(entry.status === "available"
                    ? { installVia: entry.specifier?.startsWith("npm:") ? "acquire" : "activate" }
                    : {}),
                  runtimeKinds: entry.service.project?.runtimeKinds ?? ["native"],
                  ...(entry.service.project?.hostPackages ? { hostPackages: neededHostPackages(entry.service.project.hostPackages, entry.service.project.install, platform) } : {}),
                  ...(entry.service.project?.isolation
                    ? { isolation: entry.service.project.isolation }
                    : {}),
                  ...(entry.service.project?.managed
                    ? { managed: entry.service.project.managed }
                    : {}),
                  // What a person can choose when creating: methods (with what each needs) and
                  // the software versions on offer. The archive addresses stay in the recipe.
                  ...(entry.service.project?.install ? { install: publicInstallChoices(entry.service.project.install) } : {}),
                })),
            },
            };
          })),
        },
        {
          id: "runtime.assistant.audit.list",
          spec: {
            operationId: "listAssistantAudit",
            summary: "Read the Assistant's audit trail, newest first",
            tags: ["assistant"],
            responses: {
              200: { description: "Records and a cursor for the next page" },
              400: { description: "Invalid filter" },
            },
          },
          method: "GET",
          path: "/assistant/audit",
          access: { permissions: ["server.assistant.audit"] },
          handler: ({ query }: { query: URLSearchParams })  => present(Effect.gen(function* () {
            if (!assistantAudit) {
              return { status: 503, body: { error: "Assistant audit requires the Platform System Store." } };
            }
 return yield* Effect.gen(function* () {
              const limit = query.get("limit");
              return {
                status: 200,
                body: yield* integration(() => assistantAudit.list({
                  ...(limit === null ? {} : { limit: Number(limit) }),
                  ...(query.get("before") ? { before: query.get("before")! } : {}),
                  ...(query.get("principalId") ? { principalId: query.get("principalId")! } : {}),
                  ...(query.get("tool") ? { tool: query.get("tool")! } : {}),
                  ...(query.get("decision") ? { decision: query.get("decision")! } : {}),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              if (error instanceof AssistantAuditQueryError) {
                return { status: 400, body: { error: error.message } };
              }
              throw error;
            })));
})),
        },
        {
          id: "runtime.assistant.limits.get",
          spec: {
            operationId: "getAssistantLimits",
            summary: "Read the Assistant spend limits and current usage counters",
            tags: ["assistant"],
            responses: { 200: { description: "Current spend limits and usage" } },
          },
          method: "GET",
          path: "/assistant/limits",
          access: { permissions: ["system.settings.manage"] },
          handler: ({ principal }: { principal?: ZelavisPrincipal }) =>
            present(Effect.gen(function* () {
              if (!assistantSpend) {
                return { status: 503, body: { error: "Assistant spend limits require the Platform System Store." } };
              }
              const limits = yield* integration(() => assistantSpend.getLimits());
              const usage = yield* integration(() => assistantSpend.getUsage(principal?.id));
              return { status: 200, body: { limits, usage } };
            })),
        },
        {
          id: "runtime.assistant.limits.set",
          spec: {
            operationId: "setAssistantLimits",
            summary: "Configure the Assistant spend limits",
            tags: ["assistant"],
            responses: {
              200: { description: "Updated spend limits" },
              400: { description: "Invalid spend limits" },
            },
          },
          method: "PUT",
          path: "/assistant/limits",
          access: { permissions: ["system.settings.manage"] },
          handler: ({ body }: { body: unknown }) =>
            present(Effect.gen(function* () {
              if (!assistantSpend) {
                return { status: 503, body: { error: "Assistant spend limits require the Platform System Store." } };
              }
              const result = yield* integration(() => assistantSpend.setLimits(body));
              if (!result.ok) {
                return { status: 400, body: { error: result.error } };
              }
              return { status: 200, body: { limits: result.limits } };
            })),
        },
        {
          id: "runtime.assistant.owners.cleanup",
          spec: {
            operationId: "cleanupAssistantOwnerThreads",
            summary: "Delete all Assistant threads and pending approvals owned by a removed account",
            tags: ["assistant"],
            responses: { 200: { description: "Deleted owner threads count" } },
          },
          method: "DELETE",
          path: "/assistant/owners/:ownerId/threads",
          access: { permissions: ["system.settings.manage"] },
          handler: ({ params }: { params: Record<string, string> }) =>
            present(Effect.gen(function* () {
              if (!assistant) {
                return { status: 503, body: { error: "Assistant requires the Platform System Store." } };
              }
              const ownerId = (params.ownerId ?? "").trim();
              if (!ownerId) {
                return { status: 400, body: { error: "An ownerId is required." } };
              }
              const deletedThreads = yield* integration(() =>
                assistant.deleteOwnerThreads(ownerId, (threadId) =>
                  present(assistantApprovals ? integration(() => assistantApprovals.deleteForThread(threadId)) : Effect.void),
                ),
              );
              return { status: 200, body: { ownerId, deletedThreads } };
            })),
        },
        {
          id: "runtime.assistant.provider.get",
          spec: {
            operationId: "getAssistantProvider",
            summary: "Read the Assistant's model provider setting",
            tags: ["assistant"],
            responses: { 200: { description: "Provider status; the key is never returned" } },
          },
          method: "GET",
          path: "/assistant/provider",
          access: { permissions: ["system.settings.manage"] },
          handler: () =>
            present(Effect.gen(function* () {
    return assistantProvider
              ? { status: 200, body: (yield* integrationValue(assistantProvider.status({}))) }
              : {
                  status: 200,
                  body: { mode: assistant ? "model" : "local-router", hasApiKey: false, source: "none",
                    managed: false },
                };
  })),
        },
        {
          id: "runtime.assistant.provider.set",
          spec: {
            operationId: "setAssistantProvider",
            summary: "Set the Assistant's model provider and API key",
            tags: ["assistant"],
            responses: {
              200: { description: "Provider saved" },
              400: { description: "Invalid provider settings" },
              409: { description: "Configured by the environment" },
            },
          },
          method: "PUT",
          path: "/assistant/provider",
          access: { permissions: ["system.settings.manage"] },
          handler: ({
            body,
            principal,
          }: {
            body: unknown;
            principal?: ZelavisPrincipal;
          })  => present(Effect.gen(function* () {
            if (!assistantProvider || !systemStore) {
              return { status: 503, body: { error: "The Assistant provider is configured in code on this installation." } };
            }
 return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              const result = yield* integration(() => assistantProvider.set({}, input, principal?.id ?? "unknown"));
              // Recorded without the key; the model name is enough to review it.
              yield* integration(() => createAssistantToolAudit(systemStore)({
                id: crypto.randomUUID(), at: new Date().toISOString(),
                principalId: principal?.id ?? "unknown",
                tool: "assistant.provider.set",
                arguments: JSON.stringify({ provider: result.provider, model: result.model }),
                decision: "allowed",
              }));
              return { status: 200, body: result };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              if (error instanceof AssistantProviderConfigError) {
                return { status: error.status, body: { error: error.message } };
              }
              throw error;
            })));
})),
        },
        {
          id: "runtime.assistant.provider.clear",
          spec: {
            operationId: "clearAssistantProvider",
            summary: "Remove the stored Assistant model provider and key",
            tags: ["assistant"],
            responses: { 200: { description: "Provider cleared" }, 409: { description: "Configured by the environment" } },
          },
          method: "DELETE",
          path: "/assistant/provider",
          access: { permissions: ["system.settings.manage"] },
          handler: ({ principal }: { principal?: ZelavisPrincipal })  => present(Effect.gen(function* () {
            if (!assistantProvider || !systemStore) {
              return { status: 503, body: { error: "The Assistant provider is configured in code on this installation." } };
            }
 return yield* Effect.gen(function* () {
              const result = yield* integration(() => assistantProvider.clear({}));
              yield* integration(() => createAssistantToolAudit(systemStore)({
                id: crypto.randomUUID(), at: new Date().toISOString(),
                principalId: principal?.id ?? "unknown",
                tool: "assistant.provider.clear", arguments: "{}", decision: "allowed",
              }));
              return { status: 200, body: result };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              if (error instanceof AssistantProviderConfigError) {
                return { status: error.status, body: { error: error.message } };
              }
              throw error;
            })));
})),
        },
        {
          id: "runtime.assistant.project-provider.get",
          spec: {
            operationId: "getProjectAssistantProvider",
            summary: "Read which model provider answers a Project's chats",
            tags: ["assistant"],
            responses: { 200: { description: "Provider status; the key is never returned" } },
          },
          method: "GET",
          path: "/assistant/projects/:projectId/provider",
          access: {
            permissions: ["project.settings.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> }) =>
            present(Effect.gen(function* () {
    return assistantProvider
              ? { status: 200, body: (yield* integrationValue(assistantProvider.status({ projectId: params.projectId ?? "" }))) }
              : { status: 503, body: { error: "The Assistant provider is configured in code on this installation." } };
  })),
        },
        {
          id: "runtime.assistant.project-provider.set",
          spec: {
            operationId: "setProjectAssistantProvider",
            summary: "Give a Project its own model provider and key",
            tags: ["assistant"],
            responses: {
              200: { description: "Provider saved" },
              400: { description: "Invalid provider settings" },
              404: { description: "No such Project" },
            },
          },
          method: "PUT",
          path: "/assistant/projects/:projectId/provider",
          access: {
            permissions: ["project.settings.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({
            body,
            params,
            principal,
          }: {
            body: unknown;
            params: Record<string, string>;
            principal?: ZelavisPrincipal;
          })  => present(Effect.gen(function* () {
            if (!assistantProvider || !systemStore) {
              return { status: 503, body: { error: "The Assistant provider is configured in code on this installation." } };
            }
 return yield* Effect.gen(function* () {
              const projectId = params.projectId ?? "";
              // A key for a Project that does not exist would be stored with
              // nothing to delete it later.
              if (!projects || !(yield* integration(() => projects.get(projectId)))) {
                return { status: 404, body: { error: `Project "${projectId}" was not found.` } };
              }
              const result = yield* integration(() => assistantProvider.set({ projectId }, readBodyObject(body), principal?.id ?? "unknown"));
              yield* integration(() => createAssistantToolAudit(systemStore)({
                id: crypto.randomUUID(), at: new Date().toISOString(),
                principalId: principal?.id ?? "unknown",
                tool: "assistant.provider.set",
                arguments: JSON.stringify({ projectId, provider: result.provider, model: result.model }),
                decision: "allowed",
              }));
              return { status: 200, body: result };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              if (error instanceof AssistantProviderConfigError) {
                return { status: error.status, body: { error: error.message } };
              }
              throw error;
            })));
})),
        },
        {
          id: "runtime.assistant.project-provider.clear",
          spec: {
            operationId: "clearProjectAssistantProvider",
            summary: "Remove a Project's own model provider",
            tags: ["assistant"],
            responses: { 200: { description: "Cleared; the installation's provider applies again" } },
          },
          method: "DELETE",
          path: "/assistant/projects/:projectId/provider",
          access: {
            permissions: ["project.settings.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({
            params,
            principal,
          }: {
            params: Record<string, string>;
            principal?: ZelavisPrincipal;
          }) => present(Effect.gen(function* () {
            if (!assistantProvider || !systemStore) {
              return { status: 503, body: { error: "The Assistant provider is configured in code on this installation." } };
            }
            const projectId = params.projectId ?? "";
            const result = (yield* integrationValue(assistantProvider.clear({ projectId })));
            (yield* integrationValue(createAssistantToolAudit(systemStore)({
              id: crypto.randomUUID(), at: new Date().toISOString(),
              principalId: principal?.id ?? "unknown",
              tool: "assistant.provider.clear",
              arguments: JSON.stringify({ projectId }), decision: "allowed",
            })));
            return { status: 200, body: result };
          })),
        },
        {
          id: "runtime.assistant.threads.list",
          spec: {
            operationId: "listAssistantThreads",
            summary: "List assistant threads",
            tags: ["assistant"],
            responses: {
              200: { description: "Threads" },
            },
          },
          method: "GET",
          path: "/assistant/threads",
          access: { permissions: ["assistant.use"] },
          handler: ({
            query,
            principal,
          }: {
            query: URLSearchParams;
            principal?: ZelavisPrincipal;
          }) => present(Effect.gen(function* () {
            if (!assistant) {
              return {
                status: 503,
                body: { error: "Assistant requires the Platform System Store." },
              };
            }
            if (!principal) {
              return { status: 401, body: { error: "Authentication required" } };
            }
            const projectId = query.get("projectId") ?? undefined;
            const denied = assistantProjectDenied(principal, projectId);
            if (denied) return denied;
            return {
              status: 200,
              body: {
                responder: assistant.responder,
                threads: (yield* integrationValue(assistant.list(principal.id, projectId))),
              },
            };
          })),
        },
        {
          id: "runtime.assistant.threads.create",
          spec: {
            operationId: "createAssistantThread",
            summary: "Start an assistant thread",
            tags: ["assistant"],
            responses: {
              201: { description: "Thread created" },
              400: { description: "Invalid thread" },
            },
          },
          method: "POST",
          path: "/assistant/threads",
          access: { permissions: ["assistant.use"] },
          handler: ({
            body,
            principal,
          }: {
            body: unknown;
            principal?: ZelavisPrincipal;
          })  => present(Effect.gen(function* () {
            if (!assistant) {
              return { status: 503, body: { error: "Assistant requires the Platform System Store." } };
            }
            if (!principal) {
              return { status: 401, body: { error: "Authentication required" } };
            }
 return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              const denied = assistantProjectDenied(
                principal,
                typeof input.projectId === "string" ? input.projectId : undefined,
              );
              if (denied) return denied;
              return {
                status: 201,
                body: {
                  thread: yield* integration(() => assistant.create(principal.id, {
                    ...(typeof input.title === "string" ? { title: input.title } : {}),
                    ...(typeof input.projectId === "string"
                      ? { projectId: input.projectId }
                      : {}),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return assistantErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.assistant.threads.get",
          spec: {
            operationId: "getAssistantThread",
            summary: "Read one assistant thread",
            tags: ["assistant"],
            responses: {
              200: { description: "Thread" },
              404: { description: "No such thread" },
            },
          },
          method: "GET",
          path: "/assistant/threads/:threadId",
          access: { permissions: ["assistant.use"] },
          handler: ({
            params,
            principal,
          }: {
            params: Record<string, string>;
            principal?: ZelavisPrincipal;
          })  => present(Effect.gen(function* () {
            if (!assistant) {
              return { status: 503, body: { error: "Assistant requires the Platform System Store." } };
            }
            if (!principal) {
              return { status: 401, body: { error: "Authentication required" } };
            }
 return yield* Effect.gen(function* () {
              const thread = yield* integration(() => assistant.get(params.threadId ?? "", principal.id));
              if (!thread) {
                throw new ZelavisAssistantNotFoundError(
                  `Assistant thread "${params.threadId ?? ""}" was not found.`,
                );
              }
              const denied = assistantProjectDenied(principal, thread.projectId);
              if (denied) return denied;
              return {
                status: 200,
                body: {
                  thread,
                  approvals: (yield* integration(() => assistantApprovals?.listForThread(thread.id))) ?? [],
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return assistantErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.assistant.messages.create",
          spec: {
            operationId: "createAssistantMessage",
            summary: "Post a message to an assistant thread",
            tags: ["assistant"],
            responses: {
              201: { description: "Message accepted" },
              404: { description: "No such thread" },
            },
          },
          method: "POST",
          path: "/assistant/threads/:threadId/messages",
          access: { permissions: ["assistant.use"] },
          handler: ({
            body,
            params,
            principal,
          }: {
            body: unknown;
            params: Record<string, string>;
            principal?: ZelavisPrincipal;
          })  => present(Effect.gen(function* () {
            if (!assistant) {
              return { status: 503, body: { error: "Assistant requires the Platform System Store." } };
            }
            if (!principal) {
              return { status: 401, body: { error: "Authentication required" } };
            }
 return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              const thread = yield* integration(() => assistant.get(params.threadId ?? "", principal.id));
              const denied = assistantProjectDenied(principal, thread?.projectId);
              if (denied) return denied;
              const contentText = typeof input.content === "string" ? input.content : "";
              if (assistantSpend) {
                const budget = yield* integration(() => assistantSpend.checkBudget(principal.id, contentText.length));
                if (!budget.allowed) {
                  return tooManyAssistantTurns(budget.retryAfterSeconds, budget.reason);
                }
              }
              const turn = assistantTurns.acquire(principal.id);
              if ("retryAfterSeconds" in turn) {
                return tooManyAssistantTurns(turn.retryAfterSeconds);
              }
              try {
                const result = yield* integration(() => assistant.appendMessage(
                  params.threadId ?? "",
                  contentText,
                  principal,
                ));
                if (assistantSpend) {
                  yield* integration(() =>
                    assistantSpend.recordUsage(principal.id, contentText.length + result.assistantMessage.content.length),
                  );
                }
                return {
                  status: 201,
                  body: result,
                };
              } finally {
                turn.permit.release();
              }
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return assistantErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.assistant.threads.delete",
          spec: {
            operationId: "deleteAssistantThread",
            summary: "Delete one of your assistant threads and its requests",
            tags: ["assistant"],
            responses: { 200: { description: "Deleted" }, 404: { description: "No such thread" } },
          },
          method: "DELETE",
          path: "/assistant/threads/:threadId",
          access: { permissions: ["assistant.use"] },
          handler: ({
            params,
            principal,
          }: {
            params: Record<string, string>;
            principal?: ZelavisPrincipal;
          }) => present(Effect.gen(function* () {
            if (!assistant) {
              return { status: 503, body: { error: "Assistant requires the Platform System Store." } };
            }
            if (!principal) {
              return { status: 401, body: { error: "Authentication required" } };
            }
            const threadId = params.threadId ?? "";
            if (!((yield* integrationValue(assistant.delete(threadId, principal.id))))) {
              return (yield* integrationValue(assistantErrorResponse(
                new ZelavisAssistantNotFoundError(`Assistant thread "${threadId}" was not found.`),
              )));
            }
            (yield* integrationValue(assistantApprovals?.deleteForThread(threadId)));
            return { status: 200, body: { deleted: true } };
          })),
        },
        {
          id: "runtime.assistant.approvals.decide",
          spec: {
            operationId: "decideAssistantApproval",
            summary: "Approve or deny a change the Assistant asked to make",
            tags: ["assistant"],
            responses: {
              200: { description: "Decided; the change ran if approved" },
              404: { description: "No such request" },
              403: { description: "No longer permitted" },
              409: { description: "Already decided, expired, or the target was not confirmed" },
            },
          },
          method: "POST",
          path: "/assistant/threads/:threadId/approvals/:approvalId",
          access: { permissions: ["assistant.use"] },
          handler: ({
            body,
            params,
            principal,
          }: {
            body: unknown;
            params: Record<string, string>;
            principal?: ZelavisPrincipal;
          })  => present(Effect.gen(function* () {
            if (!assistant || !assistantToolbox) {
              return { status: 503, body: { error: "Assistant requires the Platform System Store." } };
            }
            if (!principal) {
              return { status: 401, body: { error: "Authentication required" } };
            }
 return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              if (input.decision !== "approve" && input.decision !== "deny") {
                throw new ZelavisAssistantValidationError('decision must be "approve" or "deny".');
              }
              const threadId = params.threadId ?? "";
              const thread = yield* integration(() => assistant.get(threadId, principal.id));
              if (!thread) {
                throw new ZelavisAssistantNotFoundError(`Assistant thread "${threadId}" was not found.`);
              }
              const denied = assistantProjectDenied(principal, thread.projectId);
              if (denied) return denied;

              const decision = input.decision;
              const result = yield* integration(() => assistantToolbox.resolveApproval(principal, {
                approvalId: params.approvalId ?? "",
                threadId,
                decision,
                ...(typeof input.confirm === "string" ? { confirm: input.confirm } : {}),
              }));
              if (!result.ok) {
                const status = result.code === "not_found" ? 404
                  : result.code === "forbidden" ? 403
                  : result.code === "audit_unavailable" || result.code === "failed" ? 500
                  : 409;
                // A decided request still tells the thread what happened.
                const decided = result.approval;
                if (decided && decided.status !== "pending" &&
                    (result.code === "failed" || result.code === "forbidden")) {
                  yield* integration(() => assistant.recordOutcome(threadId, principal.id, {
                    content: decided.outcome ?? result.message,
                    activity: [{ label: decided.label, status: "refused" }],
                  }));
                }
                return { status, body: { error: result.message, code: result.code,
                  ...(result.approval ? { approval: result.approval } : {}) } };
              }
              const approval = result.approval;
              const recorded = yield* integration(() => assistant.recordOutcome(threadId, principal.id, {
                content: approval.status === "denied"
                  ? `Understood. I did not ${approval.label.charAt(0).toLowerCase()}${approval.label.slice(1)}.`
                  : `${approval.outcome ?? "Done."}`,
                activity: [{
                  label: approval.label,
                  status: approval.status === "executed" ? "done" : "refused",
                }],
              }));
              return { status: 200, body: { approval, message: recorded.message } };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return assistantErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.assistant.messages.stream",
          spec: {
            operationId: "streamAssistantMessage",
            summary: "Post a message and stream the reply as server-sent events",
            tags: ["assistant"],
            responses: {
              200: { description: "text/event-stream of text, tool, done and error events" },
              400: { description: "Empty message" },
              404: { description: "No such thread" },
            },
          },
          method: "POST",
          path: "/assistant/threads/:threadId/messages/stream",
          access: { permissions: ["assistant.use"] },
          handler: ({
            body,
            params,
            principal,
            request,
          }: {
            body: unknown;
            params: Record<string, string>;
            principal?: ZelavisPrincipal;
            request: Request;
          }) => { return presentProtocol(Effect.gen(function* () {
            if (!assistant) {
              return { status: 503, body: { error: "Assistant requires the Platform System Store." } };
            }
            if (!principal) {
              return { status: 401, body: { error: "Authentication required" } };
            }
            // Everything that can be refused is refused with a real status
            // before the stream opens; once it is open, failures are events.
            let content: string;
            let threadId: string;
            try {
              const input = readBodyObject(body);
              content = typeof input.content === "string" ? input.content.trim() : "";
              threadId = params.threadId ?? "";
              const thread = unwrapIntegrationResult(yield* Effect.result(integrationValue(assistant.get(threadId, principal.id))));
              if (!thread) {
                throw new ZelavisAssistantNotFoundError(
                  `Assistant thread "${threadId}" was not found.`,
                );
              }
              const denied = assistantProjectDenied(principal, thread.projectId);
              if (denied) return unwrapIntegrationResult(yield* Effect.result(integrationValue(denied)));
              if (!content) {
                throw new ZelavisAssistantValidationError("Assistant prompt is required.");
              }
            } catch (error) {
              return unwrapIntegrationResult(yield* Effect.result(integrationValue(assistantErrorResponse(error))));
            }

            if (assistantSpend) {
              const budget = yield* integration(() => assistantSpend.checkBudget(principal.id, content.length));
              if (!budget.allowed) {
                return (yield* integrationValue(tooManyAssistantTurns(budget.retryAfterSeconds, budget.reason)));
              }
            }
            const turn = assistantTurns.acquire(principal.id);
            if ("retryAfterSeconds" in turn) {
              return (yield* integrationValue(tooManyAssistantTurns(turn.retryAfterSeconds)));
            }
            const encoder = new TextEncoder();
            const cancelled = new AbortController();
            const signal = AbortSignal.any([
              request.signal,
              cancelled.signal,
              AbortSignal.timeout(120_000),
            ]);
            const stream = new ReadableStream<Uint8Array>({
              start(controller) { return presentProtocol(Effect.gen(function* () {
                const send = (event: string, data: unknown) => {
                  try {
                    controller.enqueue(
                      encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
                    );
                  } catch {
                    // Stop the turn when its output consumer has disappeared.
                    cancelled.abort();
                  }
                };
                try {
                  const result = unwrapIntegrationResult(yield* Effect.result(integrationValue(assistant.appendMessage(threadId, content, principal, {
                    signal,
                    onEvent: (event) => send(event.type, event),
                  }))));
                  if (assistantSpend) {
                    yield* integration(() =>
                      assistantSpend.recordUsage(principal.id, content.length + result.assistantMessage.content.length),
                    ).pipe(Effect.ignore);
                  }
                  send("done", result);
                } catch (error) {
                  send("error", {
                    message:
                      signal.aborted
                        ? "The reply was cancelled."
                        : error instanceof AssistantModelError ||
                            error instanceof ZelavisAssistantValidationError ||
                            error instanceof ZelavisAssistantNotFoundError
                          ? error.message
                          : "The assistant could not answer.",
                  });
                } finally {
                  turn.permit.release();
                  try {
                    controller.close();
                  } catch {
                    // A closed consumer needs no additional close; ensure the producer stops.
                    cancelled.abort();
                  }
                }
              }).pipe(Effect.withSpan("resolvePlatformEndpointGroup/routes/handler/callback/stream/start"))); },
              cancel() {
                cancelled.abort();
              },
            });
            return {
              status: 200,
              headers: {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-store",
                "x-accel-buffering": "no",
              },
              body: stream,
            };
          }).pipe(Effect.withSpan("resolvePlatformEndpointGroup/routes/handler/callback"))); },
        },
        ...(projectDomains ? projectDomainRoutes(projectDomains, projectDns) : []),
        ...(registrar ? registrarRoutes(registrar) : []),
        ...(edgeDns ? edgeDnsRoutes(edgeDns, { certificates: edgeCertificates, routes: edgeRoutes, manager: edge }) : []),
        {
          id: "runtime.projects.list",
          spec: {
            operationId: "listProjects",
            summary: "List Projects visible to the caller",
            tags: ["projects"],
            responses: {
              200: { description: "Projects" },
              400: { description: "Too many distinct scoped Project grants" },
            },
          },
          method: "GET",
          path: "/projects",
          access: { authenticated: true },
          handler: ({ principal, query }) => present(Effect.gen(function* () {
            if (!projects) return unavailableProjectsResponse();
            const ownerProjectId = query.get("ownerProjectId")?.trim() || undefined;
            if (ownerProjectId) {
              if (!isCanonicalProjectId(ownerProjectId)) {
                return { status: 400, body: { error: "Invalid ownerProjectId." } };
              }
              const allowedOwner =
                principalHasPermission(principal, "projects.list") ||
                principalHasPermission(principal, "project.view", { type: "project", projectId: ownerProjectId });
              if (!allowedOwner) {
                return { status: 403, body: { error: "Missing required permission." } };
              }
              const owned = yield* integration(() => projects.listOwned(ownerProjectId));
              return { status: 200, body: { runtime: projects.runtime, projects: owned } };
            }
            if (principalHasPermission(principal, "projects.list") || principal?.permissions?.includes("project.view")) {
              const all = yield* integration(() => projects.list());
              return { status: 200, body: { runtime: projects.runtime, projects: all } };
            }
            const projectIds = new Set<string>();
            for (const { permission, scope } of principal?.grants ?? []) {
              if ((permission !== "project.view" && permission !== "*") ||
                  scope?.type !== "project" || !scope.projectId || scope.projectIdParam !== undefined ||
                  !isCanonicalProjectId(scope.projectId)) continue;
              projectIds.add(scope.projectId);
              if (projectIds.size > 100) {
                return { status: 400, body: { error: "Project inventory supports at most 100 scoped Project IDs.", code: "project_grant_limit_exceeded" } };
              }
            }
            const visible = yield* Effect.forEach([...projectIds].sort(), (id) =>
              integration(() => projects.view(id)), { concurrency: 4 });
            return {
              status: 200,
              body: { runtime: projects.runtime, projects: visible.filter((project) => project && !project.deletion) },
            };
          }).pipe(Effect.catch((error) => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.versions.catalog",
          spec: { operationId: "listProjectVersions", summary: "List installed App engine versions", tags: ["projects"], responses: { 200: { description: "Versions" } } },
          method: "GET", path: "/project-versions",
          access: { permissions: ["projects.list"] },
          handler: ({ params, body }: { params: Record<string, string>; body: unknown }) => present(Effect.gen(function* () {
              if (!projects) return unavailableProjectsResponse();
              return { status: 200, body: yield* integration(() => projects!.versions()) };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.versions.list",
          spec: { operationId: "getProjectVersions", summary: "List installed App engine versions", tags: ["projects"], responses: { 200: { description: "Versions" } } },
          method: "GET", path: "/projects/:projectId/versions",
          access: { permissions: ["project.view"], scope: { type: "project", projectIdParam: "projectId" } },
          handler: ({ params, body }: { params: Record<string, string>; body: unknown }) => present(Effect.gen(function* () {
              if (!projects) return unavailableProjectsResponse();
              return { status: 200, body: yield* integration(() => projects!.versions(params.projectId ?? "")) };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.setup.list",
          spec: { operationId: "listProjectSetupValues", summary: "List the values needed to finish an application's own setup; secrets carry no value", tags: ["projects"], responses: { 200: { description: "Setup values" }, 404: { description: "No such Project" } } },
          method: "GET", path: "/projects/:projectId/setup",
          access: { permissions: ["project.view"], scope: { type: "project", projectIdParam: "projectId" } },
          handler: ({ params }: { params: Record<string, string> }) => present(Effect.gen(function* () {
              if (!projects) return unavailableProjectsResponse();
              return { status: 200, body: { values: yield* integration(() => projects!.setupValues(params.projectId ?? "")) } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.setup.reveal",
          spec: { operationId: "revealProjectSetupValues", summary: "Read the values needed to finish an application's own setup, including secrets; audited", tags: ["projects"], responses: { 200: { description: "Setup values" }, 403: { description: "Missing permission" }, 404: { description: "No such Project" } } },
          method: "POST", path: "/projects/:projectId/setup/reveal",
          access: { permissions: ["project.setup.reveal"], scope: { type: "project", projectIdParam: "projectId" } },
          handler: ({ params, principal }: { params: Record<string, string>; principal?: HostOperationPrincipal }) => present(Effect.gen(function* () {
              if (!projects) return unavailableProjectsResponse();
              const values = yield* integration(() => projects!.setupValues(params.projectId ?? "", { reveal: true }));
              // A reveal that cannot be recorded is not given.
              if (!systemStore) return { status: 503, body: { error: "The audit trail is unavailable, so secrets are not revealed." } };
              yield* recordSetupReveal(systemStore, {
                at: Date.now(), projectId: params.projectId ?? "", principalId: principal?.id ?? "unknown", principalType: principal?.type ?? "unknown",
                revealed: values.filter((value) => value.secret).map((value) => value.id),
              }).pipe(Effect.mapError((error) => unwrapFailure(error)));
              return { status: 200, body: { values } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.setup.audit",
          spec: { operationId: "listProjectSetupReveals", summary: "Who revealed a Project's secret setup values, newest first; never the values", tags: ["projects"], responses: { 200: { description: "Reveals" }, 403: { description: "Missing permission" } } },
          method: "GET", path: "/projects/:projectId/setup/audit",
          access: { permissions: ["project.setup.reveal"], scope: { type: "project", projectIdParam: "projectId" } },
          handler: ({ params }: { params: Record<string, string> }) => present(Effect.gen(function* () {
              if (!systemStore) return unavailableProjectsResponse();
              return { status: 200, body: { reveals: yield* readSetupReveals(systemStore, params.projectId ?? "").pipe(Effect.mapError((error) => unwrapFailure(error))) } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.versions.select",
          spec: {
            operationId: "switchProjectVersion", summary: "Select an exact installed App engine and its recipe", tags: ["projects"],
            requestBody: { required: true, schema: { type: "object", required: ["version"], properties: {
              version: { type: "string", description: "An exact qualified installed engine version; tags and ranges are refused." },
            } } },
            responses: { 200: { description: "Project" }, 400: { description: "Invalid or unavailable engine" },
              404: { description: "No such Project" }, 409: { description: "Project cannot switch in its current lifecycle state" } },
          },
          method: "POST", path: "/projects/:projectId/version",
          access: { permissions: ["project.runtime.manage"], scope: { type: "project", projectIdParam: "projectId" } },
          handler: ({ params, body }: { params: Record<string, string>; body: unknown }) => present(Effect.gen(function* () {
              if (!projects) return unavailableProjectsResponse();
              const input = yield* evaluate(() => readBodyObject(body));
              if (typeof input.version !== "string") return yield* Effect.fail(new ZelavisProjectValidationError("An exact engine version is required."));
              return { status: 200, body: { project: yield* integration(() => projects!.switchVersion(params.projectId ?? "", input.version as string)) } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.retainedData.list",
          spec: {
            operationId: "listProjectRetainedData", summary: "List data a migration kept beside a Project's live data", tags: ["projects"],
            responses: { 200: { description: "Retained data" }, 404: { description: "No such Project" } },
          },
          method: "GET", path: "/projects/:projectId/retained-data",
          access: { permissions: ["project.view"], scope: { type: "project", projectIdParam: "projectId" } },
          handler: ({ params }: { params: Record<string, string> }) => present(Effect.gen(function* () {
              if (!projects) return unavailableProjectsResponse();
              return { status: 200, body: { retained: yield* integration(() => projects!.retainedData(params.projectId ?? "")) } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.retainedData.remove",
          spec: {
            operationId: "removeProjectRetainedData", summary: "Remove one directory of retained data, by its exact name. Irreversible.", tags: ["projects"],
            responses: { 200: { description: "Removed" }, 400: { description: "Not retained data, or a migration is unsettled" },
              404: { description: "No such Project" }, 409: { description: "The Project has an unfinished update" } },
          },
          method: "DELETE", path: "/projects/:projectId/retained-data/:name",
          access: { permissions: ["project.runtime.manage"], scope: { type: "project", projectIdParam: "projectId" } },
          handler: ({ params }: { params: Record<string, string> }) => present(Effect.gen(function* () {
              if (!projects) return unavailableProjectsResponse();
              yield* integration(() => projects!.removeRetainedData(params.projectId ?? "", params.name ?? ""));
              return { status: 200, body: { removed: params.name } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.create",
          spec: {
            operationId: "createProject",
            summary: "Create a Project from a recipe",
            tags: ["projects"],
            responses: {
              201: { description: "Project created" },
              400: { description: "Invalid Project" },
            },
          },
          method: "POST",
          path: "/projects",
          access: { permissions: ["projects.create"] },
          handler: ({ body, principal }: { body: unknown; principal?: HostOperationPrincipal }) => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
              const input = yield* evaluate(() => readBodyObject(body));
              if (input.runtimeKind !== undefined || input.isolationMode !== undefined) {
                return yield* Effect.fail(new ZelavisProjectValidationError(
                  "The server selects Project isolation from its policy and the recipe requirements.",
                ));
              }
              if (input.start !== undefined && typeof input.start !== "boolean") {
                return yield* Effect.fail(new ZelavisProjectValidationError("start must be true or false."));
              }
              const hasRecipeName = input.recipeName !== undefined;
              if (hasRecipeName) {
                if (typeof input.recipeName !== "string" || !input.recipeName.trim()) {
                  return yield* Effect.fail(new ZelavisProjectValidationError("recipeName must be a non-empty string."));
                }
                if (input.engineVersion !== undefined) {
                  return yield* Effect.fail(new ZelavisProjectValidationError("engineVersion cannot be combined with recipeName."));
                }
                for (const field of ["method", "softwareVersion"] as const) {
                  if (input[field] !== undefined && typeof input[field] !== "string") {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`${field} must be a string.`));
                  }
                }
                if (input.installHostPackages !== undefined && typeof input.installHostPackages !== "boolean") {
                  return yield* Effect.fail(new ZelavisProjectValidationError("installHostPackages must be true or false."));
                }
              } else {
                if (input.method !== undefined || input.softwareVersion !== undefined || input.installHostPackages !== undefined) {
                  return yield* Effect.fail(new ZelavisProjectValidationError("method, softwareVersion and installHostPackages require a recipeName."));
                }
                if (input.engineVersion !== undefined && !isExactVersion(input.engineVersion)) {
                  return yield* Effect.fail(new ZelavisProjectValidationError("Engine selection requires an exact version."));
                }
              }
              if (hasRecipeName && input.installHostPackages === true) {
                if (typeof input.name !== "string" || !input.name.trim()) return yield* Effect.fail(new ZelavisProjectValidationError("Project name is required."));
                const recipeName = (input.recipeName as string).trim();
                const recipe = (yield* integration(() => readProjectRecipes())).find((entry) => entry.service.kind === "app" && entry.service.name === recipeName);
                if (!recipe) return yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${recipeName}" was not found.`));
                const platform = projectInstallHost ? (yield* integration(() => projectInstallHost!())).platform : undefined;
                const sets = neededHostPackages(recipe.service.project?.hostPackages ?? [], recipe.service.project?.install, platform, typeof input.method === "string" ? input.method : undefined);
                if (sets.length) {
                  if (!hostOperations) return { status: 503, body: { error: "Host package installation requires the system installation's operation Agent. Update or repair the system installation, then retry." } };
                  const provisioned = yield* Effect.result(integration(() => provisionProjectHostPackages(hostOperations!, sets, principal)));
                  if (provisioned._tag === "Failure") return hostOperationErrorResponse(unwrapFailure(provisioned.failure));
                }
              }
              if (input.ownerProjectId !== undefined && (typeof input.ownerProjectId !== "string" || !input.ownerProjectId.trim())) {
                return yield* Effect.fail(new ZelavisProjectValidationError("ownerProjectId must be a non-empty string."));
              }
              const ownerProjectId = typeof input.ownerProjectId === "string" ? input.ownerProjectId.trim() : undefined;
              const createInput = hasRecipeName
                ? {
                    name: typeof input.name === "string" ? input.name : "",
                    ...(typeof input.id === "string" ? { id: input.id } : {}),
                    ...(ownerProjectId ? { ownerProjectId } : {}),
                    recipeName: (input.recipeName as string).trim(),
                    ...(typeof input.method === "string" ? { method: input.method } : {}),
                    ...(typeof input.softwareVersion === "string" ? { softwareVersion: input.softwareVersion } : {}),
                    ...(typeof input.start === "boolean" ? { start: input.start } : {}),
                  }
                : {
                    name: typeof input.name === "string" ? input.name : "",
                    ...(typeof input.id === "string" ? { id: input.id } : {}),
                    ...(ownerProjectId ? { ownerProjectId } : {}),
                    ...(input.engineVersion !== undefined ? { engineVersion: input.engineVersion as string } : {}),
                    ...(typeof input.start === "boolean" ? { start: input.start } : {}),
                  };
              const project = yield* integration(() => projects!.create(createInput));
              let defaultDomain: unknown;
              if (!ownerProjectId && projectDomains) {
                const assigned = yield* Effect.result(integration(() => projectDomains.assignDefaultSubdomain(project.id)));
                if (assigned._tag === "Success" && assigned.success) {
                  defaultDomain = assigned.success;
                } else if (assigned._tag === "Failure") {
                  yield* Effect.logWarning("Default Project subdomain assignment deferred", {
                    projectId: project.id,
                    error: describeFailure(assigned.failure),
                  });
                }
              }
              return { status: 201, body: { project, ...(defaultDomain ? { defaultDomain } : {}) } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.get",
          spec: {
            operationId: "getProject",
            summary: "Read one Project",
            tags: ["projects"],
            responses: {
              200: { description: "Project" },
              404: { description: "No such Project" },
            },
          },
          method: "GET",
          path: "/projects/:projectId",
          access: {
            permissions: ["project.view"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> })  => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
 return yield* Effect.gen(function* () {
              const project = yield* integration(() => projects.get(params.projectId ?? ""));
              if (!project) {
                throw new ZelavisProjectNotFoundError(
                  `Project "${params.projectId ?? ""}" was not found.`,
                );
              }
              return { status: 200, body: { project } };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return projectErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.projects.update",
          spec: {
            operationId: "updateProject",
            summary: "Update a Project's metadata",
            tags: ["projects"],
            responses: {
              200: { description: "Project updated" },
              400: { description: "Invalid Project update" },
              404: { description: "No such Project" },
            },
          },
          method: "PATCH",
          path: "/projects/:projectId",
          access: {
            permissions: ["project.settings.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params, body }: { params: Record<string, string>; body: unknown })  => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
 return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              return {
                status: 200,
                body: {
                  project: yield* integration(() => projects.update(params.projectId ?? "", {
                    name: typeof input.name === "string" ? input.name : "",
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return projectErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.projects.start",
          spec: {
            operationId: "startProject",
            summary: "Start a Project's runtime",
            tags: ["projects"],
            responses: {
              200: { description: "Project starting" },
              404: { description: "No such Project" },
            },
          },
          method: "POST",
          path: "/projects/:projectId/start",
          access: {
            permissions: ["project.runtime.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> })  => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
 return yield* Effect.gen(function* () {
              return {
                status: 200,
                body: { project: yield* integration(() => projects.start(params.projectId ?? "")) },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return projectErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.projects.stop",
          spec: {
            operationId: "stopProject",
            summary: "Stop a Project's runtime",
            tags: ["projects"],
            responses: {
              200: { description: "Project stopping" },
              404: { description: "No such Project" },
            },
          },
          method: "POST",
          path: "/projects/:projectId/stop",
          access: {
            permissions: ["project.runtime.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> })  => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
 return yield* Effect.gen(function* () {
              return {
                status: 200,
                body: { project: yield* integration(() => projects.stop(params.projectId ?? "")) },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return projectErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.projects.restart",
          spec: {
            operationId: "restartProject",
            summary: "Restart a Project's runtime",
            tags: ["projects"],
            responses: {
              200: { description: "Project restarting" },
              404: { description: "No such Project" },
            },
          },
          method: "POST",
          path: "/projects/:projectId/restart",
          access: {
            permissions: ["project.runtime.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> })  => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
 return yield* Effect.gen(function* () {
              return {
                status: 200,
                body: { project: yield* integration(() => projects.restart(params.projectId ?? "")) },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return projectErrorResponse(error);
            })));
})),
        },
        {
          id: "runtime.projects.upgrade",
          spec: {
            operationId: "upgradeProject",
            summary: "Update a managed app integration or upgrade a Zelavis App engine without stopping supported Projects",
            tags: ["projects"],
            requestBody: {
              required: false,
              schema: {
                type: "object",
                properties: {
                  recipeName: {
                    type: "string",
                    description: "The recipe to move to. Defaults to the Project's own recipe.",
                  },
                  engineVersion: { type: "string", description: "Exact installed native App engine; defaults to the latest qualified engine." },
                  restart: { type: "boolean", description: "Stop a running Project that cannot be upgraded live, and start it again afterwards." },
                  async: { type: "boolean", description: "Start the upgrade in the background and return immediately with live upgrade status." },
                },
              },
            },
            responses: {
              200: { description: "Project upgraded" },
              202: { description: "Project upgrade started in the background" },
              400: { description: "Recipe not shipped, or not usable for this Project" },
              404: { description: "No such Project" },
              409: { description: "Project cannot upgrade in its current lifecycle state, or already uses that selection" },
            },
          },
          method: "POST",
          path: "/projects/:projectId/upgrade",
          access: {
            permissions: ["project.runtime.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({
            body,
            params,
          }: {
            body: unknown;
            params: Record<string, string>;
          }) => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
            const input = yield* evaluate(() => body === undefined || body === null || body === "" ? {} : readBodyObject(body));
            for (const key of Object.keys(input)) {
              if (!["recipeName", "engineVersion", "restart", "async", "dataLayoutOnly"].includes(key)) {
                return yield* Effect.fail(new ZelavisProjectValidationError(`Unknown upgrade option "${key}".`));
              }
            }
            if (input.recipeName !== undefined && (typeof input.recipeName !== "string" || !input.recipeName.trim())) {
              return yield* Effect.fail(new ZelavisProjectValidationError("recipeName must be a non-empty string."));
            }
            if (input.engineVersion !== undefined && !isExactVersion(input.engineVersion)) {
              return yield* Effect.fail(new ZelavisProjectValidationError("Engine selection requires an exact version."));
            }
            if (input.restart !== undefined && typeof input.restart !== "boolean") {
              return yield* Effect.fail(new ZelavisProjectValidationError("restart must be true or false."));
            }
            if (input.async !== undefined && typeof input.async !== "boolean") {
              return yield* Effect.fail(new ZelavisProjectValidationError("async must be true or false."));
            }
            if (input.dataLayoutOnly !== undefined && typeof input.dataLayoutOnly !== "boolean") {
              return yield* Effect.fail(new ZelavisProjectValidationError("dataLayoutOnly must be true or false."));
            }
            const recipeName = typeof input.recipeName === "string" ? input.recipeName.trim() : undefined;
            const asyncMode = input.async === true;
            return {
              status: asyncMode ? 202 : 200,
              body: {
                project: yield* integration(() => projects!.upgrade(params.projectId ?? "", {
                  ...(recipeName ? { recipeName } : {}),
                  ...(input.restart === true ? { restart: true } : {}),
                  ...(asyncMode ? { async: true } : {}),
                  ...(input.dataLayoutOnly !== undefined ? { dataLayoutOnly: input.dataLayoutOnly as boolean } : {}),
                  ...(input.engineVersion !== undefined ? { engineVersion: input.engineVersion as string } : {}),
                })),
              },
            };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.updatePolicy.read",
          spec: {
            operationId: "getProjectUpdatePolicy",
            summary: "Read a Project's automatic recipe update policy",
            tags: ["projects"],
            responses: {
              200: { description: "Project update policy" },
              404: { description: "No such Project" },
            },
          },
          method: "GET",
          path: "/projects/:projectId/update-policy",
          access: {
            permissions: ["project.view"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> }) => present(Effect.gen(function* () {
            if (!projects) return unavailableProjectsResponse();
            return {
              status: 200,
              body: { policy: yield* integration(() => projects.updatePolicy(params.projectId ?? "")) },
            };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.updatePolicy.set",
          spec: {
            operationId: "setProjectUpdatePolicy",
            summary: "Configure a Project's automatic recipe update policy",
            tags: ["projects"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["mode"],
                properties: {
                  mode: { type: "string", enum: ["manual", "auto"] },
                  channel: { type: "string", enum: ["patch", "minor"] },
                  window: {
                    type: "object",
                    required: ["startHourUtc", "endHourUtc"],
                    properties: {
                      startHourUtc: { type: "integer", minimum: 0, maximum: 23 },
                      endHourUtc: { type: "integer", minimum: 0, maximum: 23 },
                    },
                  },
                },
              },
            },
            responses: {
              200: { description: "Saved Project update policy" },
              400: { description: "Invalid update policy" },
              404: { description: "No such Project" },
            },
          },
          method: "PUT",
          path: "/projects/:projectId/update-policy",
          access: {
            permissions: ["project.runtime.manage"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ body, params }: { body: unknown; params: Record<string, string> }) => present(Effect.gen(function* () {
            if (!projects) return unavailableProjectsResponse();
            const policy = yield* evaluate(() => normalizeProjectUpdatePolicy(body));
            return {
              status: 200,
              body: { policy: yield* integration(() => projects.setUpdatePolicy(params.projectId ?? "", policy)) },
            };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.firecrackerMigration.get",
          method: "GET",
          path: "/projects/:projectId/firecracker-migration",
          access: { permissions: ["project.view"], scope: { type: "project", projectIdParam: "projectId" } },
          spec: { operationId: "getProjectFirecrackerMigration", summary: "Read the Project's automatic Firecracker migration status", tags: ["projects"], responses: { 200: { description: "Firecracker migration policy and status" } } },
          handler: ({ params }: { params: Record<string, string> }) => present(Effect.gen(function* () {
            if (!projects) return unavailableProjectsResponse();
            return { status: 200, body: yield* integration(() => projects.firecrackerMigration(params.projectId ?? "")) };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.firecrackerMigration.set",
          method: "PUT",
          path: "/projects/:projectId/firecracker-migration",
          access: { permissions: ["project.runtime.manage"], scope: { type: "project", projectIdParam: "projectId" } },
          spec: {
            operationId: "setProjectFirecrackerMigration", summary: "Opt a Project into Firecracker migration during a UTC maintenance window", tags: ["projects"],
            requestBody: { required: true, schema: { type: "object", required: ["enabled"], properties: {
              enabled: { type: "boolean" }, window: { type: "object", required: ["startHourUtc", "endHourUtc"], properties: {
                startHourUtc: { type: "integer", minimum: 0, maximum: 23 }, endHourUtc: { type: "integer", minimum: 0, maximum: 23 },
              } },
            } } },
            responses: { 200: { description: "Saved Firecracker migration policy" }, 400: { description: "Invalid policy" }, 409: { description: "Migration unavailable" } },
          },
          handler: ({ body, params }: { body: unknown; params: Record<string, string> }) => present(Effect.gen(function* () {
            if (!projects) return unavailableProjectsResponse();
            const migration = yield* integration(() => projects.setFirecrackerMigration(params.projectId ?? "", body as FirecrackerMigrationPolicy));
            return { status: 200, body: { migration } };
          }).pipe(Effect.catch(error => Effect.succeed(projectErrorResponse(unwrapFailure(error)))))),
        },
        {
          id: "runtime.projects.logs",
          spec: {
            operationId: "getProjectLogs",
            summary: "Read a Project's recent runtime logs",
            tags: ["projects"],
            responses: {
              200: { description: "Log lines" },
              404: { description: "No such Project" },
            },
          },
          method: "GET",
          path: "/projects/:projectId/logs",
          access: {
            permissions: ["project.logs.read"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> })  => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
 return yield* Effect.gen(function* () {
              return {
                status: 200,
                body: { logs: yield* integration(() => projects.logs(params.projectId ?? "")) },
              };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return projectErrorResponse(error);
            })));
})),
        },
        ...createProjectGatewayRoutes({
          projects,
          fabric,
          unavailableProjectsResponse,
          projectErrorResponse,
        }),
        {
          id: "runtime.projects.prunePreviews",
          spec: {
            operationId: "pruneExpiredProjectPreviews",
            summary: "Delete expired preview branch Projects through the complete deletion pipeline",
            tags: ["projects"],
            requestBody: {
              required: false,
              schema: {
                type: "object",
                properties: {
                  dryRun: { type: "boolean", description: "Report expired previews without deleting them" },
                  now: { type: "string", description: "Optional ISO-8601 reference timestamp" },
                },
              },
            },
            responses: {
              200: { description: "Expired preview pruning summary" },
              400: { description: "Invalid prune parameters" },
            },
          },
          method: "POST",
          path: "/projects/previews/prune",
          access: {
            permissions: ["project.delete"],
            scope: { type: "system" },
          },
          handler: ({ body }: { body: unknown }) => present(Effect.gen(function* () {
            if (!projects) return unavailableProjectsResponse();
            return yield* Effect.gen(function* () {
              const input = isRecord(body) ? body : {};
              const result = yield* integration(() => projects.pruneExpiredPreviews({
                ...(typeof input.dryRun === "boolean" ? { dryRun: input.dryRun } : {}),
                ...(typeof input.now === "string" ? { now: input.now } : {}),
              }));
              return { status: 200, body: result };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(projectErrorResponse(unwrapFailure(Cause.squash(cause))))));
          })),
        },
        {
          id: "runtime.projects.clone",
          spec: {
            operationId: "cloneProject",
            summary: "Clone a Project over verified backup/restore into a new isolated Project or preview branch",
            tags: ["projects"],
            pathParams: {
              projectId: { type: "string", required: true, description: "Source Project identifier" },
            },
            requestBody: {
              required: false,
              schema: {
                type: "object",
                properties: {
                  id: { type: "string", description: "Optional explicit ID for the cloned Project" },
                  name: { type: "string", description: "Display name for the cloned Project" },
                  branch: { type: "string", description: "Optional preview branch label" },
                  ttlMs: { type: "integer", description: "Relative preview lifetime in milliseconds" },
                  expiresAt: { type: "string", description: "Explicit future ISO-8601 expiry timestamp" },
                  mask: { type: "array", description: "Explicit field masking rules ({ collection, fields, strategy?, tenantId? })" },
                  includeMedia: { type: "boolean", description: "Copy stored media files (default true)" },
                  pauseWorkloads: { type: "boolean", description: "Pause copied jobs, schedules, and webhooks (default true)" },
                  start: { type: "boolean", description: "Start the cloned Project immediately (default true)" },
                },
              },
            },
            responses: {
              201: { description: "Project cloned successfully" },
              400: { description: "Invalid clone configuration" },
              403: { description: "Missing project.view on source Project or projects.create" },
              404: { description: "Source Project not found" },
              409: { description: "Target Project ID already exists or source Project cannot be cloned" },
            },
          },
          method: "POST",
          path: "/projects/:projectId/clone",
          access: {
            permissions: ["project.view"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params, body, principal }: { params: Record<string, string>; body: unknown; principal?: ZelavisPrincipal }) => present(Effect.gen(function* () {
            if (!projects) return unavailableProjectsResponse();
            if (!principalHasPermission(principal, "projects.create")) {
              return { status: 403, body: { error: "Missing required permissions: projects.create." } };
            }
            return yield* Effect.gen(function* () {
              const project = yield* integration(() => projects.clone(params.projectId ?? "", body as Parameters<ZelavisProjectManager["clone"]>[1]));
              return { status: 201, body: { project } };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(projectErrorResponse(unwrapFailure(Cause.squash(cause))))));
          })),
        },
        {
          id: "runtime.projects.remove",
          spec: {
            operationId: "deleteProject",
            summary: "Delete a Project and its runtime state",
            tags: ["projects"],
            responses: {
              204: { description: "Deletion started" },
              404: { description: "No such Project" },
            },
          },
          method: "DELETE",
          path: "/projects/:projectId",
          access: {
            permissions: ["project.delete"],
            scope: { type: "project", projectIdParam: "projectId" },
          },
          handler: ({ params }: { params: Record<string, string> })  => present(Effect.gen(function* () {
            if (!projects) {
              return unavailableProjectsResponse();
            }
 return yield* Effect.gen(function* () {
              const deleted = yield* integration(() => projects.remove(params.projectId ?? ""));
              if (!deleted) {
                throw new ZelavisProjectNotFoundError(
                  `Project "${params.projectId ?? ""}" was not found.`,
                );
              }
              return { status: 200, body: { deleted: true } };
            }).pipe(Effect.catchCause((cause) => Effect.gen(function* () {
 const error = unwrapFailure(Cause.squash(cause));
              return projectErrorResponse(error);
            })));
})),
        },
    ],
    ...(leaseCapability === undefined ? {} : { authenticators: [createLeaseCapabilityAuthenticator(leaseCapability)] }),
  });

  }));
}

function synthesizeFrontendAppService(
  frontend: ZelavisPlatformFrontend,
): Promise<ZelavisRuntimeService | undefined> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisRuntimeService | undefined, IntegrationFailure> {
  // A frontend that ships no assets serves everything from its own routes, so
  // there is nothing to mount.
  if (!frontend.bundleStore) {
    return undefined;
  }

  return (yield* integrationValue(synthesizeServiceAppService({
    service: frontend.service as any,
    bundleStore: frontend.bundleStore,
    effectiveMount: "/",
  })));
}));
  }

function stripFrontendServiceFields(
  frontendService: ZelavisRuntimeService<any>,
): ZelavisRuntimeService<any> {
  const { app: _app, ...rest } = frontendService as ZelavisRuntimeService<any> & {
    app?: unknown;
  };
  return {
    ...rest,
  };
}

function endpointGroupFromRuntimeComponent(
  component: ZelavisRuntimeService<any>,
  origin: ZelavisEndpointGroup<any>["origin"],
): ZelavisEndpointGroup<any> {
  return {
    ...endpointGroupFromService(component),
    origin,
  };
}

function createServicePrefixes(
  services: readonly ZelavisRuntimeService<any>[],
  options: {
    rootPath: string;
    mountPrefix: string;
    apiPrefix: string;
    apiVersion: string;
    overrides?: Record<string, string>;
    /**
     * Services serving this installation's face, by name.
     *
     * Passed in rather than matched against a known name: the Platform serves
     * whichever frontend it was given, and a frontend from the marketplace has
     * to mount the same way the first-party one does.
     */
    frontendServiceNames?: readonly string[];
  },
): Record<string, string> {
  const prefixes: Record<string, string> = {};
  const mountAtRoot = options.mountPrefix === "/";
  const frontendServices = new Set(options.frontendServiceNames ?? []);
  const namespaceOwners = new Map<string, string>();

  for (const service of services) {
    if (service.namespace) {
      const previous = namespaceOwners.get(service.namespace);
      if (previous && previous !== service.name) {
        throw new TypeError(`Plugin namespace "${service.namespace}" is already owned by "${previous}"; "${service.name}" cannot claim it.`);
      }
      namespaceOwners.set(service.namespace, service.name);
    }
    if (service.name === "@zelavis/frontend") {
      prefixes[service.name] = "/";
      continue;
    }

    if (frontendServices.has(service.name) && !service.namespace) {
      prefixes[service.name] = mountAtRoot ? options.rootPath : "/";
      continue;
    }

    if (service.name === "zelavis-domain-challenge") {
      // Leave the route's declared path verbatim under whatever the
      // global mount prefix is. In typical hosting setups (website
      // enabled → mountPrefix `/`) the challenge ends up at the
      // literal well-known path. In path-only-API setups (no
      // website, mountPrefix `/zelavis`) it lands at
      // `/zelavis/.well-known/zelavis-challenge/...`; operators in
      // that mode can pass a matching `challengePath` to the
      // verifier, or — more practically — enable the website service
      // when they want HTTP-01 verification.
      prefixes[service.name] = "/";
      continue;
    }

    const servicePath = service.basePath ?? service.name;
    prefixes[service.name] = mountAtRoot
      ? joinPathParts(
          options.rootPath,
          options.apiPrefix,
          options.apiVersion,
          servicePath,
        )
      : joinPathParts(options.apiPrefix, options.apiVersion, servicePath);
  }

  return {
    ...prefixes,
    ...options.overrides,
  };
}

function createEndpointGroupPrefixes(
  endpointGroups: readonly ZelavisEndpointGroup<any>[],
  options: {
    rootPath: string;
    mountPrefix: string;
    apiPrefix: string;
    apiVersion: string;
  },
): Record<string, string> {
  const mountAtRoot = options.mountPrefix === "/";
  return Object.fromEntries(
    endpointGroups.map((endpointGroup) => [
      endpointGroup.id,
      // A frontend's synthesized app group declares its own mount (`/` or
      // `/apps/<name>`); nesting it under the API prefix would hide it there.
      endpointGroup.origin.type === "frontend"
        ? joinPathParts("/", endpointGroup.basePath)
        : mountAtRoot
        ? joinPathParts(
            options.rootPath,
            options.apiPrefix,
            options.apiVersion,
            endpointGroup.basePath,
          )
        : joinPathParts(
            options.apiPrefix,
            options.apiVersion,
            endpointGroup.basePath,
          ),
    ]),
  );
}

export function zelavis(
  options: ZelavisServerOptions = {},
): Promise<ZelavisRuntime> {
  return present(
    Effect.scoped(
      Effect.gen(function* () {
        let ready = false;
        const compositionOptions = options as ZelavisRuntimeCompositionOptions;
        const rootPath = normalizePath(options.rootPath, "/zelavis");
        const apiPrefix = normalizePath(options.api?.prefix, "/api");
        const apiVersion = normalizePathPart(options.api?.version ?? "v1");
        // Resolved before the management core, which needs the paths this frontend
        // claims and the design tokens it supplies. The frontend needs the runtime
        // configuration in return, so it receives a thunk rather than the document —
        // a frontend reads it when serving a request, long after composition.
        let runtimeManagement: ZelavisRuntimeManagementCore | undefined;
        // Set once the runtime is mounted; a frontend calls it while serving, never during composition.
        let mountedFetch: ZelavisServerFetchHandler | undefined;
        const platformFrontend = yield* integration(() =>
          resolvePlatformFrontend(options.frontend, {
            rootPath,
            apiBasePath: joinPathParts(rootPath, apiPrefix, apiVersion),
            fetch: (request) => mountedFetch
              ? mountedFetch(request)
              : Promise.reject(new Error("The Platform was called before composition finished.")),
            createRuntimeConfig: () => {
              return present(
                Effect.gen(function* () {
                  if (!runtimeManagement) {
                    return yield* new IntegrationFailure(
                      new Error(
                        "The runtime configuration was requested before composition finished.",
                      ),
                    );
                  }
                  return yield* integration(() =>
                    runtimeManagement!.createRuntimeConfig(),
                  );
                }),
              );
            },
          }),
        );

        const baseServiceRegistry =
          compositionOptions.serviceRegistry?.catalog !== undefined
            ? yield* integration(() =>
                loadConfiguredServiceRegistryModules(
                  compositionOptions.serviceRegistry!.catalog!,
                  compositionOptions.serviceRegistry!.importer,
                  compositionOptions.serviceRegistry!.manifestResolver,
                ),
              )
            : defaultDashboardServiceRegistry;
        // Reserve native subsystem names and the identities the host selected
        // from its distribution or assigned to its frontend.
        const protectedPackageNames = protectedServiceNames(
          baseServiceRegistry,
          platformFrontend?.service.name,
        );
        const systemStore = options.systemStore ?? createMemorySystemStore();
        yield* Effect.addFinalizer(() =>
          ready
            ? Effect.void
            : integration(() => systemStore.close?.()).pipe(Effect.orDie),
        );
        const apiUsage = yield* createRuntimeApiUsage(systemStore);
        const serviceRegistryStore = resolveServiceRegistryStore(
          compositionOptions.serviceRegistry,
          createSystemStoreServiceRegistryStore(systemStore),
        );
        const initialServiceRegistryState = yield* integration(() =>
          readInitialServiceRegistryState(serviceRegistryStore),
        );
        const storedServiceRegistry = yield* integration(() =>
          loadStoredServiceRegistryModules(
            initialServiceRegistryState,
            compositionOptions.serviceRegistry?.importer,
            compositionOptions.serviceRegistry?.manifestResolver,
          ),
        );
        // Loaded through the same importer and manifest resolver as everything else,
        // so a package dropped into the folder is subject to the same validation as
        // one installed through the registry endpoints.
        const discoveredServiceRegistry: Readonly<
          ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>
        >[] = [];
        for (const entry of compositionOptions.serviceRegistry?.discovered ??
          []) {
          // Refused before loading: mutable operator packages cannot silently
          // shadow identities selected from the immutable distribution.
          const declaredName =
            typeof entry.manifest?.name === "string"
              ? entry.manifest.name
              : undefined;
          if (declaredName && protectedPackageNames.has(declaredName)) {
            console.warn(
              `Zelavis skipped product service "${declaredName}": that reserved service identity cannot be shadowed by a mutable package source.`,
            );
            continue;
          }
          // A capability owner may be a bare service name or a package, so the wrong
          // one of the two is valid, owns nothing, and produces no error — the
          // extension simply never appears where it was meant to. Loaded anyway,
          // because the rest of the package is fine and refusing it would turn a
          // typo into a service that will not start.
          for (const mistake of misscopedExtensionOwners(
            { capabilities: entry.manifest?.zelavis?.capabilities },
            new Set([
              ...baseServiceRegistry.map((candidate) => candidate.service.name),
              ...storedServiceRegistry.map(
                (candidate) => candidate.service.name,
              ),
            ]),
          )) {
            console.warn(
              `Zelavis service "${declaredName ?? "(unnamed)"}" declares ${mistake.capabilities
                .map((capability) => `"${mistake.declared}:${capability}"`)
                .join(
                  ", ",
                )}, but no service is called "${mistake.declared}". ` +
                `The service it extends is "${mistake.intended}", so nothing will list it until the capability names that instead.`,
            );
          }
          yield* integration(() =>
            loadServiceRegistry<ZelavisServiceSetupContext>([entry], {
              importer: compositionOptions.serviceRegistry?.importer,
              ...(compositionOptions.serviceRegistry?.manifestResolver
                ? {
                    manifestResolver:
                      compositionOptions.serviceRegistry.manifestResolver,
                  }
                : {}),
            }),
          ).pipe(
            Effect.tap((loaded) =>
              Effect.sync(() => {
                discoveredServiceRegistry.push(
                  ...loaded.map(asExtensionScoped),
                );
              }),
            ),
            Effect.catch((error) =>
              Effect.sync(() => {
                console.warn(
                  `Zelavis could not load product service ${entry.specifier}: ${String(unwrapFailure(error))}`,
                );
              }),
            ),
          );
        }
        // A dropped-in package must not take over a name the installation composed
        // itself: shadowing `@zelavis/auth` from the folder would replace the
        // Platform's own auth with whatever was on disk. Discovered packages come
        // before stored ones, so the folder wins a name both hold.
        const serviceRegistry = mergeServiceRegistry(
          baseServiceRegistry,
          [...discoveredServiceRegistry, ...storedServiceRegistry],
          initialServiceRegistryState,
        ).map((entry) =>
          entry.service.name === "@zelavis/auth" &&
          options.subsystems?.auth === false
            ? Object.freeze({ ...entry, status: "available" as const })
            : entry,
        );
        // What the composition took from the store and nowhere else: a package the
        // installation composed itself, or one dropped into the folder, keeps its name.
        const composedElsewhere = new Set([
          ...baseServiceRegistry.filter((entry) => !isCatalogueListing(entry)),
          ...discoveredServiceRegistry,
        ].map((entry) => entry.service.name));
        const installedServiceNames: ReadonlySet<string> = new Set(
          storedServiceRegistry.map((entry) => entry.service.name).filter((name) => !composedElsewhere.has(name)),
        );
        const listedServiceVersions: ReadonlyMap<string, string> = new Map(
          baseServiceRegistry.filter(isCatalogueListing).flatMap((entry) =>
            entry.service.version ? [[entry.service.name, entry.service.version] as const] : []),
        );
        // Set once the management core exists, which the Project manager is created before.
        let acquireListedRecipe: ((serviceName: string) => Promise<boolean>) | undefined;
        // Recipes installed after composition are read from the registry store, so
        // a Project can be created from one without restarting the Platform.
        const readServiceRegistry = () =>
          resolveLiveServiceRegistry({
            composed: serviceRegistry,
            installed: installedServiceNames,
            store: serviceRegistryStore,
            importer: compositionOptions.serviceRegistry?.importer,
            manifestResolver: compositionOptions.serviceRegistry?.manifestResolver,
          });
        // A Project runtime composes the same subsystems as the Platform. Only the
        // home of its identity data differs: its own database, not the System Store.
        const projectRole = options.role === "project";
        const databaseSubsystem = yield* integration(() =>
          resolveDatabaseSubsystem(options.subsystems?.database, systemStore),
        );
        yield* Effect.addFinalizer(() =>
          ready
            ? Effect.void
            : integration(() => databaseSubsystem?.close?.()).pipe(
                Effect.orDie,
              ),
        );
        const identityDatabaseSubsystem = yield* integration(() =>
          resolveDatabaseSubsystem(options.subsystems?.identityDatabase, systemStore),
        );
        yield* Effect.addFinalizer(() =>
          ready
            ? Effect.void
            : integration(() => identityDatabaseSubsystem?.close?.()).pipe(
                Effect.orDie,
              ),
        );
        const databaseEndpointGroups = databaseSubsystem
          ? defineDatabaseEndpointGroups(databaseSubsystem.api)
          : [];
        const resolvedDatabaseApi = databaseSubsystem?.api;
        const authOption = options.subsystems?.auth;
        // Each runtime sends its own mail from its own System Store: an App's
        // settings and queue are never the Platform's.
        const emailOption = options.subsystems?.email;
        const emailSubsystem = emailOption === false
          ? undefined
          : createEmailSubsystem({
              store: systemStore,
              authority: projectRole ? "project" : "platform",
              ...(projectRole && typeof options.serviceContext?.platform?.metadata.projectId === "string"
                ? { projectId: options.serviceContext.platform.metadata.projectId }
                : {}),
              ...(emailOption?.send ? { send: emailOption.send } : {}),
              ...(emailOption?.now ? { now: emailOption.now } : {}),
            });
        // Zelavis Auth: one instance per runtime on its own database. The Platform's lives in the Platform identity
        // database, an App's in its Project database; a runtime with neither (embedded, tests) keeps it in memory,
        // which is for development only. Each carries the published Identity records its runtime holds.
        const authSubsystem: AuthSubsystem | undefined = authOption === false ? undefined : yield* Effect.gen(function* () {
          const home = projectRole ? resolvedDatabaseApi : identityDatabaseSubsystem?.api;
          const homeDatabase = home === undefined ? undefined : effectDatabaseOf(home);
          if (projectRole && homeDatabase === undefined) {
            return yield* new IntegrationFailure(
              new Error("A Project runtime requires a database for Auth. Configure the runtime's database subsystem with a storage directory."),
            );
          }
          const database = homeDatabase ?? (yield* memoryAuthDatabase(systemStore));
          const projectId = typeof options.serviceContext?.platform?.metadata.projectId === "string"
            ? options.serviceContext.platform.metadata.projectId
            : undefined;
          return yield* createAuthSubsystem({
            tenant: database.forTenant(AUTH_TENANT_ID),
            role: projectRole ? "project" : "platform",
            projectId,
            masterSecret: (projectRole ? compositionOptions[projectAuthSealingSecret] : undefined)
              ?? (yield* integration(() => loadPlatformMasterSecret(systemStore))),
            apiBase: joinPathParts(rootPath, apiPrefix, apiVersion),
            // Server-rendered dashboard documents also resolve the caller.
            dashboardPath: projectRole ? undefined : rootPath,
            options: authOption === true ? undefined : authOption,
            emailOutbox: emailSubsystem?.outbox,
            importFrom: projectRole ? projectDatabaseIdentitySource(database) : systemStoreIdentitySource(systemStore),
            // A host without staged releases runs this one for good.
            releaseCommitted: integration(() => compositionOptions[platformReleaseCommitted]?.() ?? true),
            bootstrapToken: options.bootstrap?.token ?? readOptionalProcessEnv("ZELAVIS_BOOTSTRAP_TOKEN"),
            environment: projectRole ? {} : readProcessEnvironment(),
            oauthProviders: collectOAuthProviders(serviceRegistry),
            onAccountRemoved: !projectRole && systemStore
              ? (accountId: string) => {
                  const ownerAssistant = createAssistantManager({ store: systemStore });
                  const ownerApprovals = createAssistantApprovalStore(systemStore);
                  return integration(() =>
                    ownerAssistant.deleteOwnerThreads(accountId, (threadId) =>
                      ownerApprovals.deleteForThread(threadId),
                    ),
                  ).pipe(Effect.asVoid);
                }
              : undefined,
            validateGrantScopes: (scopes) => Effect.gen(function* () {
              const ids = new Set(scopes.flatMap((scope) => scope.type === "project" && scope.projectId !== undefined ? [scope.projectId] : []));
              const names = new Set(scopes.flatMap((scope) => scope.type === "service" && scope.serviceName !== undefined ? [scope.serviceName] : []));
              if (ids.size > 0) {
                const manager = projects;
                if (!manager) return false;
                const available = yield* Effect.forEach(ids, (id) => integration(() => manager.view(id)), { concurrency: 4 });
                if (available.some((project) => !project || project.deletion)) return false;
              }
              if (names.size === 0) return true;
              const registry = yield* integration(readServiceRegistry);
              const installed = new Set(registry.filter(({ status }) => status === "installed").map(({ service }) => service.name));
              return [...names].every((name) => installed.has(name));
            }).pipe(Effect.orDie),
          }).pipe(Effect.mapError((failure) => new IntegrationFailure(failure)));
        });
        // The Platform's Auth finishes carrying published Identity records before the runtime serves; an App's
        // import runs in the background behind `503 auth_importing`.
        const runningAuth = authSubsystem === undefined
          ? undefined
          : yield* authSubsystem.auth.start().pipe(Effect.mapError((failure) => new IntegrationFailure(failure)));
        const stopAuth = runningAuth === undefined ? Effect.void : runningAuth.stop();
        yield* Effect.addFinalizer(() => (ready ? Effect.void : stopAuth));
        // A Project's face is the static frontend installed in its own services
        // folder, mounted at its root. Until one is installed the placeholder answers.
        const projectSiteFrontend = projectRole
          ? [...serviceRegistry]
              .filter(
                (entry) =>
                  entry.status === "installed" &&
                  isSiteFrontendService(entry.service),
              )
              // Deterministic when discovery finds several: declared order, then
              // name. Selecting through the registry keeps it to one.
              .sort(
                (left, right) =>
                  (left.order ?? Number.MAX_SAFE_INTEGER) -
                    (right.order ?? Number.MAX_SAFE_INTEGER) ||
                  left.service.name.localeCompare(right.service.name),
              )[0]?.service.name
          : undefined;
        const storageEndpointGroup = yield* integration(() =>
          resolveStorageEndpointGroup(options.subsystems?.storage, {
            rootPath,
            apiPrefix,
            apiVersion,
          }),
        );
        const workloadsSubsystem = yield* integration(() =>
          resolveWorkloadsSubsystem(
            options.subsystems?.workloads === false
              ? false
              : {
                  ...(typeof options.subsystems?.workloads === "object"
                    ? options.subsystems.workloads
                    : {}),
                  ...(resolvedDatabaseApi === undefined ? {} : { database: resolvedDatabaseApi }),
                  store:
                    (typeof options.subsystems?.workloads === "object"
                      ? options.subsystems.workloads.store
                      : undefined) ??
                    createSystemStoreWorkloadsStore(systemStore),
                },
          ),
        );
        // Durable entities are served where the database's writer is, with the `entity` workloads as handlers.
        const entityWorkloads = resolvedDatabaseApi && workloadsSubsystem
          ? serveDurableWorkloads(resolvedDatabaseApi, workloadsSubsystem.context)
          : undefined;
        yield* Effect.addFinalizer(() =>
          ready ? Effect.void : integration(() => entityWorkloads?.stop()).pipe(Effect.orDie),
        );
        const serviceDatabaseApi = resolvedDatabaseApi ?? options.subsystems?.servicesDatabase;
        const serviceMasterSecret = yield* integration(() => loadPlatformMasterSecret(systemStore));
        let serviceRuntimeFetch: ((request: Request, context: { principal: ZelavisPrincipal }) => Promise<Response>) | undefined;
        let appRuntimeDispatch: ((request: Request, context?: ZelavisServerExecutionContext) => Promise<Response>) | undefined;
        const appCapOpt = options.subsystems?.appCapabilities;
        const appCapabilitiesEnabled =
          appCapOpt === true ||
          typeof appCapOpt === "object" ||
          (appCapOpt !== false && projectRole);
        const configuredProjectId =
          (typeof appCapOpt === "object" ? appCapOpt.projectId : undefined) ??
          (typeof options.serviceContext?.platform?.metadata.projectId === "string"
            ? options.serviceContext.platform.metadata.projectId
            : undefined);
        const appCapabilitiesSubsystem = appCapabilitiesEnabled
          ? createAppCapabilitiesEndpointGroup({
              ...(typeof appCapOpt === "object" ? appCapOpt : {}),
              ...(configuredProjectId ? { projectId: configuredProjectId } : {}),
              appApiPrefix: joinPathParts(rootPath, apiPrefix, apiVersion, "app"),
              ...(resolvedDatabaseApi ? { database: resolvedDatabaseApi } : {}),
              ...(workloadsSubsystem ? { workloadsStore: workloadsSubsystem.context.store } : {}),
              ...(options.mcp?.allowedOrigins ? { allowedMcpOrigins: options.mcp.allowedOrigins } : {}),
              getRuntimeDispatch: () => appRuntimeDispatch,
            })
          : undefined;
        yield* Effect.addFinalizer(() =>
          ready ? Effect.void : integration(() => appCapabilitiesSubsystem?.context.close()).pipe(Effect.orDie),
        );
        const servicePrincipals = createServicePrincipals(systemStore, serviceMasterSecret, authSubsystem?.auth, projectRole);
        // Discovery cannot approve permissions. Keep such packages visible but inactive until an operator installs them.
        for (let i = 0; i < serviceRegistry.length; i++) {
          const entry = serviceRegistry[i]!;
          if (!entry.service.principal || entry.status !== "installed") {
            if (yield* servicePrincipals.read(entry.service.name)) yield* servicePrincipals.retire(entry.service.name);
            continue;
          }
          const principal = yield* servicePrincipals.view(entry.service);
          if (projectRole || !principal?.approved) {
            serviceRegistry[i] = Object.freeze({ ...entry, status: "available" as const });
            yield* mutateServiceRegistryEffect(serviceRegistryStore, entries => [
              ...entries.filter(row => row.name !== entry.service.name),
              { ...serializeServiceRegistryState([entry])[0]!, status: "available" as const },
            ]).pipe(Effect.mapError(error => new IntegrationFailure(error)));
          }
        }
        const activatedServices = yield* integration(() =>
          activateServiceRegistry(
            serviceRegistry,
            {
              rootPath,
              api: {
                prefix: apiPrefix,
                version: apiVersion,
                basePath: joinPathParts(rootPath, apiPrefix, apiVersion),
              },
              platform: createServiceSetupPlatformContext(
                options.serviceContext?.platform,
              ),
              core: {
                ...(serviceDatabaseApi
                  ? {
                      database: apiUsage.observe(
                        serviceDatabaseApi,
                        "database",
                      ),
                    }
                  : {}),
                ...(authSubsystem
                  ? {
                      auth: apiUsage.observe(
                        authSubsystem.service,
                        "auth",
                      ),
                    }
                  : {}),
                ...(storageEndpointGroup
                  ? {
                      storage: apiUsage.observe(
                        storageEndpointGroup.context.storage,
                        "storage",
                      ),
                    }
                  : {}),
                ...(workloadsSubsystem
                  ? {
                      workloads: apiUsage.observe(
                        workloadsSubsystem.context,
                        "workloads",
                      ),
                    }
                  : {}),
              },
            },
            {
              bundleStore: options.bundleStore,
              domainBindings: options.domainBindings,
              ...(projectSiteFrontend
                ? { siteFrontendName: projectSiteFrontend }
                : {}),
              // Scoped per service, so the namespace a plugin writes to is decided
              // here rather than by the plugin naming one for itself.
              serviceStore: (serviceName: string) =>
                createServiceStore(systemStore, serviceName),
              serviceSecrets: (serviceName: string) => createServiceSecrets(systemStore, serviceName, serviceMasterSecret),
              ...(!projectRole ? { serviceFetch: (serviceName: string) => (input: Request) => present(Effect.gen(function* () {
                if (!serviceRuntimeFetch) return Response.json({ error: "runtime_starting" }, { status: 503 });
                const request = input.clone();
                request.headers.delete("authorization");
                request.headers.delete("cookie");
                const requested = serviceRegistry.find(entry => entry.service.name === serviceName)?.service.principal?.permissions;
                const token = requested ? yield* servicePrincipals.token(serviceName) : undefined;
                if (token) request.headers.set("authorization", `Bearer ${token}`);
                const principal = (authSubsystem ? yield* authSubsystem.auth.authenticate(request) : undefined)
                  ?? { id: "anonymous", type: "anonymous" as const };
                // The native authenticator consumed the internal credential. Endpoint code receives only
                // the principal, so an echo route cannot give the sealed token back to its service.
                request.headers.delete("authorization");
                const scopedPrincipal = principal.type === "anonymous" ? principal : {
                  ...principal, permissions: principal.permissions?.filter(permission => requested?.includes(permission)), grants: [],
                };
                return yield* integration(() => serviceRuntimeFetch!(request, { principal: scopedPrincipal }));
              })) } : {}),
              // A plugin names the operations its manifest allows and nothing else; the broker still
              // authorizes the caller's own permissions for each one.
              ...(options.hostOperations
                ? { hostOperations: (_serviceName: string, allowed: readonly string[]) => scopeHostOperations(options.hostOperations!, allowed) }
                : {}),
            },
          ),
        );
        yield* apiUsage.flush;
        const serviceRuntimeServices = yield* Effect.forEach(
          activatedServices.services,
          (value) => integration(() => value),
          { concurrency: 4 },
        );
        const serviceEndpointGroups = yield* Effect.forEach(
          activatedServices.endpointGroups,
          (value) => integration(() => value),
          { concurrency: 4 },
        );
        const dashboardSettingsStore = resolveRuntimeSettingsStore(
          options.runtimeSettingsStore,
          createSystemStoreDashboardSettingsStore(systemStore),
        );
        const siteEnabled = options.subsystems?.site !== false;
        // Every installation serves something at its root, and what that is depends
        // on which installation it is.
        //
        // An installation that runs the dashboard *is* its own product: the dashboard
        // is its default frontend, so `/` leads there. A Project runtime has no such
        // default — it exists to host something that has not been chosen yet — so it
        // serves the placeholder until a Frontend is installed.
        //
        // Either way `/` answers, rather than returning the 404 that reads as a
        // broken installation.

        let runtimeConfigServices: readonly ZelavisRuntimeService<any>[] = [];
        // Filled in once mounting resolves them, and read at request time.
        let mountedRoutes: readonly ZelavisResolvedRoute[] | undefined;

        // A site frontend never receives this runtime's Auth cookies.
        const protectedCookieNames = authSubsystem?.cookieNames ?? [];

        const websiteService =
          !siteEnabled || projectSiteFrontend
            ? undefined
            : createProjectFrontendPlaceholderService({
                reservedPrefixes: [
                  rootPath,
                  joinPathParts(rootPath, apiPrefix),
                ],
                ...(options.role === "project" ? {} : { redirectTo: rootPath }),
                publicDomains: {
                  rootPath,
                  protectedCookieNames,
                  fetchSite: options.publicSiteFetch,
                  ...(options.domainBindings
                    ? { domainBindings: options.domainBindings }
                    : {}),
                  // Late-bound: the Project manager is composed after this service.
                  projects: () => projects,
                },
              });
        const deletionAssistant = systemStore
          ? createAssistantManager({ store: systemStore })
          : undefined;
        const edgeRoutes =
          options.edgeRoutes ??
          (systemStore
            ? createZelavisEdgeRouteStore({ store: systemStore })
            : undefined);
        const edgeCertificates =
          options.edgeCertificates ?? options.subsystems?.edgeCertificates;
        const isolationPolicyPermit = Semaphore.makeUnsafe(1);
        const isolation = systemStore && options.isolationHost
          ? createIsolationManager({ store: systemStore, host: options.isolationHost, policyMutationPermit: isolationPolicyPermit })
          : undefined;
        if (isolation) yield* integration(isolation.getPolicy);
        const projectRuntime = systemStore && options.isolationHost
          ? createIsolationRuntime({ store: systemStore, drivers: options.isolationHost.drivers })
          : options.projectRuntime;
        const appShardAllocations = createAppShardAllocationStore(systemStore);
        const appShardAuthority = createAppShardPlacementAuthority({
          store: systemStore,
          allocation: (projectId) => appShardAllocations.get(projectId),
          nodes: options.appShards?.nodes ?? (() => Promise.resolve([])),
        });
        const appShardActivation = createAppShardActivation({
          authority: appShardAuthority,
          dispatcher: () => options.projectDispatcher,
          leaseGuarded: options.projectLeases !== undefined,
        });
        const projectPlacementAuthority =
          options.subsystems?.fabric === false
            ? undefined
            : createProjectPlacementAuthority({
                store: systemStore,
                mayPlace: (projectId, nodeId) => {
                  return present(
                    Effect.gen(function* () {
                      const project = yield* integration(() =>
                        systemStore.get("projects", projectId),
                      );
                      if (!project || !fabricSubsystem) return false;
                      const node = yield* integration(() =>
                        fabricSubsystem.context.getNode(nodeId),
                      );
                      return (
                        node?.status === "ready" || node?.status === "degraded"
                      );
                    }),
                  );
                },
                ...(projectRuntime?.fencePrevious
                  ? {
                      fencePrevious: (previous: ProjectPlacementRecord) => {
                        const localNode = options.projectDispatcher?.localNodeId ?? "local";
                        if (
                          previous.nodeId !== localNode &&
                          options.projectLeases !== undefined &&
                          (previous.nodeId === options.projectLeases.nodeId ||
                            previous.nodeId === options.projectLeases.standbyNodeId)
                        ) {
                          // Remote lease-guarded Agents enforce local process fencing
                          // before accepting the next placement epoch, and cross-node
                          // writes are fenced by the writer-lease epoch.
                          return true;
                        }
                        return projectRuntime.fencePrevious!({
                          projectId: previous.projectId,
                          nodeId: previous.nodeId,
                          ownerSession: previous.ownerSession,
                          epoch: previous.epoch,
                        });
                      },
                    }
                  : {}),
              });
        // Operator DNS automation: built-in drivers from the host, then plugins declaring `zelavis/edge:dns`.
        const registrars = collectRegistrars(serviceRegistry, options.edgeRegistrars ?? []);
        for (const refusal of registrars.refused) yield* Effect.logWarning(refusal.code, { plugin: refusal.plugin, provider: refusal.name });
        const registrar = !projectRole && systemStore ? createRegistrarController({
          store: systemStore, masterSecret: yield* integration(() => loadPlatformMasterSecret(systemStore)), providers: registrars.providers,
        }) : undefined;
        yield* Effect.addFinalizer(() => ready ? Effect.void : integration(() => registrar?.close()).pipe(Effect.orDie));
        const dnsProviders = collectDnsProviders(serviceRegistry, options.edgeDnsProviders ?? []);
        for (const refusal of dnsProviders.refused) yield* Effect.logWarning(refusal.code, { plugin: refusal.plugin, provider: refusal.name });
        const edgeDns: EdgeDnsController | undefined = !projectRole && systemStore && edgeRoutes
          ? createEdgeDnsController({
              store: systemStore,
              masterSecret: yield* integration(() => loadPlatformMasterSecret(systemStore)),
              providers: dnsProviders.providers,
              // A zone is in use while a Project domain holds a hostname one label below it.
              zoneInUse: (apex) => integration(() => edgeRoutes.listHostnames()).pipe(Effect.map((hostnames) =>
                hostnames.some((row) => row.scope === "project" && row.host.endsWith(`.${apex}`) && !row.host.slice(0, -apex.length - 1).includes(".")))),
            })
          : undefined;
        if (edgeDns && edgeCertificates) {
          const attached = yield* Effect.result(integration(() => edgeCertificates.attachDns({
            dns: edgeDns.access, ...(options.edgeAuthoritativeTxt ? { authoritativeTxt: options.edgeAuthoritativeTxt } : {}),
          })));
          if (attached._tag === "Failure") yield* Effect.logWarning("edge.acme.dns01-cleanup-deferred", { error: describeFailure(attached.failure) });
          else if (attached.success.removed + attached.success.failed > 0) yield* Effect.logInfo("edge.acme.dns01-cleanup", attached.success);
        }
        const projectDns: ProjectDnsController | undefined = !projectRole && systemStore
          ? createProjectDnsController({
              store: systemStore,
              masterSecret: yield* integration(() => loadPlatformMasterSecret(systemStore)),
              providers: dnsProviders.providers,
              ...(edgeDns ? { policy: () => edgeDns.access.policy() } : {}),
            })
          : undefined;
        const projectDomains: ProjectDomainController | undefined = !projectRole && systemStore && edgeRoutes && projectRuntime
          ? createProjectDomainController({
              store: systemStore, routes: edgeRoutes, projects: () => projects,
              ingress: options.projectDomainIngress, manager: options.edge, certificates: edgeCertificates,
              ...(edgeDns ? { dns: edgeDns.access } : {}),
            })
          : undefined;
        const projects: ZelavisProjectManager | undefined =
          systemStore && projectRuntime
            ? yield* integration(() =>
                createProjectManager({
                  projectRecipes: readServiceRegistry,
                  acquireRecipe: (name) => acquireListedRecipe?.(name) ?? Promise.resolve(false),
                  listedRecipeVersion: (name) => listedServiceVersions.get(name),
                  store: systemStore,
                  runtime: projectRuntime,
                  firecrackerMigration: options.firecrackerMigration,
                  ...(options.edgePreviews
                    ? {
                        synchronizeIngress: (project) =>
                          options.edgePreviews!.synchronize(project),
                      }
                    : {}),
                  // Resolved lazily: Fabric is composed further down, after the
                  // Project manager it plans for. Reconciliation is deferred to match,
                  // because it runs once and a pass before Fabric exists would enforce
                  // nothing.
                  placement: () => fabricSubsystem?.context,
                  // Hosts must explicitly supply OCI execution.
                  installHost: options.projectInstallHost ?? (() => Promise.resolve({
                    drivers: ["js" as const],
                    requirements: provisionableRequirements(options.hostOperations !== undefined),
                  })),
                  ...(options.cloudCapacity
                    ? { capacityShortfall: (unplaced: number) => present(options.cloudCapacity!.observeShortfall(unplaced)) }
                    : {}),
                  ...(projectPlacementAuthority
                    ? { authoritativePlacement: projectPlacementAuthority }
                    : {}),
                  dispatch: () => ({
                    localNodeId: resolveLocalNodeId(options.subsystems?.fabric),
                    ...(options.projectDispatcher?.dispatchStart
                      ? {
                          dispatchStart:
                            options.projectDispatcher.dispatchStart,
                        }
                      : {}),
                    ...(options.projectDispatcher?.authorizeDispatch
                      ? {
                          authorizeDispatch:
                            options.projectDispatcher.authorizeDispatch,
                        }
                      : {}),
                    ...(options.projectDispatcher?.dispatchLeaseFenced
                      ? {
                          dispatchLeaseFenced:
                            options.projectDispatcher.dispatchLeaseFenced,
                        }
                      : {}),
                    ...(options.projectDispatcher?.dispatchStartFenced
                      ? {
                          dispatchStartFenced:
                            options.projectDispatcher.dispatchStartFenced,
                        }
                      : {}),
                    ...(options.projectDispatcher?.dispatchStopFenced
                      ? {
                          dispatchStopFenced:
                            options.projectDispatcher.dispatchStopFenced,
                        }
                      : {}),
                    ...(options.projectDispatcher?.dispatchStandbyFenced
                      ? { dispatchStandbyFenced: options.projectDispatcher.dispatchStandbyFenced }
                      : {}),
                    ...(options.projectDispatcher?.dispatchStandbyStopFenced
                      ? { dispatchStandbyStopFenced: options.projectDispatcher.dispatchStandbyStopFenced }
                      : {}),
                    ...(options.projectDispatcher?.dispatchRoute
                      ? { dispatchRoute: options.projectDispatcher.dispatchRoute }
                      : {}),
                  }),
                  ...(options.projectLeases
                    ? {
                        leaseGuard: {
                          nodeId: options.projectLeases.nodeId,
                          standbyNodeId: options.projectLeases.standbyNodeId,
                          environment: options.projectLeases.environment,
                          standbys: createProjectStandbyStore(systemStore),
                          leases: systemStoreLeaseStore(systemStore),
                        },
                      }
                    : {}),
                  ...(options.appShardEnvironment ? { appShardEnvironment: options.appShardEnvironment } : {}),
                  autoReconcile: false,
                  ...(isolation ? {
                    dockerEnabled: () => present(integration(isolation.getPolicy).pipe(Effect.map(policy => policy.docker))),
                    isolationCapabilities: isolation.projectCapabilities,
                    sampleReplicaLoad: options.isolationHost?.sampleReplicaLoad,
                    remoteHttpReplicas: options.isolationHost?.remoteHttpReplicas,
                    resolveRuntimeIsolationMode: isolation.resolveProjectIsolationMode,
                    isolationPolicyPermit,
                  } : {}),
                  cleanupParticipants: [
                    ...(options.firecrackerMigration?.cleanupSource ? [{
                      id: "firecracker-migration-source",
                      cleanup: (project: Readonly<ZelavisProjectRecord>) => project.firecrackerMigration?.status === "migrated"
                        ? options.firecrackerMigration!.cleanupSource!(project) : Promise.resolve(),
                    }] : []),
                    ...(options.edgePreviews
                      ? [
                          {
                            id: "edge-preview",
                            cleanup: (
                              project: Readonly<ZelavisProjectRecord>,
                            ) => options.edgePreviews!.remove(project.id),
                          },
                        ]
                      : []),
                    {
                      id: "project-placement-authority",
                      cleanup: (project: Readonly<ZelavisProjectRecord>) =>
                        deleteProjectPlacementAuthority(
                          systemStore,
                          project.id,
                        ),
                    },
                    {
                      id: "app-data-placement",
                      cleanup: (project: Readonly<ZelavisProjectRecord>) =>
                        present(
                          Effect.gen(function* () {
                            yield* integration(() => appShardActivation.revokeAll(project.id));
                            yield* integration(() => deleteAppShardPlacementLedger(systemStore, project.id));
                          }),
                        ),
                    },
                    {
                      id: "app-data-allocation",
                      cleanup: (project: Readonly<ZelavisProjectRecord>) =>
                        deleteAppShardAllocation(systemStore, project.id),
                    },
                    {
                      id: "project-writer-lease",
                      cleanup: (project: Readonly<ZelavisProjectRecord>) =>
                        deleteProjectWriterLease(systemStore, project.id),
                    },
                    {
                      id: "project-standby",
                      cleanup: (project: Readonly<ZelavisProjectRecord>) =>
                        deleteProjectStandby(systemStore, project.id),
                    },
                    ...(systemStore
                      ? [
                          {
                            id: "assistant-provider",
                            cleanup: (
                              project: Readonly<ZelavisProjectRecord>,
                            ) =>
                              removeProjectAssistantProvider(
                                systemStore,
                                project.id,
                              ),
                          },
                        ]
                      : []),
                    ...(deletionAssistant
                      ? [
                          {
                            id: "assistant-threads",
                            cleanup: (
                              project: Readonly<ZelavisProjectRecord>,
                            ) =>
                              deletionAssistant
                                .deleteProjectThreads(project.id, (threadId) =>
                                  createAssistantApprovalStore(
                                    systemStore!,
                                  ).deleteForThread(threadId),
                                )
                                .then(() => undefined),
                          },
                        ]
                      : []),
                    ...(options.domainBindings
                      ? [
                          {
                            id: "domain-bindings",
                            cleanup: (
                              project: Readonly<ZelavisProjectRecord>,
                            ) =>
                              deleteProjectDomainBindings(
                                options.domainBindings!,
                                project.id,
                              ).then(() => undefined),
                          },
                        ]
                      : []),
                    ...(options.bundleStore
                      ? [
                          {
                            id: "bundle-assets",
                            cleanup: (
                              project: Readonly<ZelavisProjectRecord>,
                            ) => {
                              return present(
                                Effect.gen(function* () {
                                  if (!options.bundleStore?.deleteProject) {
                                    return yield* new IntegrationFailure(
                                      new Error(
                                        "The configured BundleStore cannot delete Project-owned assets.",
                                      ),
                                    );
                                  }
                                  yield* integration(() =>
                                    options.bundleStore!.deleteProject!(
                                      project.id,
                                    ),
                                  );
                                }),
                              );
                            },
                          },
                        ]
                      : []),
                    ...(edgeRoutes
                      ? [
                          {
                            id: "edge-routes",
                            cleanup: (
                              project: Readonly<ZelavisProjectRecord>,
                            ) => present(Effect.gen(function* () {
                              if (projectDomains) yield* projectDomains.cleanup(project.id);
                              if (projectDns) yield* projectDns.cleanup(project.id);
                              yield* integration(() => edgeRoutes.deleteProjectRoutes(project.id));
                            })),
                          },
                        ]
                      : []),
                    ...(systemStore
                      ? [
                          {
                            id: "planning-and-collaboration",
                            cleanup: (project: Readonly<ZelavisProjectRecord>) =>
                              present(Effect.gen(function* () {
                                const p = createPlanningController({ store: systemStore });
                                const c = createCollaborationController({ store: systemStore });
                                yield* integration(() => p.cleanupProject(project.id));
                                yield* integration(() => c.cleanupProject(project.id));
                              })),
                          },
                        ]
                      : []),
                  ],
                }),
              )
            : undefined;
        const fabricSubsystem = resolveFabricSubsystem(
          options.subsystems?.fabric,
          {
            projects,
            placementAuthority: projectPlacementAuthority,
            runtimeEngine: detectCurrentRuntimeEngine(
              options.serviceContext?.platform?.metadata,
            ),
          },
        );
        const siteMounted =
          Boolean(websiteService) || Boolean(projectSiteFrontend);
        // An installation with no frontend still serves its API. The root path
        // explains that rather than returning a 404, which reads as a broken
        // deployment when it is a supported state — and it is the only way to have
        // no frontend, so there is nothing to reconcile against a second switch.
        const frontendPackageService = platformFrontend?.service;
        const missingFrontendComponent = platformFrontend
          ? undefined
          : createMissingPlatformFrontendService({
              rootPath,
              reservedPrefixes: [joinPathParts(rootPath, apiPrefix)],
              ...(readFrontendTitle(options.frontend)
                ? { title: readFrontendTitle(options.frontend)! }
                : {}),
            });
        // Synthesize the sibling app service through the same primitive user
        // services use, then hide the service-only `app` field from the externally
        // visible service map.
        const dashboardAppService = platformFrontend
          ? yield* integration(() =>
              synthesizeFrontendAppService(platformFrontend),
            )
          : undefined;
        const frontendService = frontendPackageService
          ? stripFrontendServiceFields(frontendPackageService)
          : undefined;
        const appAuthFrontend = projectRole && platformFrontend?.appPublicAuth ? frontendService : undefined;

        const platformLog = createPlatformLog();
        // A request that failed behind a generic answer is recorded here with the reference the caller saw,
        // so Server → Logs (and the service journal) explain it. Redaction is the log's own.
        const recordUnexpected = (correlationId: string, error: unknown) => {
          const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
          platformLog.record({ level: "error", source: "request", message: `Request failed: ${message}`, correlationId,
            ...(error instanceof Error && error.stack ? { detail: error.stack } : {}) });
          console.error(`Request failed (reference ${correlationId}): ${message}`);
        };
        setUnexpectedErrorSink(recordUnexpected);
        yield* Effect.addFinalizer(() => Effect.sync(() => setUnexpectedErrorSink(undefined)));
        const pageCapabilitySecret = systemStore ? yield* integration(() => loadPlatformMasterSecret(systemStore)) : undefined;
        const telemetry = options.telemetry ?? createOperationalTelemetryStore();
        runtimeManagement = yield* integration(() =>
          resolveRuntimeManagementCore(options.frontend, {
            apiPrefix,
            apiVersion,
            serviceRegistry,
            serviceRegistryStore,
            servicePrincipals,
            installedServiceNames,
            ...(projects?.recipesChanged ? { serviceRegistryChanged: () => projects.recipesChanged!() } : {}),
            listedServiceVersions,
            serviceImporter: compositionOptions.serviceRegistry?.importer,
            serviceManifestResolver:
              compositionOptions.serviceRegistry?.manifestResolver,
            servicePackageInstaller: options.servicePackageInstaller,
            marketplace: options.marketplace,
            updates: options.updates,
            terminal: options.terminal,
            platformBackups: options.platformBackups,
            diagnostics: options.diagnostics,
            telemetry,
            ...(projects ? { projects } : {}),
            platformLog,
            serviceActivation: options.serviceActivation,
            rootPath,
            getServices: () => runtimeConfigServices,
            getEndpointGroups: () => serviceEndpointGroups,
            exclusiveSiteFrontend: projectRole,
            getMountedRoutes: () => mountedRoutes ?? [],
            dispatchRequest: (request, execCtx) =>
              mountedFetch
                ? mountedFetch(request, execCtx)
                : Promise.reject(new Error("The runtime was called before composition finished.")),
            ...(options.mcp?.allowedOrigins ? { mcpAllowedOrigins: options.mcp.allowedOrigins } : {}),
            settingsStore: dashboardSettingsStore,
            siteEnabled: siteMounted,
            bundleStore: options.bundleStore,
            platform: options.serviceContext?.platform,
            ...(platformFrontend?.clientRoutes
              ? { frontendClientRoutes: platformFrontend.clientRoutes }
              : {}),
            ...(platformFrontend?.servicePageStylesheet
              ? {
                  servicePageStylesheet: platformFrontend.servicePageStylesheet,
                }
              : {}),
            ...(platformFrontend?.serviceElementsScript
              ? {
                  serviceElementsScript: platformFrontend.serviceElementsScript,
                }
              : {}),
            ...(platformFrontend?.serviceUi ? { serviceUi: platformFrontend.serviceUi } : {}),
            ...(systemStore
              ? {
                  pageCapability: {
                    secret: pageCapabilitySecret!,
                    forward: createProjectForwarder({ projects, fabric: fabricSubsystem?.context, unavailableProjectsResponse, projectErrorResponse }),
                  },
                }
              : {}),
            ...(frontendPackageService
              ? { frontendServiceName: frontendPackageService.name }
              : {}),
            role: projectRole ? ("project" as const) : ("platform" as const),
            ...(systemStore ? { systemStore } : {}),
            ...(resolvedDatabaseApi ? { database: resolvedDatabaseApi } : {}),
            ...(workloadsSubsystem ? { workloadsStore: workloadsSubsystem.context.store } : {}),
            capabilities: apiUsage.capabilities({
              server: { available: true },
              fabric: { available: Boolean(fabricSubsystem) },
              database: { available: Boolean(databaseSubsystem) },
              auth: { available: Boolean(authSubsystem) },
              ...(appAuthFrontend && authSubsystem
                ? { appPublicAuth: { available: true } }
                : {}),
              storage: { available: Boolean(storageEndpointGroup) },
              workloads: { available: Boolean(workloadsSubsystem) },
              site: { available: siteMounted },
            }),
          }),
        );
        acquireListedRecipe = runtimeManagement.acquireListedRecipe;
        // Composition is far enough along for placement to resolve, so the startup
        // reconcile can run with the group rule in force. Fire-and-forget, as before:
        // Platform readiness does not wait for every Project runtime.
        options.edgePreviews?.configure((projectId, request) => {
          return present(
            Effect.gen(function* () {
              // Held first while the Project's processes are swapped, then a view, so preview
              // traffic waits through a crossing and keeps flowing through a live update.
              yield* integration(() => projects?.ingressReady?.(projectId) ?? Promise.resolve());
              projects?.observeProjectTraffic?.(projectId);
              const project = yield* integration(() =>
                projects?.view(projectId),
              );
              if (!project || project.deletion)
                return new Response("Site not found.", { status: 404 });
              const placement = yield* integration(() =>
                fabricSubsystem?.context.getProjectPlacement(projectId),
              );
              const node = placement
                ? yield* integration(() =>
                    fabricSubsystem?.context.getNode(placement.runtimeNodeId),
                  )
                : undefined;
              if (
                !placement ||
                placement.identity.type !== "project" ||
                placement.identity.workloadId !== projectId ||
                placement.state !== "active" ||
                !node ||
                node.status === "unavailable"
              ) {
                return new Response("Site placement is unavailable.", {
                  status: 503,
                });
              }
              // Preview requests are visitors, never Platform principals. The site's
              // native control-plane paths and Platform credentials are withheld.
              return toResponse(
                yield* integration(() =>
                  forwardProjectSiteRequest(
                    {
                      projects: projects!,
                      project,
                      rootPath,
                      protectedCookieNames,
                      fetchSite: options.publicSiteFetch,
                    },
                    request,
                  ),
                ),
              );
            }),
          );
        });
        void projects?.reconcile();
        const platformEndpointGroup = yield* integration(() =>
          resolvePlatformEndpointGroup(
            readServiceRegistry,
            projects,
            fabricSubsystem?.context,
            systemStore,
            isolation,
            options.agentOperations,
            options.hostOperations,
            options.edge,
            runtimeManagement.routes,
            options.assistant,
            edgeRoutes,
            edgeCertificates,
            options.remoteEnvironment,
            resolvedDatabaseApi,
            options.cloudCapacity,
            options.projectInstallHost,
            { authority: appShardAuthority, allocations: appShardAllocations, activation: appShardActivation },
            projectDomains,
            edgeDns,
            registrar,
            platformLog,
            options.diagnostics,
            telemetry,
            projectDns,
          ),
        );
        const productServices = [
          appAuthFrontend ? undefined : frontendService,
          ...serviceRuntimeServices,
        ].filter((service): service is ZelavisRuntimeService<any> =>
          Boolean(service),
        );
        const subsystemComponents = [
          websiteService,
          missingFrontendComponent,
          dashboardAppService,
          appAuthFrontend,
        ].filter((service): service is ZelavisRuntimeService<any> =>
          Boolean(service),
        );
        // Mount the HTTP-01 challenge responder when a domain-binding store
        // is configured. The endpoint serves `verificationToken` back to
        // requesters who hit `<host>/.well-known/zelavis-challenge/<token>`,
        // making automatic verification a no-op for the operator once they
        // point their DNS at this zelavis instance.
        const domainChallengeService = options.domainBindings
          ? createDomainChallengeService(options.domainBindings)
          : undefined;
        // Mount the ACME HTTP-01 challenge responder when Edge certificate
        // controller is active, allowing automated issuance and renewal.
        const acmeChallengeService = edgeCertificates
          ? createAcmeChallengeService(edgeCertificates.challengeStore)
          : undefined;
        runtimeConfigServices = [...productServices];
        const infrastructureComponents = [
          domainChallengeService,
          acmeChallengeService,
        ].filter((service): service is ZelavisRuntimeService<any> =>
          Boolean(service),
        );
        const mountedComponents = [
          ...productServices,
          ...subsystemComponents,
          ...infrastructureComponents,
        ];
        const mountPrefix = siteMounted ? "/" : rootPath;
        const nativeEndpointGroups = yield* Effect.forEach(
          [
            platformEndpointGroup,
            ...(fabricSubsystem ? [fabricSubsystem] : []),
            ...(storageEndpointGroup ? [storageEndpointGroup] : []),
            ...(workloadsSubsystem ? [workloadsSubsystem] : []),
            ...(appCapabilitiesSubsystem ? [appCapabilitiesSubsystem] : []),
            ...(authSubsystem ? [authSubsystem.endpointGroup] : []),
            ...(emailSubsystem ? [emailSubsystem.endpointGroup] : []),
            ...databaseEndpointGroups,
            ...serviceEndpointGroups,
          ],
          (value) => integration(() => value),
          { concurrency: 4 },
        );

        const runtime = yield* integration(() =>
          mountZelavisServer({
            ...options,
            plugins: [platformLogPlugin(platformLog), ...activatedServices.plugins],
            prefix: mountPrefix,
            version: "v1",
            services: productServices,
            endpointGroups: [
              ...nativeEndpointGroups,
              ...subsystemComponents.map((component) =>
                endpointGroupFromRuntimeComponent(component, {
                  type: "subsystem",
                  subsystem: component.name,
                }),
              ),
              ...infrastructureComponents.map((component) =>
                endpointGroupFromRuntimeComponent(component, {
                  type: "infrastructure",
                  component: component.name,
                }),
              ),
            ],
            servicePrefixes: {
              ...createServicePrefixes(mountedComponents, {
                rootPath,
                mountPrefix,
                apiPrefix,
                apiVersion,
                frontendServiceNames: [
                  ...(frontendPackageService
                    ? [frontendPackageService.name]
                    : []),
                  ...(dashboardAppService ? [dashboardAppService.name] : []),
                  ...(missingFrontendComponent
                    ? [missingFrontendComponent.name]
                    : []),
                ],
              }),
              ...createEndpointGroupPrefixes(nativeEndpointGroups, {
                rootPath,
                mountPrefix,
                apiPrefix,
                apiVersion,
              }),
              ...options.servicePrefixes,
            },
          }),
        );
        // The spec describes what this runtime actually serves, so it reads the
        // routes mounting produced rather than recomputing them from the service
        // list with inputs that were never guaranteed to match.
        mountedRoutes = runtime.routes as readonly ZelavisResolvedRoute[];
        mountedFetch = (request, execCtx) => runtime.fetch(request, execCtx);
        // Started last, so a composition that fails never leaves it running;
        // `close` stops it before the store it reads is closed.
        const emailWorker = emailSubsystem?.start();
        registrar?.start();
        const closeMountedRuntime = runtime.close.bind(runtime);
        let closePromise: Promise<void> | undefined;
        const close = (): Promise<void> => {
          closePromise ??= present(
            apiUsage.flush.pipe(
              Effect.ensuring(Effect.sync(() => telemetry.stop())),
              Effect.ensuring(integration(() => runtimeManagement?.closeMcp()).pipe(Effect.orDie)),
              Effect.ensuring(integration(() => closeMountedRuntime()).pipe(Effect.orDie)),
              Effect.ensuring(integration(() => registrar?.close()).pipe(Effect.orDie)),
              Effect.ensuring(
                integration(() => emailWorker?.stop()).pipe(Effect.orDie),
              ),
              Effect.ensuring(
                integration(() => options.edgePreviews?.close()).pipe(
                  Effect.orDie,
                ),
              ),
              Effect.ensuring(
                integration(() => projects?.close()).pipe(Effect.orDie),
              ),
              Effect.ensuring(
                integration(() => entityWorkloads?.stop()).pipe(Effect.orDie),
              ),
              Effect.ensuring(
                integration(() => appCapabilitiesSubsystem?.context.close()).pipe(Effect.orDie),
              ),
              // Auth stops before the databases it writes are closed.
              Effect.ensuring(stopAuth),
              Effect.ensuring(
                integration(() => databaseSubsystem?.close?.()).pipe(
                  Effect.orDie,
                ),
              ),
              Effect.ensuring(
                integration(() => identityDatabaseSubsystem?.close?.()).pipe(
                  Effect.orDie,
                ),
              ),
              Effect.ensuring(
                integration(() => systemStore.close?.()).pipe(Effect.orDie),
              ),
            ),
          );
          return closePromise;
        };

        // A hostname bound to a Project is that Project's, not the Platform's. The
        // dashboard route otherwise matches before the public forwarder runs, so
        // `/zelavis` would serve a Platform login page on every customer domain.
        const publicDomainOptions = {
          domainBindings: options.domainBindings, projects: () => projects, rootPath, protectedCookieNames,
          fetchSite: options.publicSiteFetch, acmeChallengeMounted: Boolean(acmeChallengeService),
        };

        // Captured before the assignment below: `Object.assign` mutates `runtime`, so
        // reading `runtime.fetch` inside the wrapper would call the wrapper.
        const composedDispatch = runtime.dispatch.bind(runtime);
        const dispatch: typeof runtime.dispatch = (request, context) =>
          present(
            Effect.gen(function* () {
              const startedAt = performance.now();
              const pathname = safeRequestPathname(request.url);
              const recordObserved = (response: Response) => {
                if (pathname.endsWith("/runtime/metrics") || /\/runtime\/projects\/[^/]+\/metrics$/.test(pathname)) {
                  return;
                }
                const projectMatch = /\/runtime\/projects\/([^/]+)(?:\/|$)/.exec(pathname);
                const projectId = projectMatch?.[1] ? safeDecodeSegment(projectMatch[1]) : undefined;
                telemetry.recordRequest({
                  ...(projectId ? { projectId } : {}),
                  status: response.status,
                  durationMs: Math.max(0, performance.now() - startedAt),
                  requestBytes: parseContentLengthHeader(request.headers.get("content-length")),
                  responseBytes: parseContentLengthHeader(response.headers.get("content-length")),
                });
              };
              if (projectDomains && edgeRoutes) {
                const response = yield* integration(() => guardProjectDomainHost(
                  edgeRoutes, publicDomainOptions, request, hasCanonicalSitePath(request, context), edgeCertificates?.challengeStore,
                ));
                if (response) {
                  recordObserved(response);
                  return { matched: true, response };
                }
              }
              // Project ownership wins. The Platform's HTTP-01 path must precede the frontend redirect.
              if (!projectRole && edgeCertificates && pathname.startsWith("/.well-known/acme-challenge/")) {
                const response = yield* serveAcmeChallenge(request, hasCanonicalSitePath(request, context), edgeCertificates.challengeStore);
                recordObserved(response);
                return { matched: true, response };
              }
              if (publicDomainOptions.domainBindings) {
                const response = yield* integration(() =>
                  guardControlPlaneHost(publicDomainOptions, request, rootPath, hasCanonicalSitePath(request, context)));
                if (response) {
                  recordObserved(response);
                  return { matched: true, response };
                }
              }
              const projectTraffic = /\/runtime\/projects\/([^/]+)\/(?:proxy|data|app|mcp)(?:\/|$)/.exec(pathname)?.[1];
              if (projectTraffic) {
                const id = safeDecodeSegment(projectTraffic);
                if (id) projects?.observeProjectTraffic?.(id);
              }
              const result = yield* integration(() => composedDispatch(request, context));
              recordObserved(result.response);
              apiUsage.record(result);
              yield* apiUsage.flush;
              return result;
            }),
          );
        const guardedFetch: typeof runtime.fetch = (request, context) =>
          present(Effect.map(integration(() => dispatch(request, context)), result => result.response));

        serviceRuntimeFetch = guardedFetch;
        appRuntimeDispatch = guardedFetch;
        ready = true;
        if (identityDatabaseSubsystem) keepIdentityDatabase(runtime, identityDatabaseSubsystem.api);
        return Object.assign(runtime, {
          fetch: guardedFetch,
          dispatch,
          plain: createZelavisPlainHandler(dispatch),
          close,
          auth: authSubsystem?.service,
          database: databaseSubsystem?.api as DatabaseRuntimeApi | undefined,
          email: emailSubsystem?.outbox,
          telemetry,
        });
      }),
    ),
  );
}

export interface ZelavisRuntime extends ZelavisServerRuntime<unknown> {
  close(): Promise<void>;
  /** This runtime's Zelavis Auth, as services see it. */
  auth?: AuthServiceApi;
  database?: DatabaseRuntimeApi;
  /** The runtime's outbox, for subsystems that send mail (verification, recovery, invitations). */
  email?: EmailOutbox;
  /** Shared operational telemetry store for host and per-Project metrics. */
  telemetry?: ZelavisTelemetryControl;
}

function parseTelemetryQueryParams(
  query: URLSearchParams,
): { readonly format: "json" | "prometheus" | "otlp"; readonly query: ZelavisTelemetryQuery } | { readonly error: string } {
  const formatRaw = query.get("format")?.trim().toLowerCase() || "json";
  if (formatRaw !== "json" && formatRaw !== "prometheus" && formatRaw !== "otlp") {
    return { error: `Unsupported metrics format "${formatRaw}". Expected json, prometheus, or otlp.` };
  }
  const limitRaw = query.get("limit");
  let limit: number | undefined;
  if (limitRaw !== null && limitRaw !== "") {
    const parsed = Number(limitRaw);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > TELEMETRY_MAX_QUERY_LIMIT) {
      return { error: `limit must be an integer between 1 and ${TELEMETRY_MAX_QUERY_LIMIT}.` };
    }
    limit = parsed;
  }
  const since = query.get("since")?.trim() || undefined;
  if (since !== undefined && !Number.isFinite(Date.parse(since))) {
    return { error: `since must be a valid ISO-8601 timestamp.` };
  }
  return {
    format: formatRaw,
    query: {
      ...(limit !== undefined ? { limit } : {}),
      ...(since !== undefined ? { since } : {}),
    },
  };
}

function safeRequestPathname(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return rawUrl;
  }
}

function safeDecodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseContentLengthHeader(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
}

/** One retention sweep per store, however many runtimes are composed over it. */
const auditPrunedStores = new WeakSet<object>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoInternalConstructorOptions(
  options: ZelavisOptions,
): void {
  const raw = options as Record<string, unknown>;
  const forbiddenKeys = [
    "services",
    "serviceRegistry",
    "runtimeServices",
    "subsystems",
    "serviceContext",
    "servicePrefixes",
    "pathOverrides",
    "servicePackageInstaller",
    "serviceActivation",
    "resolvePrincipal",
  ].filter((key) => raw[key] !== undefined);

  if (forbiddenKeys.length === 0) {
    return;
  }

  throw new TypeError(
    `new Zelavis(...) does not accept internal runtime options (${forbiddenKeys.join(", ")}). Use zelavis(...) for low-level service composition.`,
  );
}


function mergeMaybeRecord<TValue>(
  base: TValue | undefined,
  override: TValue | undefined,
): TValue | undefined {
  if (override === undefined) {
    return base;
  }

  if (base === undefined) {
    return override;
  }

  if (isRecord(base) && isRecord(override)) {
    return {
      ...base,
      ...override,
    } as TValue;
  }

  return override;
}

function mergeSubsystemOptions(
  base: ZelavisSubsystemOptions | undefined,
  override: ZelavisSubsystemOptions | undefined,
): ZelavisSubsystemOptions | undefined {
  if (!base) return override;
  if (!override) return base;

  // Every member, listed once. The version this replaced omitted `fabric`
  // entirely, so an adapter and a host that both configured it silently lost
  // one of them — the same failure the registry merge had.
  return {
    auth: mergeMaybeRecord(base.auth, override.auth),
    database: mergeMaybeRecord(base.database, override.database),
    email: mergeMaybeRecord(base.email, override.email),
    fabric: mergeMaybeRecord(base.fabric, override.fabric),
    storage: mergeMaybeRecord(base.storage, override.storage),
    workloads: mergeMaybeRecord(base.workloads, override.workloads),
    site: override.site ?? base.site,
  };
}

function assertResolvedServiceApi<TService>(
  value: unknown,
  serviceName: string,
): asserts value is TService {
  if (!value) {
    throw new Error(
      `Zelavis subsystem \`${serviceName}\` is not enabled on this runtime.`,
    );
  }
}

function readResolvedPath(
  root: unknown,
  path: readonly PropertyKey[],
): { found: true; value: unknown } | { found: false } {
  let value = root;

  for (const property of path) {
    if (
      (typeof value !== "object" && typeof value !== "function") ||
      value === null ||
      !(property in value)
    ) {
      return { found: false };
    }

    value = (value as Record<PropertyKey, unknown>)[property];
  }

  return { found: true, value };
}

function createRuntimeServiceApiProxy<TService>(
  resolve: () => Promise<TService>,
  resolved: () => TService | undefined,
  path: readonly PropertyKey[] = [],
): TService {
  return new Proxy(function () {}, {
    get(_target, property) {
      if (property === "then") {
        return undefined;
      }

      if (property === Symbol.toStringTag) {
        return "ZelavisRuntimeServiceApi";
      }

      if (path.length === 0 && property === "forTenant") {
        return (tenantId: string) =>
          createRuntimeServiceApiProxy(
            () => present(Effect.gen(function* () {
              const service = (yield* integrationValue(resolve()));
              const method = (service as Record<string, unknown>).forTenant;
              if (typeof method !== "function") {
                throw new TypeError("Zelavis service member `forTenant` is not callable.");
              }
              return (yield* integrationValue(method.call(service, tenantId) as TService));
            })),
            () => {
              const service = resolved();
              if (!service) return undefined;
              const method = (service as Record<string, unknown>).forTenant;
              return typeof method === "function"
                ? (method.call(service, tenantId) as TService)
                : undefined;
            },
          );
      }

      const current = resolved();
      if (current) {
        const read = readResolvedPath(current, [...path, property]);
        if (read.found) {
          return read.value;
        }
      }

      return createRuntimeServiceApiProxy(resolve, resolved, [
        ...path,
        property,
      ]);
    },
    apply(_target, _thisArg, args) {
      return resolve().then((service) => {
        let receiver: unknown = service;
        let value: unknown = service;

        for (const property of path) {
          receiver = value;
          value = (value as Record<PropertyKey, unknown>)[property];
        }

        if (typeof value !== "function") {
          throw new TypeError(
            `Zelavis service member \`${path.map(String).join(".")}\` is not callable.`,
          );
        }

        return value.apply(receiver, args);
      });
    },
  }) as TService;
}

function mergeZelavisServerOptions(
  base: ZelavisRuntimeCompositionOptions,
  override: ZelavisRuntimeCompositionOptions,
): ZelavisRuntimeCompositionOptions {
  const serviceCatalog = [
    ...(base.serviceRegistry?.catalog ?? []),
    ...(override.serviceRegistry?.catalog ?? []),
  ];
  const serviceStore =
    override.serviceRegistry?.store ?? base.serviceRegistry?.store;
  const serviceImporter =
    override.serviceRegistry?.importer ?? base.serviceRegistry?.importer;
  // Carried through the merge like every other registry field. Rebuilding the
  // object from a fixed list of keys silently dropped whichever ones nobody
  // remembered to add, which is how an adapter-supplied manifest resolver was
  // being lost.
  const serviceManifestResolver =
    override.serviceRegistry?.manifestResolver ??
    base.serviceRegistry?.manifestResolver;
  const discoveredServices = [
    ...(base.serviceRegistry?.discovered ?? []),
    ...(override.serviceRegistry?.discovered ?? []),
  ];
  const serviceContext = {
    ...(base.serviceContext ?? {}),
    ...(override.serviceContext ?? {}),
  };

  return {
    ...base,
    ...override,
    api: {
      ...(base.api ?? {}),
      ...(override.api ?? {}),
    },
    servicePackageInstaller:
      override.servicePackageInstaller ?? base.servicePackageInstaller,
    marketplace: override.marketplace ?? base.marketplace,
    updates: override.updates ?? base.updates,
    terminal: override.terminal ?? base.terminal,
    platformBackups: override.platformBackups ?? base.platformBackups,
    diagnostics: override.diagnostics ?? base.diagnostics,
    telemetry: override.telemetry ?? base.telemetry,
    serviceActivation: override.serviceActivation ?? base.serviceActivation,
    systemStore: override.systemStore ?? base.systemStore,
    projectRuntime: override.projectRuntime ?? base.projectRuntime,
    isolationHost:
      override.isolationHost ?? base.isolationHost,
    firecrackerMigration: override.firecrackerMigration ?? base.firecrackerMigration,
    agentOperations: override.agentOperations ?? base.agentOperations,
    hostOperations: override.hostOperations ?? base.hostOperations,
    cloudCapacity: override.cloudCapacity ?? base.cloudCapacity,
    projectInstallHost: override.projectInstallHost ?? base.projectInstallHost,
    remoteEnvironment: override.remoteEnvironment ?? base.remoteEnvironment,
    edge: override.edge ?? base.edge,
    edgeRoutes: override.edgeRoutes ?? base.edgeRoutes,
    projectDomainIngress: override.projectDomainIngress ?? base.projectDomainIngress,
    serviceRegistry:
      serviceCatalog.length > 0 ||
      discoveredServices.length > 0 ||
      serviceStore ||
      serviceImporter ||
      serviceManifestResolver
        ? {
            ...(serviceCatalog.length > 0 ? { catalog: serviceCatalog } : {}),
            ...(discoveredServices.length > 0
              ? { discovered: discoveredServices }
              : {}),
            ...(serviceStore ? { store: serviceStore } : {}),
            ...(serviceImporter ? { importer: serviceImporter } : {}),
            ...(serviceManifestResolver
              ? { manifestResolver: serviceManifestResolver }
              : {}),
          }
        : undefined,
    serviceContext:
      Object.keys(serviceContext).length > 0 ? serviceContext : undefined,
    subsystems: mergeSubsystemOptions(base.subsystems, override.subsystems),
    frontend: override.frontend ?? base.frontend,
    servicePrefixes: {
      ...(base.servicePrefixes ?? {}),
      ...(override.servicePrefixes ?? {}),
    },
    pathOverrides: {
      ...(base.pathOverrides ?? {}),
      ...(override.pathOverrides ?? {}),
    },
  };
}

function mergePlatformResources(
  base: ZelavisPlatformResources | undefined,
  override: ZelavisPlatformResources | undefined,
): ZelavisPlatformResources {
  return {
    ...(base ?? {}),
    ...(override ?? {}),
  };
}

function mergePlatformMetadata(
  base: Record<string, unknown> | undefined,
  override: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...(base ?? {}),
    ...(override ?? {}),
  };
}

function resolvePlatformState(
  options: ZelavisOptions,
): Promise<{
  serverOptions: ZelavisRuntimeCompositionOptions;
  context: ZelavisPlatformContext;
}> {
    return present(Effect.gen(function* (): Effect.fn.Return<{
  serverOptions: ZelavisRuntimeCompositionOptions;
  context: ZelavisPlatformContext;
}, IntegrationFailure> {
  let resolved: ZelavisRuntimeCompositionOptions = {};
  let resources: ZelavisPlatformResources = {};
  let metadata: Record<string, unknown> = {};
  const presets: string[] = [];

  if (options.adapter?.resolve) {
    const next = (yield* integrationValue(options.adapter.resolve(options)));
    presets.push(options.adapter.name);
    resolved = mergeZelavisServerOptions(resolved, next);
    resources = mergePlatformResources(resources, next.resources);
    metadata = mergePlatformMetadata(metadata, next.metadata);
  }

  const { adapter: _adapter, ...serverOptions } = options;
  return {
    serverOptions: mergeZelavisServerOptions(resolved, serverOptions),
    context: {
      presets,
      resources,
      metadata,
    },
  };
}));
  }

function applyPlatformResourceDefaults(
  options: ZelavisRuntimeCompositionOptions,
  resources: ZelavisPlatformResources,
): ZelavisRuntimeCompositionOptions {
  const nextSubsystems: ZelavisSubsystemOptions = {
    ...(options.subsystems ?? {}),
  };
  if (!nextSubsystems.edgeCertificates && resources.edgeCertificates) {
    nextSubsystems.edgeCertificates = resources.edgeCertificates;
  }
  const nextServiceRegistry: ZelavisServiceRegistryOptions = {
    ...(options.serviceRegistry ?? {}),
  };

  // The runtime settings store is a resource, not a frontend concern: the
  // Platform's own settings persist whether or not a frontend is installed.
  const runtimeSettingsStore =
    options.runtimeSettingsStore ??
    (resources.systemStore
      ? createSystemStoreDashboardSettingsStore(resources.systemStore)
      : resources.kv
        ? createKeyValueDashboardSettingsStore(resources.kv)
        : undefined);

  if (nextSubsystems.storage !== false) {
    const currentStorage =
      nextSubsystems.storage === true || nextSubsystems.storage === undefined
        ? {}
        : nextSubsystems.storage;

    if (!currentStorage.storage && resources.files) {
      nextSubsystems.storage = {
        ...currentStorage,
        storage: resources.files,
      };
    }
  }

  if (!nextServiceRegistry.store) {
    nextServiceRegistry.store = resources.systemStore
      ? createSystemStoreServiceRegistryStore(resources.systemStore)
      : resources.kv
        ? createKeyValueServiceRegistryStore(resources.kv)
      : resources.files
        ? createFileStorageServiceRegistryStore(resources.files)
        : undefined;
  }

  return {
    ...options,
    serviceRegistry: nextServiceRegistry,
    subsystems: nextSubsystems,
    ...(runtimeSettingsStore ? { runtimeSettingsStore } : {}),
    systemStore: options.systemStore ?? resources.systemStore,
    projectRuntime: options.projectRuntime ?? resources.projectRuntime,
    isolationHost:
      options.isolationHost ?? resources.isolationHost,
    firecrackerMigration: options.firecrackerMigration ?? resources.firecrackerMigration,
    agentOperations: options.agentOperations ?? resources.agentOperations,
    hostOperations: options.hostOperations ?? resources.hostOperations,
    cloudCapacity: options.cloudCapacity ?? resources.cloudCapacity,
    projectInstallHost: options.projectInstallHost ?? resources.projectInstallHost,
    remoteEnvironment: options.remoteEnvironment ?? resources.remoteEnvironment,
    edge: options.edge ?? resources.edge,
    edgeRoutes: options.edgeRoutes ?? resources.edgeRoutes,
    projectDomainIngress: options.projectDomainIngress ?? resources.projectDomainIngress,
    edgePreviews: options.edgePreviews ?? resources.edgePreviews,
    publicSiteFetch: options.publicSiteFetch ?? resources.publicSiteFetch,
    edgeCertificates: options.edgeCertificates ?? resources.edgeCertificates,
    edgeDnsProviders: options.edgeDnsProviders ?? resources.edgeDnsProviders,
    edgeRegistrars: options.edgeRegistrars ?? resources.edgeRegistrars,
    edgeAuthoritativeTxt: options.edgeAuthoritativeTxt ?? resources.edgeAuthoritativeTxt,
  };
}

export class Zelavis {
  private readonly options: ZelavisOptions;
  private readonly serviceRegistryStore = createMemoryServiceRegistryStore([]);
  private systemStore?: ZelavisSystemStore;
  private runtimePromise?: Promise<ZelavisRuntime>;
  private readonly activeRuntimes = new Set<ZelavisRuntime>();
  private closed = false;
  private closePromise?: Promise<void>;
  private resolvedAuthApi?: AuthServiceApi;
  private resolvedDatabaseApi?: DatabaseRuntimeApi;
  private resolvedPlatformContext: ZelavisPlatformContext = {
    presets: [],
    resources: {},
    metadata: {},
  };
  readonly auth: AuthServiceApi;
  readonly db: DatabaseRuntimeApi;

  constructor(options: ZelavisOptions = {}) {
    assertNoInternalConstructorOptions(options);
    this.options = options;
    this.auth = createRuntimeServiceApiProxy(
      () => this.resolveAuthApi(),
      () => this.resolvedAuthApi,
    );
    this.db = createRuntimeServiceApiProxy(
      () => this.resolveDatabaseApi(),
      () => this.resolvedDatabaseApi,
    );
  }

  get platform(): ZelavisPlatformContext {
    return this.resolvedPlatformContext;
  }

  private invalidateRuntime() {
    this.runtimePromise = undefined;
    this.resolvedAuthApi = undefined;
    this.resolvedDatabaseApi = undefined;
  }

  runtime(): Promise<ZelavisRuntime> {
    const self = this;
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisRuntime, IntegrationFailure> {
    if (self.closed) {
      throw new Error("This Zelavis runtime has been closed.");
    }

    self.runtimePromise ??= (() => present(Effect.gen(function* () {
      const resolved = (yield* integrationValue(resolvePlatformState(self.options)));
      const platformResources: ZelavisPlatformResources = {
        ...resolved.context.resources,
        services:
          resolved.context.resources.services ??
          {
            mode: "runtime",
            capabilities: {
              strategy: "runtime-graph",
              supportsRuntimeInstall: true,
              supportsUploadedSpecifiers: true,
              supportsPackageUploads: Boolean(
                resolved.context.resources.servicePackages,
              ),
              supportsPackageAcquisition: Boolean(
                resolved.context.resources.servicePackages?.acquire,
              ),
              supportsFrontendScaffolding: Boolean(
                resolved.context.resources.servicePackages?.scaffold,
              ),
              supportsIsolatedExecution: false,
              description: resolved.context.resources.engineReload
                ? "Activates service registry changes by handing traffic to a fresh engine of the same release; requests wait, none are refused."
                : "Recomposes the in-process Zelavis runtime graph after service registry changes.",
            },
            activate: (request) => present(Effect.gen(function* () {
              const done = { register: "registered", install: "installed", update: "updated", uninstall: "uninstalled" }[request.action];
              // A recipe is read when a Project is created or upgraded and is never
              // mounted into the Platform, so nothing here has to change for it.
              if (request.kind === "app") {
                return { status: "active", message: `${request.serviceName} is ${done}. New Projects and recipe upgrades use it now.` };
              }
              // A served engine composed its runtime once. A fresh engine composes
              // the registry as it is now, and a new process holds no previous code.
              if (resolved.context.resources.engineReload) {
                yield* integration(() => resolved.context.resources.engineReload!());
                return {
                  status: "pending",
                  message: `${request.serviceName} is ${done}. The Platform is reloading to activate it; requests wait until it is ready.`,
                };
              }
              self.invalidateRuntime();
              // An install adds code; an update or uninstall leaves the previous
              // module loaded, which is worth saying.
              const leavesCodeLoaded = request.action === "update" || request.action === "uninstall";
              return {
                status: "active",
                message: leavesCodeLoaded
                  ? `${request.serviceName} is ${done}. The previous code stays in memory until the Platform restarts; restart when convenient.`
                  : "Service registry state changed. Zelavis will recompose the runtime for the next request.",
                ...(leavesCodeLoaded ? { restartRecommended: true } : {}),
              };
            })),
          },
      };
      self.resolvedPlatformContext = {
        ...resolved.context,
        resources: platformResources,
      };
      const serverOptions = applyPlatformResourceDefaults(
        resolved.serverOptions,
        platformResources,
      );
      const serviceRegistry = {
        ...(serverOptions.serviceRegistry ?? {}),
        store: serverOptions.serviceRegistry?.store ?? self.serviceRegistryStore,
      };
      // Default bundle store: wrap the adapter's file storage when present.
      // Explicit user-provided `bundleStore` always wins. Without either,
      // service `app` routes fall back to 404 — see ZelavisServerOptions.
      const bundleStore =
        serverOptions.bundleStore ??
        (platformResources.files
          ? createSharedBundleStore({ storage: platformResources.files })
          : undefined);
      // Domain bindings: explicit option wins, then fall through to
      // the adapter-supplied resource. No on-the-fly default — leaving
      // both unset means extension services get no host-bound routing,
      // which is the safe default.
      const domainBindings =
        serverOptions.domainBindings ?? platformResources.domainBindings;
      const runtimeOptions: ZelavisRuntimeCompositionOptions = {
          ...serverOptions,
          systemStore: serverOptions.systemStore ?? (self.systemStore ??= createMemorySystemStore()),
          serviceRegistry,
          servicePackageInstaller: platformResources.servicePackages,
          marketplace: platformResources.marketplace,
          updates: platformResources.updates,
          terminal: platformResources.terminal,
          platformBackups: platformResources.platformBackups,
          diagnostics: platformResources.diagnostics,
          telemetry: platformResources.telemetry,
          serviceActivation: platformResources.services,
          bundleStore,
          domainBindings,
          serviceContext: {
            ...resolved.serverOptions.serviceContext,
            platform: createServiceSetupPlatformContext(
              self.resolvedPlatformContext,
            ),
          },
        };
      const runtime = (yield* integrationValue(zelavis(runtimeOptions)));
      self.activeRuntimes.add(runtime);
      return runtime;
    })))().catch((error) => present(Effect.gen(function* () {
      if (!self.activeRuntimes.size) (yield* integrationValue(self.options.adapter?.close?.(self.options)));
      throw error;
    })));

    return (yield* integrationValue(self.runtimePromise));
  }));
  }

  resolveAuthApi(): Promise<AuthServiceApi> {
    const self = this;
    return present(Effect.gen(function* (): Effect.fn.Return<AuthServiceApi, IntegrationFailure> {
    if (self.resolvedAuthApi) {
      return self.resolvedAuthApi;
    }

    const runtime = (yield* integrationValue(self.runtime()));
    const service = runtime.auth;
    assertResolvedServiceApi<AuthServiceApi>(service, "zelavis/auth");
    self.resolvedAuthApi = service;
    return service;
  }));
  }

  resolveDatabaseApi(): Promise<DatabaseRuntimeApi> {
    const self = this;
    return present(Effect.gen(function* (): Effect.fn.Return<DatabaseRuntimeApi, IntegrationFailure> {
    if (self.resolvedDatabaseApi) {
      return self.resolvedDatabaseApi;
    }

    const runtime = (yield* integrationValue(self.runtime()));
    const service = runtime.database ?? runtime.services["@zelavis/db"]?.service;
    assertResolvedServiceApi<DatabaseRuntimeApi>(service, "@zelavis/db");
    self.resolvedDatabaseApi = service;
    return service;
  }));
  }

  fetch(
    request: Request,
    context?: ZelavisServerExecutionContext,
  ): Promise<Response> {
    const self = this;
    return present(Effect.gen(function* (): Effect.fn.Return<Response, IntegrationFailure> {
    const runtime = (yield* integrationValue(self.runtime()));
    const handler = runtime.fetch as ZelavisServerFetchHandler<unknown>;
    return (yield* integrationValue(handler(request, context)));
  }));
  }

  dispatch(
    request: Request,
    context?: ZelavisServerExecutionContext,
  ) {
    const self = this;
    return present(Effect.gen(function* () {
    const runtime = (yield* integrationValue(self.runtime()));
    const handler = runtime.dispatch as ZelavisServerDispatchHandler<unknown>;
    return (yield* integrationValue(handler(request, context)));
  }));
  }

  plain(request: Parameters<ZelavisServerPlainHandler<unknown>>[0]) {
    const self = this;
    return present(Effect.gen(function* () {
    const runtime = (yield* integrationValue(self.runtime()));
    const handler = runtime.plain as ZelavisServerPlainHandler<unknown>;
    return (yield* integrationValue(handler(request)));
  }));
  }

  close(): Promise<void> {
    const self = this;
    this.closePromise ??= present(Effect.gen(function* () {
      self.closed = true;
      yield* integrationValue(self.runtimePromise).pipe(Effect.orElseSucceed(() => undefined));
      // A failed runtime shutdown must retain its host reservation: releasing
      // it while resources still run would allow a second owner.
      yield* Effect.forEach(
        [...self.activeRuntimes],
        (runtime) => integration(() => runtime.close()),
        { concurrency: Math.max(1, self.activeRuntimes.size), discard: true },
      );
      self.activeRuntimes.clear();
      yield* integration(() => self.options.adapter?.close?.(self.options));
    }));
    return this.closePromise;
  }
}
