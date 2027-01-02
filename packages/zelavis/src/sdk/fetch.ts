import { trimEnds } from "../core/trim.js";
import { createAppClient, createMcpSubclient, type ZelavisAppClient, type ZelavisAppClientOptions, type ZelavisAppClientShape, type ZelavisTypedAppConnection } from "./app-client.js";
export type * from "./app-client.js";
import type { EngineName } from "../db/storage-engine.js";
import type {
  ZelavisDrDrillRecord,
  ZelavisProjectUsageSummary,
  ZelavisUsageQuotaInput,
  ZelavisUsageQuotaPolicy,
  ZelavisUsageRecordInput,
  ZelavisUsageRecordResult,
} from "../platform/usage-metering.js";
export type {
  ZelavisBudgetAlert,
  ZelavisDrDrillRecord,
  ZelavisProjectUsageSummary,
  ZelavisSloReport,
  ZelavisUsageMetricKind,
  ZelavisUsageQuotaInput,
  ZelavisUsageQuotaPolicy,
  ZelavisUsageRecord,
  ZelavisUsageRecordInput,
  ZelavisUsageRecordResult,
} from "../platform/usage-metering.js";
import type {
  ZelavisPlanningCycle,
  ZelavisPlanningCycleInput,
  ZelavisPlanningCycleWithProgress,
  ZelavisPlanningIssue,
  ZelavisPlanningIssueFilter,
  ZelavisPlanningIssueInput,
  ZelavisPlanningIssuePatch,
  ZelavisPlanningMilestone,
  ZelavisPlanningMilestoneInput,
  ZelavisPlanningMilestoneWithProgress,
} from "../platform/planning.js";
export type {
  ZelavisPlanningCycle,
  ZelavisPlanningCycleInput,
  ZelavisPlanningCycleWithProgress,
  ZelavisPlanningIssue,
  ZelavisPlanningIssueFilter,
  ZelavisPlanningIssueInput,
  ZelavisPlanningIssuePatch,
  ZelavisPlanningMilestone,
  ZelavisPlanningMilestoneInput,
  ZelavisPlanningMilestoneWithProgress,
} from "../platform/planning.js";
import type {
  ZelavisCollaborationComment,
  ZelavisPresenceCursor,
  ZelavisPresenceEntry,
  ZelavisSharedDocumentState,
} from "../platform/collaboration.js";
export type {
  ZelavisCollaborationComment,
  ZelavisCollaborationEvent,
  ZelavisPresenceCursor,
  ZelavisPresenceEntry,
  ZelavisSharedDocumentState,
} from "../platform/collaboration.js";
import type { CloudCapacityPolicy } from "../platform/cloud-capacity.js";
export type { CloudCapacityPolicy } from "../platform/cloud-capacity.js";
import type {
  ZelavisWorkerUpdatePolicy,
  ZelavisWorkerUpdatePolicyInput,
} from "../platform/node-routes.js";
export type {
  ZelavisWorkerUpdateChannel,
  ZelavisWorkerUpdatePolicy,
  ZelavisWorkerUpdatePolicyInput,
  ZelavisWorkerUpdatePolicyMode,
  ZelavisWorkerUpdateWindow,
} from "../platform/node-routes.js";
import type { RegistrarController, RegistrarOrder, RegistrarOrderInput } from "../edge/registrar.js";
export type { RegistrarOrder, RegistrarOrderInput, ConnectRegistrarInput, SetRegistrarContactInput } from "../edge/registrar.js";
export type { RegistrarContact, RegistrarPrice } from "../edge/registrar-provider.js";
export interface ZelavisRegistrarClient extends Pick<RegistrarController, "providers" | "connection" | "connect" | "disconnect" | "contact" | "setContact" | "check" | "quote" | "orders" | "getOrder" | "domains" | "setNameservers"> {
  order(input: RegistrarOrderInput): Promise<RegistrarOrder>;
}
import { createBrowserAuthSession, isAuthTokenBundle, type BrowserAuthSessionOptions } from "./auth-session.js";
import type { AddProjectDomainInput, ProjectDomain, ProjectDomainList, ProjectHostedZones, RemoveProjectDomainResult, VerifyProjectDomainInput } from "../edge/project-domains.js";
import type {
  AdoptDnsZoneInput,
  ConnectDnsProviderInput,
  EdgeDnsProviderSummary,
  EdgeDnsZoneSummary,
  EdgeDomainPolicy,
  SetDomainPolicyInput,
  ZoneRecordInput,
} from "../edge/dns-connections.js";
import type { AdoptProjectDnsZoneInput, ProjectDnsZoneSummary } from "../edge/project-dns-connections.js";
import type { DnsProviderRecord, DnsProviderRecordPage, DnsProviderRecordQuery, DnsProviderZone } from "../edge/dns-provider.js";
import type { RegistrationSettings, SetRegistrationSettingsInput } from "../auth/registration/policy.js";
export type { RegistrationSettings, RegistrationStatus, SetRegistrationSettingsInput } from "../auth/registration/policy.js";
import type { AccountAccessResult, SetAccountAccessInput } from "../auth/access/access.js";
import { createAuthClient, invitationPageQuery, revisionQuery, type ZelavisAuthClient } from "./auth-client.js";
import type { RoleCatalogueView, RoleDefinitionInput } from "../auth/roles/catalogue.js";
export type * from "./auth-client.js";
import type { CreateInvitationInput, InvitationListOptions, InvitationPage, PublicInvitation } from "../auth/invitations/tables.js";
export type { AcceptInvitationInput, CreateInvitationInput, InvitationListOptions, InvitationPage, PublicInvitation } from "../auth/invitations/tables.js";
export type { RoleCatalogueView, RoleDefinition, RoleDefinitionInput } from "../auth/roles/catalogue.js";
import type { EmailDeliveryPage, EmailSettings, EmailSettingsInput } from "../app/email/contracts.js";
export type { EmailDelivery, EmailDeliveryPage, EmailSettings, EmailSettingsInput } from "../app/email/contracts.js";
export type { AccountAccessResult, SetAccountAccessInput, ConcreteAccountGrant, HumanAccountRole } from "../auth/access/access.js";
export type { AccountImportInput, AccountImportResult } from "../auth/admin/import.js";
import {
  createAgentClient, createAssistantClient, createIsolationClient, createFabricClient, createServicesClient, createWriterLeasesClient,
  type ZelavisServicesClient, type ZelavisAgentClient, type ZelavisAssistantClient, type ZelavisIsolationClient, type ZelavisFabricClient, type ZelavisWriterLeasesClient,
} from "./platform-clients.js";
export type { ZelavisServicesClient, ZelavisAgentClient, ZelavisAssistantClient, ZelavisAssistantEvent, ZelavisIsolationClient, ZelavisFabricClient, ZelavisWriterLeasesClient, ZelavisWriterLeaseRecord } from "./platform-clients.js";
import type { SystemView, SystemViewResult } from "../db/system-views.js";
import type {
  CrossTenantIndexDefinition, CrossTenantIndexSummary, CrossTenantQueryInput, CrossTenantQueryResult,
  CrossTenantRefreshResult,
} from "../db/cross-tenant-index.js";
import type { ZelavisFileReference } from "../platform/storage-types.js";
import type { WorkloadDefinition, WorkloadRunLog } from "../app/workloads/workloads-service.js";
import type { CollectionSchema, CollectionSchemaSummary, SchemaValidationResult, StoredCollectionSchema } from "../db/schema/index.js";
import type { AggregateDefinition, MaterializedAggregate } from "../db/aggregates.js";
import type { ImportPlan, ImportRun, ImportSource, ImportVerification } from "../db/imports.js";
import type { BranchMerge } from "../db/branch-merge.js";
import type { WorkflowExecutionSummary } from "../db/workflow-engine.js";
import type { EntityMessage, EntityState } from "../db/entities.js";
import type { BackupRun, BackupSchedule, BackupScheduleInput, BackupTarget, ForeignDrill } from "../db/node-backups.js";
import type { CovarianceInput, MeasureHistogramInput, MeasureHistogram } from "../db/document-model.js";
import type { ActivatedSchema, PendingActivation } from "../db/schema-activation.js";
import type { GeneratedSchemaTypes, LogicalSchemaBundle, SchemaExportOptions, SchemaImportOptions, SchemaImportResult } from "../db/schema-transfer.js";
import type {
  Analyzer, CheckConstraint, DocumentsApi, EmbeddingIndex, GroupedSummary, IndexDefinition, ReferenceConstraint, RelatedDocuments,
  SpatialIndex, SummarizeInput, Summary, TraverseInput, TraverseResult, FindDocumentsInput, FindPageInput, SearchStatistics,
} from "../db/document-model.js";
import type { ScatterFindInput, ScatterResult, ScatteredDocument } from "../db/scatter.js";
import type { DomainEventPage, ReadDomainEventsInput } from "../db/domain-events.js";
import type {
  AggregateInput, HistogramInput, HistogramResult, IngestResult, InterpolateInput, MovingInput, RangeInput, TimeSeriesBucket,
  TimeSeriesPoint, TimeSeriesSummary, WindowsInput,
} from "../db/time-series.js";
import type { ZelavisProcessReport, ZelavisProjectDiagnostics } from "../diagnostics.js";
import type {
  ZelavisHostTelemetrySnapshot,
  ZelavisProjectTelemetrySnapshot,
  ZelavisTelemetryQuery,
} from "../platform/telemetry.js";
import type {
  ZelavisProjectCloneInput,
  ZelavisPrunePreviewsInput,
  ZelavisPrunePreviewsResult,
} from "../platform/project-cloning.js";
import { Data, Duration, Effect, Schedule } from "effect";
import type { ZelavisTerminalOutput, ZelavisTerminalSession, ZelavisTerminalSize, ZelavisTerminalStatus } from "../terminal.js";
import { present, integration, evaluate, integrationValue, unwrapFailure, type IntegrationFailure } from "../core/runtime/effect-boundary.js";
import type { ZelavisSystemStoreNamespace, ZelavisSystemStorePage } from "../system-store.js";
import type { ZelavisUpdateRun, ZelavisUpdateStatus } from "../updates.js";
import { stringifyJsonRequest } from "../core/runtime/json-request.js";
import type { PublicServiceRegistryIdentity, ServiceSourceDiagnostic, ServiceUpdateResult } from "../platform/service-registry-view.js";
import type {
  ZelavisProjectLogEntry,
  ZelavisProjectRecord,
  ZelavisProjectSetupValue,
  ZelavisProjectVersions,
  ZelavisProjectRetainedData,
  ZelavisProjectUpdatePolicy,
} from "../project.js";
export type { ZelavisProjectUpdatePolicy };
import type { FirecrackerMigrationPolicy, FirecrackerMigrationState } from "../isolation/firecracker/migration-policy.js";
export type { FirecrackerMigrationPolicy, FirecrackerMigrationState };
import type { ZelavisProjectIsolationIntent } from "../project-isolation.js";
import type {
  ZelavisEdgeAdapterStatus,
  ZelavisEdgeCertificateSummary,
  ZelavisEdgeCompiledPublication,
  ZelavisEdgeHostname,
  ZelavisEdgePolicy,
  ZelavisEdgePublication,
  ZelavisEdgeRoute,
  ZelavisEdgeSwitchPlan,
  ZelavisEdgeSwitchRecord,
} from "../edge/index.js";
import type {
  ZelavisHostOperationCatalogEntry,
  ZelavisHostOperationRecord,
  ZelavisHostOperationSubmitInput,
} from "../platform/host-operations.js";
import type {
  ZelavisEnvironmentHealth,
  ZelavisEnvironmentIdentity,
  ZelavisEnvironmentEventPage,
  ZelavisEnvironmentEventReadOptions,
  ZelavisEnvironmentOperationInput,
  ZelavisEnvironmentOperationResult,
  ZelavisEnvironmentProcess,
  ZelavisEnvironmentProcessInput,
  ZelavisEnvironmentSession,
  ZelavisEnvironmentSessionInput,
  ZelavisEnvironmentSessionUpdate,
  ZelavisEnvironmentUsageInput,
  ZelavisEnvironmentUsageRecord,
} from "../platform/remote-environment.js";
import type {
  DatabaseRuntimeApi,
  JsonObject as DatabaseJsonObject,
} from "../db/index.js";
import {
  requireActivePluginContext,
  getActivePluginContext,
  type PluginExecutionContext,
  type ZelavisCommandDefinition,
  type PluginFrontendBehavior,
  type PluginSetupHandler,
} from "../core/service/context.js";
import type {
  ZelavisServerRoute,
} from "../core/runtime/contracts.js";
import { createPluginClients, validateOperationName, type RegisteredPluginClients, type PluginOperation } from "./plugins.js";
export type { PluginClients, PluginApiRegistry, RegisteredPluginClients, PluginOperation, PluginOperationOptions } from "./plugins.js";
import {
  createAPI,
  definePluginAction,
  defineWorkload,
  pluginsProxy,
  WORKLOAD_META,
  workloadContractSource,
  type WorkloadMessageMetadata,
  type AnnotatedPluginAction,
  type AnnotatedWorkloadHandler,
  type CreateApiOptions,
  type PluginActionMetadata,
  type PluginApiTree,
  type RegisteredPluginApis,
  type WorkloadMetadata,
} from "./create-api.js";
export {
  createAPI,
  definePluginAction,
  defineWorkload,
  WORKLOAD_META,
  workloadContractSource,
  type WorkloadMessageMetadata,
  type AnnotatedPluginAction,
  type AnnotatedWorkloadHandler,
  type CreateApiOptions,
  type PluginActionMetadata,
  type PluginApiTree,
  type RegisteredPluginApis,
  type WorkloadMetadata,
};
import {
  compileOperationSpec,
  type ZelavisOperationSchemas,
} from "../core/runtime/schema-spec.js";
import { extractFunctionDocstring, mergeDocstrings, parseDocstring } from "../core/runtime/docstring.js";
export type { PluginAuthoringApiRegistry, ZelavisCreateApiFunction, ZelavisMenuApi } from "./create-api.js";
import { isSandboxedServicePage, createServicePageFetch } from "./service-page.js";

export type { DatabaseRuntimeApi, DatabaseJsonObject };
export type {
  ZelavisRuntimeMenuItem,
  ZelavisRuntimeMenuResponse,
  ZelavisRuntimeMenuServiceRef,
  ZelavisRuntimeMenuTarget,
} from "../platform/runtime-menu.js";
import type { ZelavisRuntimeMenuResponse } from "../platform/runtime-menu.js";
// The database is reached through `zelavis/db`, not re-exported here: its
// store is a host resource that opens files, and an SDK bundle a browser can
// load must not carry one.
export type {
  CollectionField,
  CollectionFieldEntry,
  CollectionSchema,
  CollectionSchemaSummary,
} from "../db/schema/index.js";
export type { GeneratedSchemaTypes, LogicalSchemaBundle, SchemaExportOptions, SchemaImportOptions, SchemaImportResult } from "../db/schema-transfer.js";

export type ZelavisSdkSurfaceTarget = "fetch" | "browser" | "node";
export type ZelavisSdkRuntimeName = "node" | "bun" | "deno";
export type ZelavisSdkServiceName =
  | "zelavis/auth"
  | "zelavis/db"
  | "zelavis/app/workloads"
  | "zelavis/runtime"
  | "@zelavis/ui";

export interface ZelavisSdkSurfaceManifest {
  readonly target: ZelavisSdkSurfaceTarget;
  readonly includes: {
    readonly contracts: true;
    readonly fetchClient: true;
    readonly localDatabaseCore: true;
    readonly services: readonly ZelavisSdkServiceName[];
  };
  readonly excludes: {
    readonly ui: true;
    readonly runtimes: readonly ZelavisSdkRuntimeName[];
    readonly services: readonly ZelavisSdkServiceName[];
  };
}

export interface ZelavisClientOptions {
  /** Manage bearer sessions and transparently refresh an expired access token. */
  authSession?: BrowserAuthSessionOptions;
  baseUrl?: string | URL;
  rootPath?: string;
  apiPrefix?: string;
  apiVersion?: string;
  fetch?: typeof fetch;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  /** Every request's deadline, in milliseconds: past it the request is aborted with `ZelavisClientAbortError` (`reason: "timeout"`). */
  timeoutMs?: number;
  /** Aborting it cancels every request of this client in flight (`ZelavisClientAbortError`, `reason: "cancelled"`). */
  signal?: AbortSignal;
  /**
   * Retry what is safe to repeat: a request that failed to reach the server, or answered 429, 502, 503 or 504,
   * when its method is GET, HEAD, PUT or DELETE, or it is a write that carries an idempotency key (an
   * `idempotencyKey` in its body or an `idempotency-key` header), so a repeat cannot apply twice. Exponential
   * backoff with jitter from `baseDelayMs`, honouring `Retry-After`. Off unless set.
   */
  retry?: { readonly attempts: number; readonly baseDelayMs?: number };
}

export interface ZelavisClientRequestOptions extends Omit<RequestInit, "body"> {
  body?: BodyInit | object | null;
  headers?: HeadersInit;
  /** This request's deadline, overriding the client's. */
  timeoutMs?: number;
}

/** A request that was cancelled through a signal, or passed its deadline. */
export class ZelavisClientAbortError extends Data.TaggedError("ZelavisClientAbortError")<{
  readonly reason: "timeout" | "cancelled";
  readonly operation: string;
}> {
  override get message() {
    return this.reason === "timeout" ? `${this.operation} passed its deadline.` : `${this.operation} was cancelled.`;
  }
}

/** A request that never reached an answer: the network, DNS, a refused connection. */
export class ZelavisClientTransportError extends Data.TaggedError("ZelavisClientTransportError")<{
  readonly operation: string;
  readonly cause: unknown;
}> {
  override get message() {
    return `${this.operation} could not reach the server: ${this.cause instanceof Error ? this.cause.message : String(this.cause)}`;
  }
}

/** An answer a repeat may change (429, 502, 503, 504), held while retries run. */
class RetryableResponse extends Data.TaggedError("RetryableResponse")<{ readonly response: Response }> {}

/**
 * Every page of a cursor-paged operation, in order: `page(after)` answers a page and the cursor of the next one
 * (`next`, `cursor` with `more`, or `after`), and iteration stops when there is none. Use it with any listing that
 * pages (`for await (const page of pages((after) => client.projects.systemView(id, view, { after })))`).
 */
export function pages<Page extends object>(
  page: (after: string | undefined) => Promise<Page>,
  options: { readonly maxPages?: number } = {},
): AsyncIterable<Page> {
  const limit = options.maxPages ?? 10_000;
  return {
    [Symbol.asyncIterator]() {
      let after: string | undefined;
      let done = false;
      let count = 0;
      return {
        next: () => done || count >= limit
          ? Promise.resolve({ done: true as const, value: undefined })
          : page(after).then((value) => {
            count += 1;
            const record = value as { next?: unknown; cursor?: unknown; more?: unknown; after?: unknown };
            const following = typeof record.next === "string" ? record.next
              : typeof record.cursor === "string" && record.more === true ? record.cursor
                : typeof record.after === "string" ? record.after : undefined;
            if (following === undefined || following === after) done = true;
            after = following;
            return { done: false as const, value };
          }),
      };
    },
  };
}

export interface ZelavisRuntimeConfigResponse {
  pluginOperations?: readonly PluginOperation[];
  rootPath: string;
  api: {
    basePath: string;
    version: string;
  };
  runtime?: {
    engine?: string;
    availableEngines?: readonly string[];
  };
  [key: string]: unknown;
}

export interface ZelavisDashboardSettingsResponse {
  rootPath?: {
    current: string;
    desired: string;
    pending?: string | null;
    restartRequired: boolean;
  };
  runtimeEngine?: {
    current: string;
    desired: string;
    available: readonly string[];
  };
  [key: string]: unknown;
}

export interface ZelavisDashboardSettingsUpdate {
  rootPath?: string;
  theme?: "light" | "dark" | "auto";
  runtimeEngine?: "node" | "bun" | "deno";
  pageBuilderEnabled?: boolean;
  preferences?: Record<string, unknown>;
}

export interface ZelavisRuntimeAccessResponse {
  readonly mode: string;
  readonly label: string;
  readonly principal: {
    readonly id: string;
    readonly type: string;
    readonly roles?: readonly string[];
    readonly permissions?: readonly string[];
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
}

export interface ZelavisMcpClientTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: Record<string, unknown>;
}

export interface ZelavisMcpCallResult {
  readonly content: readonly { readonly type: string; readonly text?: string; readonly [key: string]: unknown }[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export interface ZelavisMcpClient {
  readonly endpoint: string;
  request(message?: unknown, headers?: HeadersInit, signal?: AbortSignal): Promise<Response>;
  rpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  listTools(): Promise<readonly ZelavisMcpClientTool[]>;
  callTool(name: string, args?: Record<string, unknown>): Promise<ZelavisMcpCallResult>;
}

export interface ZelavisClient {
  readonly mcp: ZelavisMcpClient;
  app<Shape extends ZelavisAppClientShape = ZelavisAppClient>(projectId?: string, options?: ZelavisAppClientOptions): ZelavisTypedAppConnection<Shape>;
  readonly plugins: RegisteredPluginClients;
  readonly baseUrl: URL;
  readonly rootPath: string;
  pluginOperations(): Promise<readonly PluginOperation[]>;
  request(
    path: string,
    options?: ZelavisClientRequestOptions,
  ): Promise<Response>;
  json<T = unknown>(
    path: string,
    options?: ZelavisClientRequestOptions,
  ): Promise<T>;
  /** Platform Projects, over `/runtime/projects`. Same contract as `zelavis projects`. */
  readonly projects: ZelavisProjectsClient;
  /** The marketplace allow-list, over `/runtime/marketplace`. Same contract as `zelavis marketplace`. */
  readonly marketplace: ZelavisMarketplaceClient;
  readonly updates: ZelavisUpdatesClient;
  readonly logs: ZelavisLogsClient;
  readonly debug: ZelavisDebugClient;
  /** Operational host and per-Project telemetry, over `/runtime/metrics`. Same contract as `zelavis metrics`. */
  readonly metrics: ZelavisMetricsClient;
  /** Attributable usage metering, quotas/alerts, and DR drills, over `/runtime/usage`. Same contract as `zelavis usage`. */
  readonly usage: ZelavisUsageClient;
  /** Project-scoped planning (issues, cycles, roadmap), over `/runtime/projects/:id/planning`. Same contract as `zelavis planning`. */
  planning(projectId: string): ZelavisPlanningClient;
  /** Project-scoped real-time collaboration (presence, shared editing, comments, SSE stream). Same contract as `zelavis collaboration`. */
  collaboration(projectId: string): ZelavisCollaborationClient;
  readonly terminal: ZelavisTerminalClient;
  /** Nodes that join this Platform, over `/runtime/nodes`. Same contract as `zelavis nodes`. */
  readonly nodes: ZelavisNodesClient;
  readonly shardPlacement: ZelavisShardPlacementClient;
  /** Cloud capacity, over `/runtime/cloud`. Same contract as `zelavis cloud`. */
  readonly cloud: ZelavisCloudClient;
  /** The Platform's own email delivery, over `/email` (`system.settings.manage`). Same contract as `zelavis email`. */
  readonly email: ZelavisEmailClient;
  readonly registrar: ZelavisRegistrarClient;
  /**
   * App data in one App Project, as the caller's own Tenant.
   *
   * A function rather than an object because the Project is part of the
   * address: there is no ambient "current Project", and inventing one is how a
   * client ends up writing another App's records.
   */
  data(projectId: string): ZelavisDataClient;
  /**
   * The files an App Project stores, through the Project proxy with the caller's own Project authority
   * (`project.view` reads, `project.runtime.manage` writes). Same contract as `zelavis storage`.
   */
  storage(projectId: string): ZelavisStorageClient;
  /**
   * An App Project's cross-Tenant indexes: one collection's documents from every Tenant, queried from one
   * partition. Reading and querying need `database.inspect` (carried by `project.view`); defining, dropping and
   * refreshing need `database.indexes.manage` (carried by `project.runtime.manage`). Same contract as
   * `zelavis cross-tenant-indexes`.
   */
  crossTenantIndexes(projectId: string): ZelavisCrossTenantIndexesClient;
  /**
   * The leader side of an App Project's database for followers on other hosts: its partitions' stats, records
   * and log a page at a time, holds on the log, acknowledgments and the change feed. Every call needs
   * `database.replicate` (carried by `project.runtime.manage`). Pass it to `remoteLeader` from `zelavis/db` to
   * follow a partition from anywhere. Same contract as `zelavis followers`.
   */
  followers(projectId: string): ZelavisFollowersClient;
  /**
   * An App Project's shards on other Nodes: where each shard lives, and the durable operation that places virtual
   * ranges on a new shard (the Platform chooses the Node within the Project's allocation) or gives one back. Listing
   * needs `database.inspect`; placing and releasing need `database.shards.manage` (carried by
   * `project.runtime.manage`). Same contract as `zelavis shards`.
   */
  shards(projectId: string): ZelavisShardsClient;
  /** The Fabric's nodes, Project placements and migrations. Same contract as `zelavis fabric`. */
  readonly fabric: ZelavisFabricClient;
  /** The Platform's writer-lease authority, over `/runtime/writer-leases`. Same contract as `zelavis leases`. */
  readonly writerLeases: ZelavisWriterLeasesClient;
  /** The Assistant's threads, replies, approvals, providers and audit. Same contract as `zelavis assistant`. */
  readonly assistant: ZelavisAssistantClient;
  /** Where Projects may run. Same contract as `zelavis isolation`. */
  readonly isolation: ZelavisIsolationClient;
  /** Registering, installing and listing the services that extend others. Same contract as `zelavis services`. */
  readonly services: ZelavisServicesClient;
  /** The Agent's status and operations. Same contract as `zelavis agent status`. */
  readonly agent: ZelavisAgentClient;
  /**
   * The functions, jobs, schedules and webhooks an App Project runs, through the Project proxy
   * (`project.view` reads, `project.runtime.manage` changes and runs). Same contract as `zelavis workloads`.
   */
  workloads(projectId: string): ZelavisWorkloadsClient;
  /** Host operations, over `/runtime/host-operations`. Same contract as `zelavis host-operations`. */
  readonly hostOperations: ZelavisHostOperationsClient;
  readonly environment: ZelavisEnvironmentClient;
  /** Proxy-neutral Edge management. Same contract as `zelavis edge`. */
  readonly edge: ZelavisEdgeClient;
  /** Accounts, login ceremonies, sessions, provider settings, and service clients. */
  readonly auth: ZelavisAuthClient;
  readonly runtime: {
    readonly systemStore: {
      namespaces(): Promise<readonly ZelavisSystemStoreNamespace[]>;
      records(namespace: string, options?: { limit?: number; after?: string }): Promise<ZelavisSystemStorePage>;
    };
    /**
     * The Platform's own scheduled, encrypted, off-site backups of its System Store (`server.backups.manage`).
     * Same contracts as `zelavis backups schedules|create-schedule|delete-schedule|run|runs|verify|restore`.
     */
    readonly backups: {
      schedules(): Promise<ReadonlyArray<BackupSchedule>>;
      createSchedule(input: BackupScheduleInput): Promise<BackupSchedule & { readonly recoveryKey: string }>;
      deleteSchedule(input: { readonly name: string; readonly confirm: string }): Promise<{ readonly name: string }>;
      run(name: string): Promise<BackupRun>;
      runs(options?: { readonly schedule?: string }): Promise<ReadonlyArray<BackupRun>>;
      verify(input: { readonly schedule: string; readonly runId: string }): Promise<BackupRun>;
      restore(input: { readonly schedule: string; readonly runId: string; readonly recoveryKey?: string }): Promise<BackupRun>;
      drill(input: { readonly schedule: string; readonly runId?: string }): Promise<BackupRun>;
      /**
       * Drill a run another host made — a Project's or another Platform's — from its target, schedule name and
       * recovery key alone, as a machine that lost that host would. Records nothing and keeps nothing here.
       */
      drillFrom(input: { readonly target: BackupTarget; readonly schedule: string; readonly recoveryKey: string; readonly runId?: string }): Promise<ForeignDrill>;
    };
    access(): Promise<ZelavisRuntimeAccessResponse>;
    serviceSources(): Promise<{ sources: readonly ServiceSourceDiagnostic[] }>;
    config(): Promise<ZelavisRuntimeConfigResponse>;
    menu(options?: {
      readonly includeDynamic?: boolean;
      readonly projectId?: string;
    }): Promise<ZelavisRuntimeMenuResponse>;
    settings(): Promise<ZelavisDashboardSettingsResponse>;
    updateSettings(
      update: ZelavisDashboardSettingsUpdate,
    ): Promise<ZelavisDashboardSettingsResponse>;
  };
}


/**
 * App data for one Zelavis App Project, as the caller's own Tenant.
 *
 * The Tenant is never a parameter here. It is resolved from the authenticated
 * principal and signed into the Gateway envelope, so a client can address only
 * its own records however it composes a request. Reaching this surface needs
 * `project.data.read`/`project.data.write`/`project.data.define` on the Project and no Platform
 * authority over it — the same contract as `zelavis data`.
 */
export interface ZelavisDataClient {
  /** Bounded Tenant change feed; continue with the returned cursor, including empty pages. */
  readonly events: { read(input?: Omit<ReadDomainEventsInput, "after"> & { readonly after?: string }): Promise<DomainEventPage> };
  readonly collections: {
    list(): Promise<readonly ZelavisDataCollection[]>;
    modalities(collection: string): Promise<ZelavisDataCollectionModalities>;
    /**
     * How many documents a collection holds, counted from its identifiers in the index without reading
     * the documents: linear in the collection. Same contract as `zelavis data count`.
     */
    count(collection: string): Promise<number>;
    create(input: ZelavisDataCollectionCreateInput): Promise<ZelavisDataCollection>;
    /**
     * Choose which fields a collection indexes and rewrite its documents under
     * the choice; `null` indexes every field again.
     */
    setColumns(collection: string, columns: readonly string[] | null): Promise<ZelavisDataColumnsResult>;
    exists(collection: string): Promise<boolean>;
    /**
     * Removes a collection and everything in it.
     *
     * Refused while another collection references this one. There is no undo:
     * the documents are gone, not archived.
     */
    drop(collection: string): Promise<boolean>;
    /**
     * How text in a collection becomes searchable terms (`{ fields, language?, stemming?, … }`), and the
     * backfill that follows. The database's own analyzer definition, passed through.
     */
    setAnalyzer(collection: string, analyzer: Analyzer): Promise<ZelavisDataSuccess<"analyze">>;
    /** Which field holds geometry and how it is indexed (`{ field, … }`). The database's own definition, passed through. */
    setSpatial(collection: string, spatial: SpatialIndex): Promise<ZelavisDataSuccess<"locate">>;
    /** Which field holds an embedding and how it is compared (`{ field, dimension, metric, … }`). Passed through. */
    setEmbedding(collection: string, embedding: EmbeddingIndex): Promise<ZelavisDataSuccess<"embed">>;
    /** Write documents back so their postings match today's lenses: one collection, or every one. */
    rewrite(collection?: string): Promise<ZelavisDataSuccess<"rewrite">>;
  };
  readonly documents: {
    insert(collection: string, input: ZelavisDataInsertInput): Promise<ZelavisDataDocument>;
    get(collection: string, id: string): Promise<ZelavisDataDocument | undefined>;
    /** Retrieve multiple documents by ID in one batch, preserving requested order for found IDs. */
    getMany(collection: string, input: { readonly ids: readonly string[]; readonly select?: readonly string[] }): Promise<readonly ZelavisDataDocument[]>;
    /** Documents matching a query, up to `limit`. */
    query(collection: string, input?: ZelavisDataQueryInput): Promise<readonly ZelavisDataDocument[]>;
    /** Matching-corpus statistics, summed across partitions for global BM25 scoring. */
    searchStatistics(collection: string, input: ZelavisDataQueryInput & { readonly search: string }): Promise<SearchStatistics>;
    /** Operator-only cross-Tenant read through the Project proxy; requires project.view. */
    scatter(collection: string, input?: Omit<ScatterFindInput, "collection" | "concurrency">): Promise<ScatterResult<ScatteredDocument>>;
    /** One page plus the cursor that continues it. */
    page(collection: string, input?: ZelavisDataPageInput): Promise<ZelavisDataPage>;
    update(collection: string, id: string, input: ZelavisDataUpdateInput): Promise<ZelavisDataDocument>;
    delete(collection: string, id: string, input?: ZelavisDataDeleteInput): Promise<boolean>;
    /** Several changes applied atomically, in the order given. */
    write(input: ZelavisDataWriteInput): Promise<readonly ZelavisDataWritten[]>;
    /** Breadth-first traversal along a declared edge: `{ id, edge, edgeCollection?, direction?, maxDepth?, maxVisits?, where? }`. */
    traverse(collection: string, input: Omit<TraverseInput, "collection">): Promise<TraverseResult>;
    /** One aggregate over matching documents: `{ measure, op, where?, related?, search?, geometry?, linked? }`. */
    covariance(collection: string, input: Omit<CovarianceInput, "collection">): Promise<Summary>;
    histogram(collection: string, input: Omit<MeasureHistogramInput, "collection">): Promise<MeasureHistogram>;
    summarize(collection: string, input: Omit<SummarizeInput, "collection">): Promise<Summary>;
    /** An aggregate per group: `summarize`'s input plus `{ groupBy, groups? }`. */
    summarizeBy(collection: string, input: Omit<SummarizeInput, "collection"> & { readonly groupBy: string; readonly groups?: number }): Promise<{ readonly groups: readonly GroupedSummary[] }>;
    /** The documents other collections' references name, resolved in one pass: `{ documents, references? }`. */
    related(collection: string, input: { readonly documents: readonly ZelavisDataDocument[]; readonly references?: readonly string[] }): Promise<{ readonly documents: readonly RelatedDocuments[] }>;
  };
  /** Composite indexes over a collection's documents (`{ name, fields: [{ path, direction?, nulls? }], unique? }`). */
  readonly indexes: {
    create(collection: string, input: Omit<IndexDefinition, "collection">): Promise<ZelavisDataSuccess<"createIndex">>;
    drop(collection: string, name: string): Promise<ZelavisDataDropped>;
  };
  /** What every document's values must satisfy: `{ name, where }`. */
  readonly checks: {
    add(collection: string, input: Omit<CheckConstraint, "collection">): Promise<ZelavisDataSuccess<"addCheck">>;
    drop(collection: string, name: string): Promise<ZelavisDataDropped>;
  };
  /** Fields naming documents of other collections: `{ name, path, collection, onDelete? }`. */
  readonly references: {
    add(collection: string, input: Omit<ReferenceConstraint, "from">): Promise<ZelavisDataSuccess<"addReference">>;
    drop(collection: string, name: string): Promise<ZelavisDataDropped>;
  };
  /** Stored answers to fixed measure questions, each published with the log position it was computed at. */
  readonly aggregates: {
    list(): Promise<{ readonly aggregates: ReadonlyArray<MaterializedAggregate> }>;
    get(name: string): Promise<MaterializedAggregate>;
    define(input: AggregateDefinition): Promise<MaterializedAggregate>;
    refresh(name: string): Promise<MaterializedAggregate>;
    drop(name: string): Promise<{ readonly name: string }>;
  };
  /**
   * A collection's documents read in from another system's CSV, NDJSON or JSON export: `plan` (dry run),
   * `run` (idempotent bounded batches, continued from `next`) and `verify` (counts and checksums).
   * Same contract as `zelavis data import-plan|import-run|import-verify`.
   */
  readonly imports: {
    plan(collection: string, source: Omit<ImportSource, "collection">): Promise<ImportPlan>;
    run(collection: string, source: Omit<ImportSource, "collection"> & { readonly importId: string; readonly offset?: number; readonly limit?: number }): Promise<ImportRun>;
    verify(collection: string, source: Omit<ImportSource, "collection">): Promise<ImportVerification>;
  };
  /** Versioned schemas. A version governs what is accepted next, not what is already stored. */
  readonly schemas: {
    export(options?: SchemaExportOptions): Promise<LogicalSchemaBundle>;
    import(options: SchemaImportOptions): Promise<SchemaImportResult>;
    types(options?: SchemaExportOptions): Promise<GeneratedSchemaTypes>;
    /** Every collection with a schema, and its active version. */
    list(): Promise<{ readonly collections: readonly CollectionSchemaSummary[] }>;
    versions(collection: string): Promise<{ readonly collection: string; readonly schemas: readonly StoredCollectionSchema[] }>;
    /** Save a version (`{ version, fields, activate? }`). */
    save(collection: string, input: Omit<CollectionSchema, "collection">): Promise<StoredCollectionSchema | ActivatedSchema>;
    /**
     * Activate a version: apply the lens declarations it implies, re-derive
     * stored documents under them, then publish it. `activation` reports what
     * was declared and what was skipped, and why.
     */
    activate(collection: string, version: number): Promise<ActivatedSchema>;
    /** Activations recorded and not yet published (interrupted or running). */
    activations(): Promise<{ readonly activations: readonly PendingActivation[] }>;
    /** Run every pending activation again. */
    resumeActivations(): Promise<{ readonly published: number }>;
    /** Check a document's data against the active schema without writing it. */
    validate(collection: string, data: Readonly<Record<string, unknown>>): Promise<SchemaValidationResult>;
  };
  /** Series the database derives from the event log. Bodies are the database's own vocabulary, passed through. */
  readonly timeseries: {
    list(): Promise<{ readonly series: readonly TimeSeriesSummary[] }>;
    /** Points in a range: `{ start?, end?, limit?, order?, tags? }`. */
    range(series: string, input?: RangeInput): Promise<{ readonly points: readonly TimeSeriesPoint[] }>;
    /** One aggregate over a range: `{ op, start?, end?, p?, tags? }`. */
    aggregate(series: string, input: AggregateInput): Promise<{ readonly value: number }>;
    /** An aggregate per interval: `{ interval, step?, op?, start?, end?, fill?, p?, tags? }`. */
    windows(series: string, input: WindowsInput): Promise<{ readonly buckets: readonly TimeSeriesBucket[] }>;
    /** A moving aggregate: `{ window, op?, start?, end?, p?, tags? }`. */
    moving(series: string, input: MovingInput): Promise<{ readonly points: readonly TimeSeriesPoint[] }>;
    /** Counts per bin: `{ bins?, boundaries?, step?, min?, max?, start?, end?, tags? }`. */
    histogram(series: string, input?: HistogramInput): Promise<HistogramResult>;
    /** Values on a regular step: `{ step, method?, start?, end?, tags? }`. */
    interpolate(series: string, input: InterpolateInput): Promise<{ readonly points: readonly TimeSeriesPoint[] }>;
    /** Bring the series up to the event log's head. */
    ingest(series: string): Promise<IngestResult>;
  };
  /** Whether the Project's database answers, and what it reports about itself. */
  health(): Promise<ZelavisDataHealth>;
  /** A collection addressed by document id, over the same payloads and projections. */
  readonly kv: {
    get(namespace: string, key: string): Promise<ZelavisDataKeyValueEntry | undefined>;
    has(namespace: string, key: string): Promise<boolean>;
    set(
      namespace: string,
      key: string,
      value: Readonly<Record<string, unknown>>,
      options?: ZelavisDataKeyValueSetOptions,
    ): Promise<ZelavisDataKeyValueEntry>;
    remove(
      namespace: string,
      key: string,
      options?: Pick<ZelavisDataKeyValueSetOptions, "expectedVersion" | "idempotencyKey">,
    ): Promise<boolean>;
    scan(namespace: string, options?: {
      readonly prefix?: string;
      readonly lower?: string;
      readonly upper?: string;
      readonly direction?: "asc" | "desc";
      readonly limit?: number;
      readonly after?: string;
    }): Promise<ZelavisDataKeyValuePage>;
    changes(namespace: string, options?: {
      readonly after?: string;
      readonly limit?: number;
    }): Promise<ZelavisDataKeyValueChanges>;
    write(namespace: string, input: {
      readonly operations: ReadonlyArray<ZelavisDataKeyValueWrite>;
      readonly idempotencyKey?: string;
    }): Promise<ReadonlyArray<ZelavisDataKeyValueEntry | { readonly key: string; readonly deleted: boolean }>>;
    size(namespace: string): Promise<number>;
    clear(namespace: string): Promise<number>;
  };
  /**
   * The Tenant's transactional outbox: messages emitted with writes
   * (`documents.write({ emit })`) or on their own, read back in commit order.
   * Reading needs only `project.data.read`. Same contract as `zelavis data outbox`.
   */
  readonly outbox: {
    /**
     * Emit one message and answer with its id. Without an id of its own, a
     * message emitted with an idempotency key takes `idempotent:<key>`.
     */
    emit(input: ZelavisDataOutboxEmit & ZelavisDataIdempotent): Promise<{ readonly id: string }>;
    read(options?: { readonly after?: string; readonly limit?: number; readonly topic?: string }): Promise<ZelavisDataOutboxPage>;
    /** Remove handled messages, up to 1000 ids; ids not held are skipped. */
    remove(ids: readonly string[]): Promise<{ readonly removed: number }>;
  };
  /**
   * Durable entities: send a message to an entity (`type`, `id`) and read what became of it. A handler for the type
   * (an `entity` workload) processes its messages one at a time, in order, committing its writes with each
   * message's processed mark. Sending and cancelling need `project.data.write`, reading `project.data.read`.
   * `tenantId` names another Tenant, which needs `database.inspect`. Same contract as `zelavis data entity-*`.
   */
  readonly entities: {
    send(input: {
      readonly type: string; readonly id: string; readonly tag: string; readonly payload: Readonly<Record<string, unknown>>;
      readonly primaryKey?: string; readonly deliverAt?: string; readonly tenantId?: string;
    }): Promise<{ readonly message: EntityMessage; readonly duplicate: boolean }>;
    message(input: { readonly type: string; readonly id: string; readonly messageKey: string; readonly tenantId?: string }): Promise<EntityMessage>;
    cancel(input: { readonly type: string; readonly id: string; readonly messageKey: string; readonly tenantId?: string }): Promise<{ readonly cancelled: boolean; readonly message?: EntityMessage }>;
    state(input: { readonly type: string; readonly id: string; readonly tenantId?: string }): Promise<EntityState>;
    mailbox(input: { readonly type: string; readonly id: string; readonly after?: string; readonly limit?: number; readonly tenantId?: string }): Promise<{ readonly messages: readonly EntityMessage[]; readonly next?: string }>;
    list(input: { readonly type: string; readonly after?: string; readonly limit?: number; readonly tenantId?: string }): Promise<{ readonly entities: readonly EntityState[]; readonly next?: string }>;
  };
}

export interface ZelavisDataKeyValueEntry {
  readonly key: string;
  readonly value: Readonly<Record<string, unknown>>;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt?: string;
}

export interface ZelavisDataKeyValueSetOptions extends ZelavisDataIdempotent {
  readonly expectedVersion?: number;
  readonly ifAbsent?: boolean;
  readonly expiresAt?: string;
  readonly ttlMs?: number;
}

export type ZelavisDataKeyValueWrite =
  | {
    readonly _tag: "Set";
    readonly key: string;
    readonly value: Readonly<Record<string, unknown>>;
    readonly expectedVersion?: number;
    readonly ifAbsent?: boolean;
    readonly expiresAt?: string;
    readonly ttlMs?: number;
  }
  | { readonly _tag: "Remove"; readonly key: string; readonly expectedVersion?: number };

export interface ZelavisDataKeyValuePage {
  readonly entries: ReadonlyArray<ZelavisDataKeyValueEntry>;
  readonly next?: string;
}

export interface ZelavisDataKeyValueChange {
  readonly cursor: string;
  readonly eventId: string;
  readonly key: string;
  readonly type: "set" | "remove";
  readonly revision: number;
  readonly timestamp: string;
  readonly value?: Readonly<Record<string, unknown>>;
}

/**
 * One read of a namespace's changes. Continue from `cursor`, which moves past
 * writes elsewhere too, rather than from the last change; `more` says the read
 * stopped before the end of the log.
 */
export interface ZelavisDataKeyValueChanges {
  readonly changes: ReadonlyArray<ZelavisDataKeyValueChange>;
  readonly cursor?: string;
  readonly more: boolean;
}

export interface ZelavisDataCollection {
  readonly name: string;
  readonly surface?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** The fields it indexes for equality, ranges and order; absent, every field. */
  readonly columns?: readonly string[];
}

export interface ZelavisDataCollectionModalities {
  readonly collection: string;
  readonly document: { readonly status: "ready" };
  readonly keyValue: { readonly status: "ready"; readonly key: "document.id" };
  readonly events: { readonly status: "ready" };
  /** Every scalar unless the collection declares its columns. */
  readonly columns: { readonly status: "ready"; readonly fields: "all-json-scalars" | readonly string[] };
  readonly search: { readonly status: "ready" | "requires-declaration"; readonly fields: readonly string[] };
  readonly measures: { readonly status: "ready" | "requires-declaration"; readonly fields: readonly string[] };
  readonly graph: { readonly status: "ready" | "requires-declaration"; readonly edges: readonly string[] };
  readonly spatial: { readonly status: "ready" | "requires-declaration"; readonly fields: readonly string[] };
  readonly vector: { readonly status: "ready" | "requires-declaration"; readonly field?: string };
}

export interface ZelavisDataCollectionCreateInput {
  readonly name: string;
  readonly surface?: "database" | "content";
  readonly metadata?: Readonly<Record<string, unknown>>;
  /**
   * The fields to index for equality, ranges and order, each covering itself
   * and everything below it. Omitted, every field is indexed. Fewer is cheaper
   * to write and store; a query on another field is refused.
   */
  readonly columns?: readonly string[];
}

export interface ZelavisDataColumnsResult {
  readonly columns: readonly string[] | null;
  /** Documents written back under the new choice. */
  readonly documents: number;
}

export interface ZelavisDataDocument {
  readonly id: string;
  readonly collection: string;
  readonly version: number;
  readonly data: Readonly<Record<string, unknown>>;
}

/** A write that may be retried without being applied twice. */
export interface ZelavisDataIdempotent {
  readonly idempotencyKey?: string;
}

export interface ZelavisDataInsertInput extends ZelavisDataIdempotent {
  readonly id?: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** One stored file as the storage service describes it. */
export interface ZelavisStorageFile {
  readonly path: string;
  readonly size?: number;
  readonly updatedAt?: string;
  readonly contentType?: string;
  readonly cacheControl?: string;
  readonly contentDisposition?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /** SHA-256 of the bytes, hex, computed when the file was written. */
  readonly checksum?: string;
}

export interface ZelavisCrossTenantIndexesClient {
  list(): Promise<{ readonly indexes: readonly CrossTenantIndexSummary[] }>;
  get(name: string): Promise<CrossTenantIndexSummary>;
  /** Fixed once defined: drop it and define it again to change it. Filled by the next refresh. */
  define(definition: CrossTenantIndexDefinition): Promise<CrossTenantIndexSummary>;
  /** Removes the index and what it holds; the Tenants' documents are untouched. */
  drop(name: string): Promise<{ readonly name: string; readonly entries: number }>;
  /** Reads every Tenant's log now, instead of waiting for the background refresh. */
  refresh(name: string): Promise<CrossTenantRefreshResult>;
  /** One page of matches across Tenants; filters and order use the source documents' declared columns. */
  query(name: string, input?: Omit<CrossTenantQueryInput, "index">): Promise<CrossTenantQueryResult>;
}

/** A partition's stats as the leader keeps them. */
export interface ZelavisLeaderStats {
  readonly records: number;
  readonly bytes: number;
  readonly head: number;
  readonly compactedTo: number;
  readonly nextSeq: number;
  readonly seeding: boolean;
  readonly incarnation?: string;
  readonly lineage?: ReadonlyArray<{ readonly partition: string; readonly upTo: number }>;
}

export interface ZelavisShardResources {
  readonly cpuCores: number;
  readonly memoryBytes: number;
  readonly diskBytes: number;
}

export interface ZelavisShardOperation {
  readonly kind: "place" | "release" | "replicate" | "unreplicate";
  readonly of?: string;
  readonly operationId: string;
  readonly shardId: string;
  readonly virtualRanges: ReadonlyArray<number>;
  readonly into?: string;
  readonly resources?: ZelavisShardResources;
  readonly phase: "requested" | "reserved" | "activated" | "opened" | "moving" | "moved" | "closed" | "released" | "done" | "failed";
  readonly nodeId?: string;
  readonly epoch?: number;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly error?: string;
}

export interface ZelavisShardReplica {
  readonly shardId: string;
  readonly nodeId?: string;
  readonly epoch?: number;
  readonly state?: string;
  readonly engine?: import("../db/storage-engine.js").EngineName;
  readonly status: "seeding" | "following" | "behind" | "unavailable";
  readonly heldAsOf?: string;
  readonly lagMillis?: number;
  readonly colocated?: true;
}

export interface ZelavisShardDescription {
  readonly shardId: string;
  readonly location: "local" | "remote";
  readonly virtualRanges: number;
  readonly nodeId?: string;
  readonly epoch?: number;
  readonly state?: string;
  readonly engine?: import("../db/storage-engine.js").EngineName;
  /** False for a remote shard the Project could not open because its Node is not answering; it is tried again in the background. */
  readonly available?: boolean;
  readonly replica?: ZelavisShardReplica;
}

export interface ZelavisShardsClient {
  /** Every shard with where it lives, and the latest shard operation. */
  list(): Promise<{ readonly shards: ReadonlyArray<ZelavisShardDescription>; readonly operation: ZelavisShardOperation | null }>;
  /** Place virtual ranges on a new shard on another Node; answers the recorded operation, which carries on in the background. */
  place(input: { readonly virtualRanges: ReadonlyArray<number>; readonly resources: ZelavisShardResources; readonly shardId?: string }): Promise<ZelavisShardOperation>;
  /** Move a remote shard's ranges to `into`, close it and give it back to the Platform. */
  release(shardId: string, input: { readonly into: string }): Promise<ZelavisShardOperation>;
  /** Reserve a durability copy of a shard on another Node. */
  replicate(shardId: string, input: { readonly diskBytes: number }): Promise<ZelavisShardOperation>;
  /** Stop the copy and give its storage back. */
  unreplicate(shardId: string): Promise<ZelavisShardOperation>;
  /** The latest shard operation, `null` when there has been none. */
  operation(): Promise<ZelavisShardOperation | null>;
}

export interface ZelavisFollowersClient {
  /** What the leader's partition holds: what a follower compares its copy against. */
  stats(partition: string): Promise<ZelavisLeaderStats>;
  /** A page of the partition's records after `after`, at most `limit` (1 to 512), bodies as base64. */
  records(partition: string, input: { readonly after?: number; readonly limit: number }): Promise<{ readonly records: ReadonlyArray<Record<string, unknown>> }>;
  /** A page of the partition's log after (or `from`, including) a cursor, at most `limit` (1 to 512). */
  log(partition: string, input: { readonly after?: string; readonly from?: string; readonly limit: number }): Promise<{ readonly events: ReadonlyArray<Record<string, unknown>> }>;
  /** Hold the log at `position` for `ttlMillis` under `id`, on the leader's own placement. */
  hold(partition: string, input: { readonly id: string; readonly position: number; readonly ttlMillis: number }): Promise<{ readonly position: number }>;
  /** End a hold early. */
  release(partition: string, id: string): Promise<{ readonly released: boolean }>;
  /** Report that `follower` holds the partition's log through `position`, after its own commit. */
  acknowledge(partition: string, input: { readonly follower: string; readonly position: number }): Promise<{ readonly follower: string; readonly position: number }>;
  /** How far each follower has reported holding the partition. */
  acknowledgments(partition: string): Promise<{ readonly partition: string; readonly followers: ReadonlyArray<{ readonly name: string; readonly position: number }> }>;
  /** The partition's writer lease: holder, epoch, expiry, acknowledged head, and whether this database holds it. */
  lease(partition: string): Promise<ZelavisWriterLeaseStatus>;
  /**
   * Take over the partition's writer lease with this database's follower copy: refused (409) while the lease is live
   * (`LeaseStillHeld`) or the copy lacks acknowledged positions (`FollowerBehind`) unless `allowDataLoss`.
   */
  promote(partition: string, input: { readonly owner: string; readonly ttlMillis: number; readonly allowDataLoss?: boolean }): Promise<{ readonly lease: ZelavisWriterLease; readonly lostPositions: number }>;
  /** Give up the lease this database holds, so a follower can be promoted at once. */
  demote(partition: string): Promise<{ readonly released: boolean }>;
  /**
   * The partitions written since `cursor` (the previous answer's), oldest first, each once; waits up to `timeoutMillis`
   * when none is owed. Without a cursor the answer is the current position and `resync: true`. The cost is the
   * changes, whatever the number of partitions; a cursor the leader cannot answer is a `resync` too.
   */
  feed(input?: { readonly cursor?: string; readonly partitions?: ReadonlyArray<string>; readonly timeoutMillis?: number; readonly declarations?: number }): Promise<{ readonly cursor: string; readonly partitions: ReadonlyArray<string>; readonly resync: boolean; readonly more: boolean; readonly declarations: number }>;
  /** The Tenant partitions with their log heads, `limit` (1 to 1000) at a time; `next` continues. */
  partitions(input?: { readonly after?: string; readonly limit?: number }): Promise<{ readonly partitions: ReadonlyArray<{ readonly partition: string; readonly head: number }>; readonly next?: string }>;
  /** The placement classes and divisions the leader has declared, for a follower to declare too: they carry no data. */
  declarations(): Promise<{
    readonly placements: { readonly version: number; readonly collections: Readonly<Record<string, string>> };
    readonly subdivisions: { readonly version: number; readonly tenants: Readonly<Record<string, ReadonlyArray<string>>> };
  }>;
}

export interface ZelavisWriterLease {
  readonly partition: string;
  readonly owner: string;
  readonly epoch: number;
  /** Epoch milliseconds; 0 once released. */
  readonly expiresAt: number;
  readonly acknowledgedHead: number;
}
export interface ZelavisWriterLeaseStatus {
  readonly partition: string;
  readonly lease?: ZelavisWriterLease;
  readonly expired?: boolean;
  readonly held: boolean;
}

export interface ZelavisStorageClient {
  /** Files under `prefix` (all of them without one), with a ready-to-use reference to each. */
  list(prefix?: string): Promise<{ readonly files: readonly ZelavisStorageFile[]; readonly references: readonly ZelavisFileReference[] }>;
  /** A file's description and reference without its bytes. */
  metadata(path: string): Promise<{ readonly file: ZelavisStorageFile; readonly reference: ZelavisFileReference }>;
  /** A file's bytes and the headers it is served with. */
  read(path: string): Promise<{ readonly bytes: Uint8Array; readonly contentType: string; readonly cacheControl?: string; readonly contentDisposition?: string; readonly checksum?: string }>;
  /** Store bytes (or UTF-8 text) at a path, replacing what was there. `metadata` travels as `x-file-meta-*` headers. */
  write(path: string, body: Uint8Array | string, options?: {
    readonly contentType?: string;
    readonly cacheControl?: string;
    readonly contentDisposition?: string;
    readonly metadata?: Readonly<Record<string, string>>;
  }): Promise<{ readonly file: ZelavisStorageFile; readonly reference: ZelavisFileReference }>;
  /** Remove a file. Refused when there is none. */
  delete(path: string): Promise<{ readonly deleted: boolean; readonly path: string }>;
  /**
   * Copy files in from another system's S3-compatible bucket, a page at a time (continue from `next`); files
   * already here with the same SHA-256 are skipped. Same contract as `zelavis storage import`.
   */
  import(input: {
    readonly source: { readonly kind: "s3"; readonly bucket: string; readonly region: string; readonly accessKeyId: string; readonly secretAccessKey: string; readonly endpoint?: string; readonly prefix?: string; readonly forcePathStyle?: boolean };
    readonly into?: string; readonly after?: string; readonly limit?: number;
  }): Promise<{ readonly copied: number; readonly skipped: number; readonly bytes: number; readonly next?: string }>;
  /** The storage's quota (`maxBytes`, `maxFileBytes`) and what it holds. Same contract as `zelavis storage quota`. */
  quota(): Promise<{ readonly quota: { readonly maxBytes?: number; readonly maxFileBytes?: number }; readonly usage: { readonly bytes: number; readonly files: number } }>;
  /** Set the quota (`storage.manage`). Same contract as `zelavis storage set-quota`. */
  setQuota(input: { readonly maxBytes?: number; readonly maxFileBytes?: number }): Promise<{ readonly quota: { readonly maxBytes?: number; readonly maxFileBytes?: number }; readonly usage: { readonly bytes: number; readonly files: number } }>;
  /**
   * A signed, single-use upload link: `url` is where a browser `PUT`s the bytes with no credentials. The upload
   * waits in staging until `confirmUpload`. Same contract as `zelavis storage create-upload`.
   */
  createUpload(input: { readonly path: string; readonly maxBytes: number; readonly contentType?: string; readonly expiresInSeconds?: number }): Promise<{ readonly id: string; readonly path: string; readonly maxBytes: number; readonly contentType?: string; readonly expiresAt: string; readonly token: string; readonly url: string }>;
  /** Send an upload's bytes to its link. Same contract as `zelavis storage upload`. */
  upload(token: string, body: Uint8Array | string, options?: { readonly contentType?: string }): Promise<{ readonly id: string; readonly size: number; readonly sha256: string }>;
  /** Make a received upload a file, checked against `sha256` and `size` when given. Same contract as `zelavis storage confirm-upload`. */
  confirmUpload(id: string, expect?: { readonly sha256?: string; readonly size?: number }): Promise<{ readonly id: string; readonly path: string; readonly size: number; readonly sha256: string }>;
  /** Remove expired, unconfirmed uploads (`storage.manage`). Same contract as `zelavis storage cleanup-uploads`. */
  cleanupUploads(): Promise<{ readonly removed: number }>;
}

/** What a workload definition may carry; the Project is the client's. */
export interface ZelavisWorkloadInput extends Pick<WorkloadDefinition, "description" | "inputSchema" | "outputSchema" | "interfaces" | "messages"> {
  readonly name?: string; readonly code?: string; readonly route?: string; readonly enabled?: boolean;
  /** Locally authored Effect metadata converted to a declarative export before upload. */
  readonly contract?: WorkloadMetadata | AnnotatedWorkloadHandler;
  /** A schedule's cron expression: five fields, or six with seconds first. */
  readonly schedule?: string;
  /** The Tenant a job, schedule or webhook works in. */
  readonly tenant?: string;
  /** A webhook's outbound destination: outbox messages with topic `webhook.<name>` are POSTed here with an `Idempotency-Key`. */
  readonly url?: string;
  /** A webhook's shared secret, write-only: verifies an inbound body's HMAC and signs an outbound one. An empty string clears it. */
  readonly secret?: string;
  readonly signatureHeader?: string;
  /** `hmac` (a `sha256=<hex>` HMAC of the body, the default) or `timestamped` (`t=<unix>,v1=<hex>` over `<t>.<body>`, within five minutes). */
  readonly signatureScheme?: "hmac" | "timestamped";
  /** The header an inbound webhook carries the provider's event id in; the body's `id` when absent. */
  readonly eventIdHeader?: string;
}
export type ZelavisWorkloadType = "function" | "job" | "schedule" | "webhook" | "entity";
/** What running a job answers: its run, kept until the job's code has handled it. */
export interface ZelavisJobRun { readonly message: EntityMessage; readonly duplicate: boolean }
export interface ZelavisJobRunOptions {
  /** The Tenant to run in; the job's own when omitted. */
  readonly tenantId?: string;
  /** The JSON object the job's code receives as the message payload. */
  readonly input?: Record<string, unknown>;
  /** Names the run, so a resend is recognised as the same one. */
  readonly primaryKey?: string;
  /** Not run before this time (ISO 8601). */
  readonly deliverAt?: string;
}

export interface ZelavisWorkloadsClient {
  health(): Promise<{ readonly status: "ready" }>;
  /** The workloads of one kind as dashboard menu items. */
  menu(section: "functions" | "jobs" | "schedules" | "webhooks"): Promise<{ readonly items: readonly { readonly title: string; readonly path: string; readonly pageLabel: string }[] }>;
  list(options?: { readonly type?: ZelavisWorkloadType }): Promise<{ readonly workloads: readonly WorkloadDefinition[] }>;
  /** Create one: `{ type, name, code?, route?, schedule?, enabled? }`. The Project is this client's. */
  create(input: ZelavisWorkloadInput & { readonly type: ZelavisWorkloadType; readonly name: string }): Promise<WorkloadDefinition>;
  get(id: string): Promise<WorkloadDefinition>;
  /** Replace a definition: `{ name?, code?, route?, schedule?, enabled? }`. */
  update(id: string, input: ZelavisWorkloadInput): Promise<WorkloadDefinition>;
  /** Run it now; the answer is the run's log entry. */
  /** Runs a function now and answers its log; a job is enqueued instead (see `ZelavisJobRunOptions`) and answers its kept run. */
  run(id: string, options?: ZelavisJobRunOptions): Promise<WorkloadRunLog & Partial<ZelavisJobRun>>;
  logs(options?: { readonly workloadId?: string }): Promise<{ readonly logs: readonly WorkloadRunLog[] }>;
}

/** What a database operation answers on success, taken from the server's own signature so the two cannot drift. */
export type ZelavisDataSuccess<Operation extends keyof DocumentsApi> =
  DocumentsApi[Operation] extends (...args: never[]) => Effect.Effect<infer Success, unknown> ? Success : never;
/** What the Project's database reports about itself. */
export interface ZelavisDataHealth {
  readonly status: "ok"; readonly nodeId: string; readonly shards: number; readonly virtualRanges: number; readonly partitionMapVersion: number;
  /** The engine and what a returned commit survives (`crash` or `power`). */
  readonly storage?: { readonly engine: string; readonly durability: "crash" | "power" };
}
/** What dropping an index, check or reference answers. */
export interface ZelavisDataDropped { readonly dropped: boolean }

export interface ZelavisDataQueryInput extends Omit<FindDocumentsInput, "collection"> {}

export interface ZelavisDataPageInput extends Omit<FindPageInput, "collection" | "after" | "cursors"> {
  /** The `next` cursor from the previous page. */
  readonly after?: string;
}

export interface ZelavisDataPage {
  readonly documents: readonly ZelavisDataDocument[];
  /** Present only when another matching document follows. */
  readonly next?: string;
}

export interface ZelavisDataUpdateInput extends ZelavisDataIdempotent {
  readonly data: Readonly<Record<string, unknown>>;
  /** `merge` unless given. */
  readonly mode?: "merge" | "replace";
  /** Compare-and-set against the version last read. */
  readonly expectedVersion?: number;
  readonly precondition?: readonly unknown[];
}

export interface ZelavisDataDeleteInput extends ZelavisDataIdempotent {
  readonly expectedVersion?: number;
  readonly precondition?: readonly unknown[];
}

export interface ZelavisDataWriteInput extends ZelavisDataIdempotent {
  readonly operations: readonly ZelavisDataWriteOperation[];
  /** Outbox messages committed in the same transaction as the operations, or not at all. */
  readonly emit?: readonly ZelavisDataOutboxEmit[];
}

/** A message for the Tenant's outbox. */
export interface ZelavisDataOutboxEmit {
  /** What the message is about, 1 to 256 characters. */
  readonly topic: string;
  readonly payload: Readonly<Record<string, unknown>>;
  /** Generated when absent; an id the outbox already holds is refused (409). */
  readonly id?: string;
}

export interface ZelavisDataOutboxMessage {
  readonly id: string;
  readonly topic: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly emittedAt: string;
}

/**
 * One read of the outbox: messages in the order they were committed. Continue
 * from `cursor`, which is past everything the read looked at; `more` says
 * there is more to read now. Delivery is at least once: deduplicate by `id`.
 */
export interface ZelavisDataOutboxPage {
  readonly messages: ReadonlyArray<ZelavisDataOutboxMessage & { readonly cursor: string }>;
  readonly cursor?: string;
  readonly more: boolean;
}

export type ZelavisDataWriteOperation =
  | { readonly _tag: "Insert"; readonly collection: string; readonly id?: string; readonly data: Readonly<Record<string, unknown>> }
  | { readonly _tag: "Update"; readonly collection: string; readonly id: string; readonly data: Readonly<Record<string, unknown>>; readonly mode?: "merge" | "replace"; readonly expectedVersion?: number }
  | { readonly _tag: "Delete"; readonly collection: string; readonly id: string; readonly expectedVersion?: number };

export type ZelavisDataWritten =
  | { readonly _tag: "Inserted"; readonly document: ZelavisDataDocument }
  | { readonly _tag: "Updated"; readonly document: ZelavisDataDocument }
  | { readonly _tag: "Deleted"; readonly collection: string; readonly id: string };

export type {
  ZelavisCloneMaskRule,
  ZelavisCloneMaskStrategy,
  ZelavisProjectCloneInput,
  ZelavisProjectCloneMetadata,
  ZelavisProjectCloneSummary,
  ZelavisPrunePreviewsInput,
  ZelavisPrunePreviewsResult,
} from "../platform/project-cloning.js";

export type ZelavisProjectCreateInput = {
  readonly name: string;
  readonly id?: string;
  /** Defaults to true. */
  readonly start?: boolean;
} & (
  | {
      readonly engineVersion?: string;
      readonly recipeName?: never;
      readonly method?: never;
      readonly softwareVersion?: never;
      readonly installHostPackages?: never;
    }
  | {
      readonly recipeName: string;
      readonly engineVersion?: never;
      /** Install method id, from the recipe's `install.methods`; refused when this host cannot run it. */
      readonly method?: string;
      /** Software version, from the recipe's `install.software`; defaults to the newest. */
      readonly softwareVersion?: string;
      /** Explicitly approve the recipe's fixed host package sets; requires server.packages.install. */
      readonly installHostPackages?: boolean;
    }
);

export interface ZelavisProjectUpdateInput {
  readonly name: string;
}

export interface ZelavisProjectRecipeSummary {
  readonly hostPackages?: readonly string[];
  readonly name: string;
  readonly title: string;
  readonly summary?: string;
  readonly runtimeKinds: readonly string[];
  readonly isolation?: ZelavisProjectIsolationIntent;
  /** What can be chosen at creation, when the recipe offers a choice. */
  readonly install?: {
    readonly methods: readonly { readonly id: string; readonly driver: "js" | "oci"; readonly requires: readonly string[] }[];
    readonly software: readonly { readonly version: string }[];
  };
  readonly [key: string]: unknown;
}

export interface ZelavisProjectListResponse {
  readonly runtime: Readonly<Record<string, unknown>>;
  readonly projects: readonly ZelavisProjectRecord[];
}

/**
 * Project lifecycle operations.
 *
 * Every method is one HTTP route; refusals arrive as `ZelavisClientHttpError`
 * with the route's status and body, including `code` and `isolation` when a
 * recipe's required isolation is not met (409).
 */
export interface ZelavisMarketplaceAllowlistStatus {
  /** Whether installs are limited to what the allow-list vouches for. */
  readonly gated: boolean;
  /** How many sources the list is fetched from. */
  readonly sources: number;
  readonly list?: {
    readonly sequence: number;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly origin: "remote" | "cache" | "bundled";
    readonly fetchedAt?: string;
    readonly status: "fresh" | "stale" | "expired";
    readonly services: number;
  };
}

export interface ZelavisMarketplaceRefreshResult
  extends Omit<ZelavisMarketplaceAllowlistStatus, "gated" | "sources"> {
  readonly updated: boolean;
  readonly attempts: readonly { readonly source: string; readonly outcome: string; readonly detail?: string }[];
}

export interface ZelavisMarketplaceClient {
  /** How current the list is; needs `marketplace.view`. */
  allowlist(): Promise<ZelavisMarketplaceAllowlistStatus>;
  /** Fetches the list again from its sources; needs `system.services.manage`. */
  refresh(): Promise<ZelavisMarketplaceRefreshResult>;
  /** The registered services; an installed one the list offers at a newer version carries `update`. */
  services(): Promise<readonly PublicServiceRegistryIdentity[]>;
  /**
   * Installs the newer version the list offers for an installed service; needs `system.services.manage`.
   * The Platform chooses the version from the list; a recipe's Projects then offer its upgrade.
   */
  update(name: string, options?: { readonly approvePermissions?: readonly string[] }): Promise<ServiceUpdateResult>;
}

/** Whether a terminal can be opened on this server, and the caller's own open sessions. */
export interface ZelavisTerminalOverview extends ZelavisTerminalStatus {
  readonly sessions: readonly ZelavisTerminalSession[];
}

export interface ZelavisTerminalClient {
  /** Availability and the caller's sessions; every terminal call needs `server.terminal.use`. */
  status(): Promise<ZelavisTerminalOverview>;
  /** Installs tmux, which the terminal runs inside, through the audited host package operation; needs `server.packages.install` too. */
  install(): Promise<void>;
  open(size: ZelavisTerminalSize): Promise<ZelavisTerminalSession>;
  /** Types text, control characters included, into the session. */
  write(sessionId: string, data: string): Promise<void>;
  /** Reads what the session printed after `after` (omit it to start from the current screen). */
  read(sessionId: string, after?: string): Promise<ZelavisTerminalOutput>;
  resize(sessionId: string, size: ZelavisTerminalSize): Promise<void>;
  close(sessionId: string): Promise<void>;
}

/** One line of the Platform's recent log. */
export interface ZelavisLogEntry {
  readonly sequence: number;
  readonly at: string;
  readonly level: "debug" | "info" | "warn" | "error";
  readonly source: string;
  readonly message: string;
  /** The reference a client received with a generic error. */
  readonly correlationId?: string;
  readonly detail?: string;
}

export interface ZelavisLogQuery {
  /** Only entries newer than this sequence; pass a page's `latest` to follow. */
  readonly after?: number;
  readonly limit?: number;
  /** This level or more severe. */
  readonly level?: ZelavisLogEntry["level"];
  /** The reference from an "Action failed" message, to read the cause behind it. */
  readonly correlationId?: string;
  readonly source?: string;
}

export interface ZelavisLogPage {
  readonly entries: readonly ZelavisLogEntry[];
  readonly latest: number;
  /** Entries between `after` and the oldest one kept were dropped. */
  readonly truncated: boolean;
}

export interface ZelavisLogsClient {
  /** The Platform's recent log, newest last; memory only, emptied by a restart. Needs `server.logs.read`. */
  read(query?: ZelavisLogQuery): Promise<ZelavisLogPage>;
}

export type { ZelavisProcessReport, ZelavisProcessEntry, ZelavisDuplicateProcesses, ZelavisProjectDiagnostics } from "../diagnostics.js";
export type {
  MetricValue,
  ZelavisAlertMetricKey,
  ZelavisAlertStatus,
  ZelavisHostMetricsSample,
  ZelavisHostTelemetrySnapshot,
  ZelavisMetricAlertEvaluation,
  ZelavisMetricAlertRule,
  ZelavisProjectMetricsSample,
  ZelavisProjectTelemetrySnapshot,
  ZelavisRequestWindowMetrics,
  ZelavisTelemetryQuery,
} from "../platform/telemetry.js";

export interface ZelavisMetricsClient {
  /** Host and per-Project operational metrics, bounded history, and evaluated alerts (`server.resources.view`). */
  host(query?: ZelavisTelemetryQuery): Promise<ZelavisHostTelemetrySnapshot>;
  /** Prometheus text exposition of host and per-Project metrics (`server.resources.view`). */
  hostPrometheus(): Promise<string>;
  /** OTLP/JSON export of host metrics (`server.resources.view`). */
  hostOtlp(): Promise<Record<string, unknown>>;
  /** Scoped operational metrics, bounded history, and alerts for one Project (`project.view`). */
  project(projectId: string, query?: ZelavisTelemetryQuery): Promise<ZelavisProjectTelemetrySnapshot>;
  /** Prometheus text exposition of one Project's metrics (`project.view`). */
  projectPrometheus(projectId: string): Promise<string>;
  /** OTLP/JSON export of one Project's metrics (`project.view`). */
  projectOtlp(projectId: string): Promise<Record<string, unknown>>;
}

export interface ZelavisDebugClient {
  /**
   * The Platform account's Zelavis processes with secrets removed from their command lines, and the commands that
   * run more than once side by side. Read-only; needs `server.debug.read` in system scope.
   */
  processes(): Promise<ZelavisProcessReport>;
  /**
   * One Project in a single answer: its record (runtime state, placement, locked recipe, unfinished update or
   * deletion), recent runtime log lines, the Platform log entries that name it, and its processes. Read-only;
   * needs `server.debug.read` in system scope.
   */
  project(projectId: string): Promise<ZelavisProjectDiagnostics>;
  /** Bounded, deeply-redacted support diagnostics bundle; needs `server.debug.read` in system scope. */
  bundle(): Promise<Record<string, unknown>>;
  /**
   * The current update status and the last finished updates, each with the installer's output tail, so a failed
   * or rolled-back update can be read after the next attempt. Needs `server.debug.read` in system scope.
   */
  updates(): Promise<{ readonly status: ZelavisUpdateStatus; readonly history: readonly ZelavisUpdateRun[] }>;
}

export interface ZelavisUsageClient {
  record(input: ZelavisUsageRecordInput): Promise<ZelavisUsageRecordResult>;
  projectSummary(projectId: string, periodMonth?: string): Promise<ZelavisProjectUsageSummary>;
  setQuota(projectId: string, input: ZelavisUsageQuotaInput): Promise<{ readonly quota: ZelavisUsageQuotaPolicy }>;
  drDrills(): Promise<{ readonly drills: readonly ZelavisDrDrillRecord[] }>;
  recordDrDrill(input: {
    readonly id?: string;
    readonly scenario: string;
    readonly measuredRpoSeconds: number;
    readonly measuredRtoSeconds: number;
    readonly targetRpoSeconds: number;
    readonly targetRtoSeconds: number;
    readonly notes?: string;
  }): Promise<{ readonly drill: ZelavisDrDrillRecord }>;
}

export interface ZelavisPlanningClient {
  listIssues(filter?: ZelavisPlanningIssueFilter): Promise<{ readonly issues: readonly ZelavisPlanningIssue[] }>;
  createIssue(input: ZelavisPlanningIssueInput): Promise<{ readonly issue: ZelavisPlanningIssue }>;
  updateIssue(issueId: string, patch: ZelavisPlanningIssuePatch): Promise<{ readonly issue: ZelavisPlanningIssue }>;
  deleteIssue(issueId: string): Promise<{ readonly deleted: boolean }>;
  listCycles(): Promise<{ readonly cycles: readonly ZelavisPlanningCycleWithProgress[] }>;
  createCycle(input: ZelavisPlanningCycleInput): Promise<{ readonly cycle: ZelavisPlanningCycle }>;
  roadmap(): Promise<{ readonly milestones: readonly ZelavisPlanningMilestoneWithProgress[] }>;
  createMilestone(input: ZelavisPlanningMilestoneInput): Promise<{ readonly milestone: ZelavisPlanningMilestone }>;
}

export interface ZelavisCollaborationClient {
  heartbeat(input: { readonly surfaceId: string; readonly status?: "active" | "idle"; readonly cursor?: ZelavisPresenceCursor; readonly displayName?: string }): Promise<{ readonly entry: ZelavisPresenceEntry; readonly peers: readonly ZelavisPresenceEntry[] }>;
  presence(surfaceId?: string): Promise<{ readonly peers: readonly ZelavisPresenceEntry[] }>;
  getDocument(surfaceId: string): Promise<{ readonly document: ZelavisSharedDocumentState }>;
  updateDocument(input: { readonly surfaceId: string; readonly expectedRevision: number; readonly content: string }): Promise<{ readonly document: ZelavisSharedDocumentState }>;
  listComments(surfaceId?: string): Promise<{ readonly comments: readonly ZelavisCollaborationComment[] }>;
  addComment(input: { readonly surfaceId: string; readonly body: string; readonly parentId?: string }): Promise<{ readonly comment: ZelavisCollaborationComment }>;
  updateComment(commentId: string, patch: { readonly body?: string; readonly resolved?: boolean }): Promise<{ readonly comment: ZelavisCollaborationComment }>;
  deleteComment(commentId: string): Promise<{ readonly deleted: boolean }>;
  /** Opens the SSE collaboration stream and reads the initial ready event frame. */
  streamSnapshot(): Promise<{ readonly contentType: string; readonly initialEvent: string }>;
}

export interface ZelavisUpdatesClient {
  /** Which version runs and whether a newer one is available; needs `system.updates.view`. */
  status(): Promise<ZelavisUpdateStatus>;
  /** Looks up the newest version on this installation's channel; needs `system.updates.manage`. */
  check(): Promise<ZelavisUpdateStatus>;
  /**
   * Asks for the update to the newest version and returns at once (HTTP 202);
   * the update runs as root and survives a restart, so poll `status`. Refused
   * with 409 when it cannot run; needs `system.updates.manage`.
   */
  apply(): Promise<ZelavisUpdateStatus>;
}

/** An enrolled node, without its certificate. */
export interface ZelavisNode {
  readonly nodeId: string;
  readonly agentId: string;
  readonly url: string;
  /** SHA-256 of the Agent's certificate, which the Platform pins. */
  readonly certSha256: string;
  readonly enrolledAt: number;
  readonly state: "active" | "revoked";
  readonly revokedAt?: number;
  /** The Zelavis version the machine reported when it joined. */
  readonly version?: string;
  /** `behind` when older than this Platform, `unknown` when it reported no version. Newer machines are refused at enrollment. */
  readonly compatibility: "current" | "behind" | "unknown";
}

/** An enrollment as an operator sees it: never its token. */
export interface ZelavisNodeEnrollment {
  readonly nodeId: string;
  readonly origin: "cloud" | "operator";
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly state: "unused" | "consumed";
}

export interface ZelavisNodeList {
  readonly nodes: readonly ZelavisNode[];
  readonly enrollments: readonly ZelavisNodeEnrollment[];
}

export interface ZelavisNodeEnrollmentToken {
  readonly nodeId: string;
  /** Shown once. Only its hash is kept. */
  readonly token: string;
  readonly expiresAt: number;
}

export interface ZelavisNodeEnrollInput {
  readonly nodeId: string;
  readonly token: string;
  /** The Agent's own certificate (PEM), generated on the machine; the Platform pins it. */
  readonly certPem: string;
  /** The Agent's HTTPS origin. */
  readonly url: string;
  /** The Zelavis version the machine runs. A machine newer than the Platform is refused with 409 `worker-newer`. */
  readonly version: string;
}

export interface ZelavisNodeEnrollResult {
  readonly nodeId: string;
  readonly agentId: string;
  /** The Platform's public keys, which the Agent trusts to verify what the Platform signs. */
  readonly trust: { readonly keys: readonly { readonly keyId: string; readonly publicKey: string; readonly notBefore: string; readonly notAfter: string }[] };
}

/** One answered enrollment attempt. Never carries a token, certificate or address. */
export interface ZelavisNodeEnrollmentAuditEntry {
  readonly at: number;
  readonly outcome: "enrolled" | "refused" | "worker-newer" | "node-exists" | "invalid";
  /** Present only when what the caller sent had the shape of a node id. */
  readonly nodeId?: string;
  /** Why a refused attempt was refused: the caller is never told. */
  readonly reason?: "unknown-node" | "bad-token" | "expired" | "already-consumed" | "source-mismatch" | "node-registered" | "node-revoked";
  readonly version?: string;
}

export interface ZelavisShardPlacementResources {
  readonly cpuCores: number;
  readonly memoryBytes: number;
  readonly diskBytes: number;
}

/** One shard's record in a Project's shard ledger. */
export interface ZelavisShardPlacement {
  readonly protocolVersion: 1;
  readonly state: "reserved" | "preparing" | "committed" | "releasing" | "released";
  readonly operationId: string;
  readonly projectId: string;
  readonly incarnation: string;
  readonly shardId: string;
  readonly nodeId: string;
  readonly allocationGeneration: number;
  readonly mapVersion: number;
  readonly virtualRanges: readonly number[];
  readonly resources: ZelavisShardPlacementResources;
  readonly durability: "crash" | "power";
  readonly engine?: import("../db/storage-engine.js").EngineName;
  readonly revision: number;
  readonly requestFingerprint: string;
  readonly epoch: number;
  readonly projectEpoch: number;
}

/** The Nodes a Project's remote shards may use and the budget they share. */
export interface ZelavisShardAllocation extends ZelavisShardPlacementResources {
  readonly schemaVersion: 1;
  readonly projectId: string;
  readonly generation: number;
  readonly allowedNodeIds: readonly string[];
}

export interface ZelavisShardAllocationInput extends ZelavisShardPlacementResources {
  readonly allowedNodeIds: readonly string[];
  /** Zero when no allocation has been observed. */
  readonly expectedGeneration: number;
}

export interface ZelavisShardPlacementView {
  readonly projectId: string;
  readonly allocation: ZelavisShardAllocation | null;
  readonly incarnation: string | null;
  readonly revision: number;
  readonly placements: readonly ZelavisShardPlacement[];
}

export interface ZelavisShardPlacementClient {
  /** The Project's shard allocation and placements; needs `fabric.view`. Same contract as `zelavis shard-placement get`. */
  get(projectId: string): Promise<ZelavisShardPlacementView>;
  /** Set the Project's allocation; needs `fabric.manage`. Same contract as `zelavis shard-placement set-allocation`. */
  setAllocation(projectId: string, input: ZelavisShardAllocationInput): Promise<ZelavisShardAllocation>;
}

export interface ZelavisNodesClient {
  /**
   * The Platform's current public keys, for a joined machine to refresh its trust; no session
   * is needed. 409 when this installation does not accept nodes.
   */
  trust(): Promise<{ readonly keys: readonly { readonly keyId: string; readonly publicKey: string; readonly notBefore: string; readonly notAfter: string }[]; readonly revokedKeyIds?: readonly string[] }>;
  /** Recent enrollment attempts, newest first, with the reason a refusal had; needs `server.nodes.manage`. */
  audit(): Promise<readonly ZelavisNodeEnrollmentAuditEntry[]>;
  /** Current fleet worker update policy; needs `server.nodes.manage`. */
  updatePolicy(): Promise<ZelavisWorkerUpdatePolicy>;
  /** Updates the fleet worker update policy; needs `server.nodes.manage`. */
  setUpdatePolicy(input: ZelavisWorkerUpdatePolicyInput): Promise<ZelavisWorkerUpdatePolicy>;
  /** Enrolled nodes and pending enrollments; needs `server.nodes.view`. */
  list(): Promise<ZelavisNodeList>;
  /**
   * Issues a single-use credential for a machine to join; needs `server.nodes.enroll`.
   * `ttlMinutes` defaults to 60. The token is returned once.
   */
  createEnrollment(input: { readonly nodeId: string; readonly ttlMinutes?: number; readonly replace?: boolean }): Promise<ZelavisNodeEnrollmentToken>;
  /**
   * What a joining machine calls. The token is the credential, so no session is
   * needed. Refused with 403 and no reason; 409 when this installation does not accept nodes.
   */
  enroll(input: ZelavisNodeEnrollInput): Promise<ZelavisNodeEnrollResult>;
  /** Where machines enroll and the certificate fingerprint to pin, or null; needs `server.nodes.view`. */
  platform(): Promise<{ readonly url: string; readonly fingerprint: string } | null>;
  /** Revokes a node; refused with 409 while Projects are placed on it; needs `server.nodes.manage`. */
  remove(nodeId: string): Promise<{ readonly removed: boolean }>;
}

export interface ZelavisCloudPolicy {
  readonly policy: CloudCapacityPolicy | null;
  readonly updatedAt?: number;
}

export interface ZelavisCloudConnection {
  readonly endpoint?: string;
  readonly provider: string;
  readonly label: string;
  readonly connectedAt: number;
  readonly connectedBy: string;
  /** Last four characters of the token; the token itself is never returned. */
  readonly tokenHint: string;
}

export interface ZelavisCloudNode {
  readonly id: string;
  readonly provider: string;
  readonly state: "provisioning" | "ready" | "releasing" | "failed";
  readonly region?: string;
  readonly labels?: Readonly<Record<string, string>>;
}

export interface ZelavisCloudScalingSettings {
  /** Whether Zelavis may request machines by itself. Off until a person turns it on. */
  readonly consent: boolean;
  readonly maxMachines: number;
  readonly cooldownMinutes: number;
  readonly updatedAt: number;
  readonly updatedBy: string;
}

export interface ZelavisCloudScaling {
  readonly settings: ZelavisCloudScalingSettings;
  /** What the last look at unmet demand did: `waiting`, `booting`, `at-limit`, `cooling-down`, `requested`, `no-consent`, `no-provider` or `failed`. */
  readonly last?: { readonly outcome: string; readonly at: number };
}

/** One runtime's email delivery: SMTP settings, a test send and the deliveries listing. */
export interface ZelavisEmailClient {
  /** The settings; the SMTP password only as `smtp.hasPassword`. */
  settings(): Promise<EmailSettings>;
  /** Replaces the settings; pass `expectedRevision` from the last read (409 when it changed). */
  setSettings(input: EmailSettingsInput): Promise<EmailSettings>;
  /** Queues a test message to one address (202); follow it in `deliveries`. */
  sendTest(to: string): Promise<{ readonly id: string }>;
  /** Deliveries oldest first, a page at a time; content is never returned. */
  deliveries(options?: { readonly limit?: number; readonly after?: string }): Promise<EmailDeliveryPage>;
}

export interface ZelavisCloudClient {
  /** Machine policy; needs server.cloud.view. */
  policy(): Promise<ZelavisCloudPolicy>;
  /** Save a machine policy, refusing a stale revision; needs server.cloud.connect. */
  setPolicy(policy: CloudCapacityPolicy, options?: { readonly expectedUpdatedAt?: number }): Promise<ZelavisCloudPolicy>;
  /** Whether automatic machine requests are allowed, and the last decision; needs `server.cloud.view`. */
  scaling(): Promise<ZelavisCloudScaling>;
  /** Allows or forbids automatic machine requests, with limits; 409 when not connected; needs `server.cloud.connect`. */
  setScaling(input: { readonly consent: boolean; readonly maxMachines: number; readonly cooldownMinutes: number }): Promise<ZelavisCloudScalingSettings>;
  /** The provider connection, or null; needs `server.cloud.view`. */
  connection(): Promise<ZelavisCloudConnection | null>;
  /** Connects a provider. The token is proved by use, sealed, and never returned; needs `server.cloud.connect`. */
  connect(input: { readonly provider: string; readonly token: string; readonly label?: string; readonly endpoint?: string }): Promise<ZelavisCloudConnection>;
  /** Forgets the token; 409 while machines this Platform created still exist; needs `server.cloud.connect`. */
  disconnect(): Promise<{ readonly disconnected: boolean }>;
  /** Machines this Platform created in its cloud; needs `server.cloud.view`. */
  nodes(): Promise<readonly ZelavisCloudNode[]>;
  /** Creates a machine that enrolls itself as a worker; idempotent per `requestId`; needs `server.cloud.manage`. */
  requestNode(input: { readonly requestId: string; readonly region?: string; readonly resources?: { readonly cpuCores?: number; readonly memoryBytes?: number; readonly diskBytes?: number } }): Promise<ZelavisCloudNode>;
  /** Deletes a machine this Platform created; needs `server.cloud.manage`. */
  releaseNode(nodeId: string): Promise<{ readonly released: boolean }>;
}

/** One reveal of a Project's secret setup values; the values themselves are never kept. */
export interface ZelavisProjectSetupReveal {
  readonly at: number;
  readonly projectId: string;
  readonly principalId: string;
  readonly principalType: string;
  readonly revealed: readonly string[];
}

export interface ZelavisProjectsClient {
  domains(projectId: string): Promise<ProjectDomainList>;
  addDomain(projectId: string, input: AddProjectDomainInput): Promise<ProjectDomain>;
  /** The operator zones this Project may take a hosted subdomain under (`project.domains.manage`). */
  hostedZones(projectId: string): Promise<ProjectHostedZones>;
  verifyDomain(projectId: string, hostname: string, input: VerifyProjectDomainInput): Promise<ProjectDomain>;
  removeDomain(projectId: string, hostname: string, expectedRevision: number): Promise<RemoveProjectDomainResult>;
  /** Assign an automatic Vercel-style default subdomain from the Platform's default hosted zone (`project.domains.manage`). */
  assignDefaultDomain(projectId: string): Promise<{ readonly domain: ProjectDomain | null }>;
  /** Publish the pending DNS TXT challenge automatically using a Project-linked DNS zone (`project.domains.manage`). */
  autoPublishDomainChallenge(projectId: string, hostname: string): Promise<{ readonly published: boolean; readonly apex?: string; readonly provider?: string; readonly recordId?: string }>;
  dnsProviders(projectId: string): Promise<{ readonly enabled: boolean; readonly providers: readonly EdgeDnsProviderSummary[] }>;
  connectDnsProvider(projectId: string, provider: string, input: ConnectDnsProviderInput): Promise<{ readonly provider: string; readonly revision: number; readonly connected: true }>;
  disconnectDnsProvider(projectId: string, provider: string): Promise<void>;
  dnsProviderZones(projectId: string, provider: string, cursor?: string): Promise<{ readonly zones: readonly DnsProviderZone[]; readonly next?: string }>;
  dnsZones(projectId: string): Promise<{ readonly zones: readonly ProjectDnsZoneSummary[] }>;
  adoptDnsZone(projectId: string, apex: string, input: AdoptProjectDnsZoneInput): Promise<ProjectDnsZoneSummary>;
  releaseDnsZone(projectId: string, apex: string): Promise<void>;
  dnsRecords(projectId: string, apex: string, query?: DnsProviderRecordQuery): Promise<DnsProviderRecordPage>;
  createDnsRecord(projectId: string, apex: string, input: ZoneRecordInput): Promise<{ readonly record: DnsProviderRecord }>;
  updateDnsRecord(projectId: string, apex: string, recordId: string, input: ZoneRecordInput): Promise<{ readonly record: DnsProviderRecord }>;
  deleteDnsRecord(projectId: string, apex: string, recordId: string): Promise<void>;
  registrationSettings(projectId: string): Promise<RegistrationSettings>;
  setRegistrationSettings(projectId: string, input: SetRegistrationSettingsInput): Promise<RegistrationSettings>;
  /** An App's own Auth settings, through the Gateway (`project.settings.manage` on that Project). */
  authMethodSettings(projectId: string): Promise<{ readonly enabled: readonly string[]; readonly revision: number }>;
  setAuthMethodSettings(projectId: string, input: { readonly enabled: readonly string[]; readonly expectedRevision: number }): Promise<unknown>;
  passkeySettings(projectId: string): Promise<unknown>;
  setPasskeySettings(projectId: string, input: Readonly<Record<string, unknown>>): Promise<unknown>;
  oauthConnections(projectId: string): Promise<unknown>;
  configureOAuthConnection(projectId: string, provider: string, input: Readonly<Record<string, unknown>>): Promise<unknown>;
  removeOAuthConnection(projectId: string, provider: string): Promise<void>;
  mfaPolicy(projectId: string): Promise<unknown>;
  setMfaPolicy(projectId: string, input: Readonly<Record<string, unknown>>): Promise<unknown>;
  rotateAuthKeys(projectId: string): Promise<unknown>;
  /** An App's own email settings, through the Gateway (`project.settings.manage` on that Project). */
  emailSettings(projectId: string): Promise<EmailSettings>;
  setEmailSettings(projectId: string, input: EmailSettingsInput): Promise<EmailSettings>;
  sendTestEmail(projectId: string, to: string): Promise<{ readonly id: string }>;
  emailDeliveries(projectId: string, options?: { readonly limit?: number; readonly after?: string }): Promise<EmailDeliveryPage>;
  invitations(projectId: string, options?: InvitationListOptions): Promise<InvitationPage>;
  invite(projectId: string, input: CreateInvitationInput): Promise<PublicInvitation>;
  resendInvitation(projectId: string, id: string): Promise<PublicInvitation>;
  revokeInvitation(projectId: string, id: string): Promise<PublicInvitation>;
  setAccountAccess(projectId: string, accountId: string, input: SetAccountAccessInput): Promise<AccountAccessResult>;
  /** An App's own custom roles, through the Gateway (`project.users.manage` on that Project). */
  roles(projectId: string): Promise<RoleCatalogueView>;
  createRole(projectId: string, input: RoleDefinitionInput): Promise<RoleCatalogueView>;
  updateRole(projectId: string, roleId: string, input: RoleDefinitionInput): Promise<RoleCatalogueView>;
  deleteRole(projectId: string, roleId: string, expectedRevision: number): Promise<RoleCatalogueView>;
  versions(projectId?: string): Promise<ZelavisProjectVersions>;
  /** What a person needs to finish the application's own setup; a secret carries no value. Needs `project.view`. */
  setup(projectId: string): Promise<readonly ZelavisProjectSetupValue[]>;
  /** The same with secret values, audited. Needs `project.setup.reveal`. */
  revealSetup(projectId: string): Promise<readonly ZelavisProjectSetupValue[]>;
  /** Who revealed the secrets, newest first. Needs `project.setup.reveal`. */
  setupReveals(projectId: string): Promise<readonly ZelavisProjectSetupReveal[]>;
  switchVersion(projectId: string, version: string): Promise<ZelavisProjectRecord>;
  /** Data an upgrade's migration kept beside the Project's live data. Needs `project.view`. */
  retainedData(projectId: string): Promise<readonly ZelavisProjectRetainedData[]>;
  /** Removes one retained directory by the exact `name` `retainedData` gave. Irreversible. Needs `project.runtime.manage`. */
  removeRetainedData(projectId: string, name: string): Promise<void>;
  list(): Promise<ZelavisProjectListResponse>;
  get(projectId: string): Promise<ZelavisProjectRecord>;
  create(input: ZelavisProjectCreateInput): Promise<ZelavisProjectRecord>;
  /** Clone a Project over verified backup/restore with masking, secret/session exclusion, paused workloads, and optional preview expiry. */
  clone(sourceProjectId: string, input?: ZelavisProjectCloneInput): Promise<ZelavisProjectRecord>;
  /** Delete expired preview branch Projects through the complete deletion pipeline (or list them with `dryRun: true`). */
  pruneExpiredPreviews(input?: ZelavisPrunePreviewsInput): Promise<ZelavisPrunePreviewsResult>;
  update(projectId: string, input: ZelavisProjectUpdateInput): Promise<ZelavisProjectRecord>;
  start(projectId: string): Promise<ZelavisProjectRecord>;
  stop(projectId: string): Promise<ZelavisProjectRecord>;
  restart(projectId: string): Promise<ZelavisProjectRecord>;
  /** Updates managed SDK integrations without restarting the app, or hands a supported native App to its selected engine; data is kept. */
  /**
   * `restart: true` takes a running Project down for an upgrade that cannot be done live, and starts
   * it again afterwards (also when the upgrade fails). Without it that upgrade is refused (409)
   * until the Project is stopped.
   * `async: true` starts the upgrade in the background (HTTP 202) and returns immediately with
   * `project.upgrade.state === "running"` so callers can poll `list()` or `get(projectId)`.
   */
  upgrade(projectId: string, input?: { readonly recipeName?: string; readonly engineVersion?: string; readonly restart?: boolean; readonly async?: boolean; readonly dataLayoutOnly?: boolean }): Promise<ZelavisProjectRecord>;
  /** Reads the Project's automatic recipe update policy (`manual` by default). Needs `project.view`. */
  updatePolicy(projectId: string): Promise<ZelavisProjectUpdatePolicy>;
  /** Configures the Project's automatic recipe update policy (`manual` or `auto` with `channel` and optional UTC `window`). Needs `project.runtime.manage`. */
  setUpdatePolicy(projectId: string, policy: ZelavisProjectUpdatePolicy): Promise<ZelavisProjectUpdatePolicy>;
  firecrackerMigration(projectId: string): Promise<{ available: boolean; migration?: FirecrackerMigrationState }>;
  setFirecrackerMigration(projectId: string, policy: FirecrackerMigrationPolicy): Promise<FirecrackerMigrationState>;
  logs(projectId: string): Promise<readonly ZelavisProjectLogEntry[]>;
  remove(projectId: string): Promise<{ readonly deleted: boolean }>;
  recipes(): Promise<readonly ZelavisProjectRecipeSummary[]>;
  /**
   * One Tenant of an App Project's database as a backup: the caller's own
   * Tenant unless `tenantId` names another, which needs `database.inspect`
   * (carried by `project.view`). Needs `project.runtime.manage`, which carries
   * `database.backup`. Same contract as `zelavis projects export-tenant`.
   */
  exportTenant(projectId: string, options?: { readonly tenantId?: string }): Promise<ZelavisTenantBackup>;
  /**
   * One page of a Tenant as a stream: its records, then every change since, from the `cursor` the last page gave
   * (none starts an export). Apply the entries by version; once a page says `consistent` they are the Tenant as of
   * one log position, and it stays true while you keep following. A divided Tenant is one export whose entries name
   * their `part`, consistent once every part is, each as of its own position. Nothing is held open between pages but
   * the Tenant's log, until the export is consistent. Needs `database.backup`. Same contract as
   * `zelavis projects export-stream`.
   */
  /**
   * A physical backup of the whole database: every shard copied byte for byte through the ordered key-value
   * interface into an image `name` on the host, an ordinary shard directory of a local engine (`engine`, the
   * database's own when omitted). Quick, and holds a read snapshot only for the copy. Restoring replaces the live
   * database, which the operator does with the Project stopped, so there is no SDK operation for it. Needs
   * `database.backup`. Same contract as `zelavis projects create-image`.
   */
  createDatabaseImage(projectId: string, input: { readonly name: string; readonly engine?: EngineName }): Promise<ZelavisDatabaseImage>;
  /** The images the host holds. Needs `database.backup`. Same contract as `zelavis projects images`. */
  databaseImages(projectId: string): Promise<readonly ZelavisDatabaseImage[]>;
  /** Remove an image for good; `confirm` repeats its name. Needs `database.backup`. Same contract as `zelavis projects delete-image`. */
  deleteDatabaseImage(projectId: string, input: { readonly name: string; readonly confirm: string }): Promise<{ readonly name: string; readonly bytes: number }>;
  /** Read every shard of an image back and compare it with what was written. Same contract as `zelavis projects verify-image`. */
  verifyDatabaseImage(projectId: string, name: string): Promise<ZelavisDatabaseImageVerification>;
  /** Keep the newest `keep` images and remove the rest. Same contract as `zelavis projects prune-images`. */
  pruneDatabaseImages(projectId: string, input: { readonly keep: number }): Promise<{ readonly removed: readonly string[]; readonly kept: readonly string[] }>;
  exportTenantPage(projectId: string, input: { readonly tenantId: string; readonly cursor?: string; readonly limit?: number }): Promise<ZelavisTenantExportPage>;
  /**
   * Every Tenant of an App Project's database with what it holds. Needs `database.inspect`
   * (carried by `project.view`). Same contract as `zelavis projects tenants`.
   */
  tenants(projectId: string): Promise<readonly ZelavisTenantSummary[]>;
  /**
   * The read-only maintenance views the database offers for one Tenant (collections, events, schemas, projections,
   * time series): their names, or with `view`, its rows, a page at a time (`after` continues one). The caller's
   * own Tenant unless `tenantId` names another. Needs `database.inspect`, carried by `project.view`. Same
   * contract as `zelavis projects system-views`.
   */
  systemViews(projectId: string, options?: { readonly tenantId?: string }): Promise<{ readonly views: readonly SystemView[] }>;
  systemView(projectId: string, view: string, options?: { readonly tenantId?: string; readonly limit?: number; readonly after?: string }): Promise<SystemViewResult>;
  /**
   * A Tenant exists once it holds something, so creating one writes its first table. Refused when the
   * Tenant already has that table. Needs `database.write`. Same contract as `zelavis projects create-tenant`.
   */
  createTenant(projectId: string, input: { readonly tenantId: string; readonly table: string }): Promise<ZelavisDataCollection>;
  /**
   * Remove a Tenant and everything it holds, its history included. There is no undo: back it up first
   * (`exportTenant`). `confirm` must repeat `tenantId`. Refused for a reserved or divided Tenant and while a
   * relocation is pending; a 409 means calls still use it and the same call can be repeated. Needs
   * `project.runtime.manage`, which carries `database.drop`. Same contract as `zelavis projects delete-tenant`.
   */
  deleteTenant(projectId: string, input: { readonly tenantId: string; readonly confirm: string }): Promise<ZelavisTenantRemoval>;
  /**
   * Make `into` a new Tenant holding a copy of `tenantId` as of one position of its log: records, history,
   * definitions and derived state. The source keeps taking writes; the branch is the source at the branch
   * point and goes its own way from there, with no merging back. The source's undelivered outbox messages
   * stay with it unless `outbox` is `"copy"`. A divided source makes `into` divided into the same parts,
   * each branched from its counterpart. Refused for a reserved, plugin or App Tenant on either side, an
   * empty source, an occupied target and while a relocation is pending; a 409 means a branch into `into`
   * was cut off, and repeating the call finishes it. Needs `project.runtime.manage`, which carries
   * `database.restore`. Same contract as `zelavis projects branch-tenant`.
   */
  branchTenant(
    projectId: string,
    input: {
      readonly tenantId: string; readonly into: string; readonly outbox?: "leave" | "copy";
      /** As of this cursor of the source's change feed (undivided Tenants), or as of this ISO 8601 time. */
      readonly asOf?: string; readonly asOfTime?: string;
    },
  ): Promise<ZelavisTenantBranch>;
  /**
   * Merge a branch back into the Tenant it was branched from. Only what the branch alone changed is applied;
   * documents both sides changed differently are conflicts settled by `resolve`, and with any left nothing is
   * written. `dryRun` returns the plan. Needs `database.restore`. Same contract as `zelavis projects merge-branch`.
   */
  mergeTenantBranch(projectId: string, input: {
    readonly tenantId: string; readonly into?: string; readonly dryRun?: boolean;
    readonly resolve?: ReadonlyArray<{ readonly collection: string; readonly id?: string; readonly keep: "source" | "branch" }>;
  }): Promise<BranchMerge>;
  /**
   * Scheduled, encrypted, off-site backups of the Project's whole database. Creating a schedule probes its target
   * and answers its `recoveryKey` once: keep it off the host. Same contracts as `zelavis projects backup-schedules`,
   * `create-backup-schedule`, `delete-backup-schedule`, `run-backup`, `backup-runs`, `verify-backup` and `restore-backup`.
   */
  backupSchedules(projectId: string): Promise<ReadonlyArray<BackupSchedule>>;
  createBackupSchedule(projectId: string, input: BackupScheduleInput): Promise<BackupSchedule & { readonly recoveryKey: string }>;
  deleteBackupSchedule(projectId: string, input: { readonly name: string; readonly confirm: string }): Promise<{ readonly name: string }>;
  runBackup(projectId: string, name: string): Promise<BackupRun>;
  backupRuns(projectId: string, options?: { readonly schedule?: string }): Promise<ReadonlyArray<BackupRun>>;
  verifyBackup(projectId: string, input: { readonly schedule: string; readonly runId: string }): Promise<BackupRun>;
  restoreBackup(projectId: string, input: { readonly schedule: string; readonly runId: string; readonly recoveryKey?: string }): Promise<BackupRun>;
  /** The Project database's storage durability, and the one recorded for its next start. Same contract as `zelavis projects storage`. */
  databaseStorage(projectId: string): Promise<{ readonly engine: string; readonly durability: "crash" | "power"; readonly pending?: "crash" | "power" }>;
  /** Record `crash` or `power` for the Project database's next start. Same contract as `zelavis projects storage --durability`. */
  setDatabaseStorage(projectId: string, input: { readonly durability: "crash" | "power" }): Promise<{ readonly engine: string; readonly durability: "crash" | "power"; readonly pending?: "crash" | "power" }>;
  /** Restore drill: newest finished run (or `runId`) restored into a fresh directory, opened, measured. Same contract as `zelavis projects drill-backup`. */
  drillBackup(projectId: string, input: { readonly schedule: string; readonly runId?: string }): Promise<BackupRun>;
  /** Workflow executions the Project's database has recorded. Same contract as `zelavis projects workflows`. */
  workflowExecutions(projectId: string, options?: { readonly limit?: number }): Promise<ReadonlyArray<WorkflowExecutionSummary>>;
  /** How far back a Tenant can be branched, per part. Same contract as `zelavis projects recovery-window`. */
  tenantRecoveryWindow(projectId: string, tenantId: string): Promise<ZelavisTenantRecoveryWindow>;
  /**
   * Restore a backup into the Tenant it was taken from. `into` says what to do
   * about data already there: `empty` (the default) refuses unless there is
   * none, `purge` discards it first, and `merge` restores over it record by
   * record. Needs `project.runtime.manage`, which carries `database.restore`.
   * Same contract as `zelavis projects restore-tenant`.
   */
  restoreTenant(
    projectId: string,
    backup: ZelavisTenantBackup,
    options?: { readonly into?: ZelavisTenantRestoreMode; readonly tenantId?: string },
  ): Promise<ZelavisTenantRestoreResult>;
}

/** How far back a Tenant can be branched (`asOf`, `asOfTime`), per partition. */
export interface ZelavisTenantRecoveryWindow {
  readonly tenant: string;
  readonly partitions: ReadonlyArray<{
    readonly part?: string; readonly earliest: number; readonly latest: number; readonly compactedTo: number;
    readonly earliestAt?: number; readonly latestAt?: number;
  }>;
}

/** One partition a branch copied: the whole Tenant, or one part of a divided one. */
export interface ZelavisPartitionBranch {
  /** The shard the copy lives on. */
  readonly shard: string;
  /** Records copied, retired ones included. */
  readonly records: number;
  /** Events of the source's log copied after its records. */
  readonly events: number;
  /** Where the copy's log ends, as a cursor of the branch. */
  readonly cursor?: string;
}

/**
 * What branching a Tenant made: for an undivided Tenant its one copy's `shard` and `cursor`, for a divided
 * one the `parts` this call copied. `records` and `events` are the sums.
 */
export interface ZelavisTenantBranch {
  readonly tenant: string;
  readonly into: string;
  readonly records: number;
  readonly events: number;
  readonly shard?: string;
  readonly cursor?: string;
  readonly parts?: ReadonlyArray<ZelavisPartitionBranch & { readonly part: string }>;
}

/** What removing a Tenant did. */
export interface ZelavisTenantRemoval {
  readonly tenant: string;
  /** Records the Tenant held, every part included. */
  readonly records: number;
  /** An undivided Tenant's shard. */
  readonly shard?: string;
  /** A divided Tenant's parts, each with its shard and records. */
  readonly parts?: ReadonlyArray<{ readonly part: string; readonly shard: string; readonly records: number }>;
}

/** What one partition holds: an undivided Tenant, or one part of a divided one. */
export interface ZelavisTenantUsage {
  /** The shard that holds it. */
  readonly shard: string;
  readonly tables: number;
  /** Documents across its tables, counted from the index without reading them. */
  readonly documents: number;
  /** Records the partition stores: a table's own definition counts beside its documents. */
  readonly records: number;
  /** Bytes of the records' bodies. */
  readonly bytes: number;
}

/**
 * One Tenant as the database reports it. An undivided Tenant carries its shard; a divided one has no shard
 * of its own and lists its `parts` (those holding data), and its counts are their sums.
 */
export interface ZelavisTenantSummary extends Omit<ZelavisTenantUsage, "shard"> {
  readonly tenantId: string;
  /** The shard that holds it; absent for a divided Tenant, whose parts are placed separately. */
  readonly shard?: string;
  /** A divided Tenant's parts that hold data, each with its own shard and counts. */
  readonly parts?: readonly (ZelavisTenantUsage & { readonly part: string })[];
}

/**
 * A Tenant's backup as its database exports it.
 *
 * Carried whole rather than read: the events are the database's own records,
 * and a restore checks the format, the Tenant and every identifier itself.
 */
/** One Tenant, or one part of a divided Tenant, as a backup. */
export interface ZelavisPartitionBackup {
  readonly format: "zelavis.db-backup.v1";
  readonly exportedAt: string;
  readonly tenantId: string;
  readonly events: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

/** A divided Tenant's backup: one per part, each as of a position of its own. */
export interface ZelavisDividedTenantBackup {
  readonly format: "zelavis.db-backup.divided.v1";
  readonly exportedAt: string;
  readonly tenantId: string;
  readonly parts: ReadonlyArray<{ readonly part: string; readonly backup: ZelavisPartitionBackup }>;
}

/** A whole Tenant's backup file: an undivided Tenant's, or a divided one's with every part. */
export type ZelavisTenantBackup = ZelavisPartitionBackup | ZelavisDividedTenantBackup;

/** A physical backup of the whole database, as the host reports it. */
export interface ZelavisDatabaseImage {
  readonly name: string;
  readonly createdAt: string;
  /** The engine it is written in, which opens it. */
  readonly engine: string;
  readonly keys: number;
  readonly bytes: number;
  /** Each shard's share and the SHA-256 of what was written to it. */
  readonly shards: readonly { readonly shard: string; readonly keys: number; readonly bytes: number; readonly digest?: string }[];
}

export interface ZelavisDatabaseImageVerification {
  readonly name: string;
  /** Every shard holds exactly what was written. */
  readonly ok: boolean;
  readonly verifiedAt: string;
  readonly shards: readonly { readonly shard: string; readonly keys: number; readonly ok: boolean; readonly problem?: string }[];
}

/** One page of a Tenant's export stream. */
export interface ZelavisTenantExportPage {
  readonly tenantId: string;
  /** Records first, then log events; a divided Tenant's entries each carry their `part`. */
  readonly entries: ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** Opaque: pass it back to read what follows. */
  readonly cursor: string;
  /** True once the entries received so far, applied by version, are one position's state; it stays true. */
  readonly consistent: boolean;
  /** A divided Tenant's parts; absent for an undivided Tenant. */
  readonly parts?: readonly string[];
}

/** What a restore does about data the Tenant already holds. */
export type ZelavisTenantRestoreMode = "empty" | "purge" | "merge";

export interface ZelavisTenantRestoreResult {
  readonly tenantId: string;
  readonly events: number;
  /** Records discarded before restoring; only `purge` removes anything. */
  readonly removed: number;
  /** Records the backup wrote over rather than created; only `merge` does. */
  readonly superseded: number;
  /** A divided Tenant's parts, each with what its restore did; the counts above are their sums. */
  readonly parts?: ReadonlyArray<{ readonly part: string; readonly tenantId: string; readonly events: number; readonly removed: number; readonly superseded: number }>;
}

export interface ZelavisHostOperationsClient {
  /** Operations the caller may request somewhere. */
  catalog(): Promise<readonly ZelavisHostOperationCatalogEntry[]>;
  /** Issues authority and hands the request to the Agent; resolves once accepted. */
  submit(input: ZelavisHostOperationSubmitInput): Promise<ZelavisHostOperationRecord>;
  get(operationId: string): Promise<ZelavisHostOperationRecord>;
  /** Issuance records, newest first; needs the audit permission for the scope. */
  audit(query?: { readonly projectId?: string; readonly limit?: number }): Promise<readonly ZelavisHostOperationRecord[]>;
}

export interface ZelavisEnvironmentClient {
  identity(): Promise<ZelavisEnvironmentIdentity>;
  health(): Promise<ZelavisEnvironmentHealth>;
  createSession(input?: ZelavisEnvironmentSessionInput): Promise<ZelavisEnvironmentSession>;
  updateSession(sessionId: string, update: ZelavisEnvironmentSessionUpdate): Promise<ZelavisEnvironmentSession>;
  getSession(sessionId: string): Promise<ZelavisEnvironmentSession>;
  closeSession(sessionId: string): Promise<{ readonly closed: boolean }>;
  recordUsage(sessionId: string, input: ZelavisEnvironmentUsageInput): Promise<ZelavisEnvironmentUsageRecord>;
  startProcess(sessionId: string, input: ZelavisEnvironmentProcessInput): Promise<ZelavisEnvironmentProcess>;
  getProcess(processId: string): Promise<ZelavisEnvironmentProcess>;
  operateProcess(processId: string, input: ZelavisEnvironmentOperationInput): Promise<ZelavisEnvironmentOperationResult>;
  readEvents(sessionId: string, options?: ZelavisEnvironmentEventReadOptions): Promise<ZelavisEnvironmentEventPage>;
}

export interface ZelavisEdgeStatusResponse {
  readonly policy: ZelavisEdgePolicy;
  readonly adapters: readonly ZelavisEdgeAdapterStatus[];
  readonly activeSwitch?: ZelavisEdgeSwitchRecord;
}

export interface ZelavisEdgeSwitchInput {
  readonly adapterId: string;
  readonly publication: ZelavisEdgePublication;
}

export interface ZelavisEdgeRoutesResponse {
  readonly routes: readonly ZelavisEdgeRoute[];
  readonly hostnames: readonly ZelavisEdgeHostname[];
  readonly publication?: ZelavisEdgeCompiledPublication;
}

export interface ZelavisEdgePutRouteInput {
  readonly route: ZelavisEdgeRoute;
  readonly hostname?: ZelavisEdgeHostname;
}

export interface ZelavisEdgePutRouteResponse {
  readonly route: ZelavisEdgeRoute;
  readonly hostname?: ZelavisEdgeHostname;
}

export interface ZelavisEdgeRoutesFilter {
  readonly scope?: "platform" | "project";
  readonly projectId?: string;
  readonly hostname?: string;
}

export type ZelavisEdgeOnboardingMode = "managed" | "external" | "later";

export interface ZelavisEdgeOnboardingRequest {
  readonly mode: ZelavisEdgeOnboardingMode;
  readonly hostname?: string;
  readonly localTargetUrl?: string;
}

export interface ZelavisEdgeOnboardingPreflightResult {
  readonly hostname: string;
  readonly valid: boolean;
  readonly dnsResolved: boolean;
  readonly addresses?: readonly string[];
  readonly error?: string;
}

export interface ZelavisEdgeOnboardingResult {
  readonly mode: ZelavisEdgeOnboardingMode;
  readonly status: "configured" | "deferred" | "failed";
  readonly hostname?: string;
  readonly canonicalUrl?: string;
  readonly publication?: ZelavisEdgePublication;
  readonly error?: string;
}

export interface ZelavisEdgeCertificatesResponse {
  readonly certificates: readonly ZelavisEdgeCertificateSummary[];
}

export interface ZelavisEdgeRenewCertificatesInput {
  readonly hostname?: string;
  readonly renewIfWithinDays?: number;
}

export interface ZelavisEdgeRenewCertificatesResponse {
  readonly checked?: number;
  readonly renewed: readonly string[];
  readonly failed?: readonly { readonly ref: string; readonly error: string }[];
  readonly certificate?: ZelavisEdgeCertificateSummary;
}

export interface ZelavisEdgeClient {
  status(): Promise<ZelavisEdgeStatusResponse>;
  plan(input: ZelavisEdgeSwitchInput): Promise<ZelavisEdgeSwitchPlan>;
  switch(input: ZelavisEdgeSwitchInput): Promise<ZelavisEdgeSwitchRecord>;
  routes(filter?: ZelavisEdgeRoutesFilter): Promise<ZelavisEdgeRoutesResponse>;
  putRoute(
    input: ZelavisEdgePutRouteInput | ZelavisEdgeRoute,
  ): Promise<ZelavisEdgePutRouteResponse>;
  deleteRoute(routeId: string): Promise<boolean>;
  publish(): Promise<ZelavisEdgeCompiledPublication>;
  preflightHostname(
    hostname: string,
  ): Promise<ZelavisEdgeOnboardingPreflightResult>;
  onboardHostname(
    input: ZelavisEdgeOnboardingRequest,
  ): Promise<ZelavisEdgeOnboardingResult>;
  certificates(): Promise<ZelavisEdgeCertificatesResponse>;
  renewCertificates(
    input?: ZelavisEdgeRenewCertificatesInput,
  ): Promise<ZelavisEdgeRenewCertificatesResponse>;
  /** Operator DNS automation: provider connections, adopted zones, wildcard certificates. */
  dns: ZelavisEdgeDnsClient;
}

export interface ZelavisEdgeDnsClient {
  providers(): Promise<{ readonly providers: readonly EdgeDnsProviderSummary[] }>;
  connect(provider: string, input: ConnectDnsProviderInput): Promise<{ readonly provider: string; readonly revision: number; readonly connected: true }>;
  disconnect(provider: string): Promise<void>;
  providerZones(provider: string, cursor?: string): Promise<{ readonly zones: readonly DnsProviderZone[]; readonly next?: string }>;
  zones(): Promise<{ readonly zones: readonly EdgeDnsZoneSummary[] }>;
  adoptZone(apex: string, input: AdoptDnsZoneInput): Promise<EdgeDnsZoneSummary>;
  releaseZone(apex: string): Promise<void>;
  orderWildcard(apex: string): Promise<{ readonly certificate: ZelavisEdgeCertificateSummary }>;
  zoneRecords(apex: string, query?: DnsProviderRecordQuery): Promise<DnsProviderRecordPage>;
  createZoneRecord(apex: string, input: ZoneRecordInput): Promise<{ readonly record: DnsProviderRecord }>;
  updateZoneRecord(apex: string, recordId: string, input: ZoneRecordInput): Promise<{ readonly record: DnsProviderRecord }>;
  deleteZoneRecord(apex: string, recordId: string): Promise<void>;
  policy(): Promise<EdgeDomainPolicy>;
  setPolicy(input: SetDomainPolicyInput): Promise<EdgeDomainPolicy>;
}

export const fetchSdkSurface: ZelavisSdkSurfaceManifest = {
  target: "fetch",
  includes: {
    contracts: true,
    fetchClient: true,
    localDatabaseCore: true,
    services: ["zelavis/auth", "zelavis/db"],
  },
  excludes: {
    ui: true,
    runtimes: ["node", "bun", "deno"],
    services: ["zelavis/app/workloads", "zelavis/runtime", "@zelavis/ui"],
  },
};

export function createZelavisClient(
  options: ZelavisClientOptions = {},
): ZelavisClient {
  const sandboxed = isSandboxedServicePage();
  const resolvedFetch: typeof fetch =
    options.fetch ??
    (sandboxed
      ? createServicePageFetch()
      : typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis)
        : (undefined as unknown as typeof fetch));

  if (typeof resolvedFetch !== "function") {
    throw new TypeError(
      "createZelavisClient requires a fetch implementation for this environment.",
    );
  }

  const defaultBaseUrl =
    typeof location !== "undefined" && location.origin && location.origin !== "null"
      ? location.origin
      : "http://localhost";
  const baseUrl = new URL(options.baseUrl ?? defaultBaseUrl);
  const rootPath = normalizeRootPath(
    options.rootPath ?? (sandboxed ? "" : "/zelavis"),
  );
  const apiPrefix = normalizeRootPath(
    options.apiPrefix ?? (sandboxed ? "" : "/api"),
  );
  const apiVersion = options.apiVersion ?? (sandboxed ? "" : "v1");
  if (apiVersion && !/^[a-zA-Z0-9_-]+$/.test(apiVersion)) throw new TypeError("Invalid API version.");

  function resolveHeaders(headers?: HeadersInit): Promise<Headers> {
    return present(Effect.gen(function* (): Effect.fn.Return<Headers, IntegrationFailure> {
    const resolved = new Headers(
      typeof options.headers === "function"
        ? (yield* integrationValue(options.headers()))
        : options.headers,
    );
    const next = new Headers(headers);
    next.forEach((value, key) => {
      resolved.set(key, value);
    });
    return resolved;
  }));
  }

  function requestTransport(
    path: string,
    requestOptions: ZelavisClientRequestOptions = {},
  ): Promise<Response> {
    return present(Effect.gen(function* (): Effect.fn.Return<Response, IntegrationFailure> {
    const { body, headers: requestHeaders, ...fetchOptions } = requestOptions;
    const headers = (yield* integrationValue(resolveHeaders(requestHeaders)));
    const init: RequestInit = {
      ...fetchOptions,
      headers,
    };

    if (body !== undefined && body !== null) {
      if (isBodyInit(body)) {
        init.body = body;
      } else {
        headers.set("content-type", "application/json");
        init.body = stringifyJsonRequest(body);
      }
    }

    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const prefix = [rootPath, apiPrefix, apiVersion ? `/${apiVersion}` : ""]
      .join("")
      .replace(/\/+/g, "/");
    const fullPath = `${prefix}${normalizedPath}`.replace(/\/+/g, "/");
    const method = (init.method ?? "GET").toUpperCase();
    const operation = `${method} ${normalizedPath}`;
    const timeoutMs = requestOptions.timeoutMs ?? options.timeoutMs;
    const idempotent = ["GET", "HEAD", "PUT", "DELETE"].includes(method) || headers.has("idempotency-key")
      || (typeof init.body === "string" && /"idempotencyKey"\s*:/.test(init.body));
    // One attempt: the caller's and the client's signals, and the deadline, abort it; an abort says why.
    const attempt = Effect.suspend(() => {
      const signals = [options.signal, fetchOptions.signal ?? undefined, timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)]
        .filter((signal): signal is AbortSignal => signal !== undefined);
      const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
      // Cancelled before it was sent: never sent.
      if (signal?.aborted) {
        return Effect.fail(new ZelavisClientAbortError({ reason: (signal.reason as { name?: string } | undefined)?.name === "TimeoutError" ? "timeout" : "cancelled", operation }));
      }
      return Effect.tryPromise({
        // A fetch that answers synchronously (a test double, an in-process handler) is accepted as before.
        try: () => Promise.resolve(resolvedFetch(new URL(fullPath, baseUrl), { ...init, ...(signal === undefined ? {} : { signal }) })),
        catch: (cause): ZelavisClientAbortError | ZelavisClientTransportError => signal?.aborted
          ? new ZelavisClientAbortError({ reason: (signal.reason as { name?: string } | undefined)?.name === "TimeoutError" ? "timeout" : "cancelled", operation })
          : new ZelavisClientTransportError({ operation, cause }),
      });
    });
    const retry = options.retry;
    if (retry === undefined || retry.attempts <= 1 || !idempotent) return yield* integration(() => Effect.runPromise(attempt));
    // Retried only while the failure is the kind a repeat can fix, and never past a cancellation or deadline.
    const transient = attempt.pipe(Effect.flatMap((response) => [429, 502, 503, 504].includes(response.status)
      ? Effect.fail(new RetryableResponse({ response }))
      : Effect.succeed(response)));
    const delay = Math.max(1, retry.baseDelayMs ?? 200);
    const outcome = yield* integration(() => Effect.runPromise(transient.pipe(
      Effect.retry({
        schedule: Schedule.exponential(Duration.millis(delay)).pipe(Schedule.jittered),
        times: retry.attempts - 1,
        while: (error) => !(error instanceof ZelavisClientAbortError),
      }),
      // Out of attempts on an answer: the caller sees that answer, as for any other status.
      Effect.catchTag("RetryableResponse", (error) => Effect.succeed(error.response)),
    )));
    return outcome;
  }));
  }

  /** The absolute URL of an API path: what a browser outside this client (an upload link) is handed. */
  function absoluteUrl(path: string): string {
    const prefix = [rootPath, apiPrefix, apiVersion ? `/${apiVersion}` : ""].join("").replace(/\/+/g, "/");
    return new URL(`${prefix}${path.startsWith("/") ? path : `/${path}`}`.replace(/\/+/g, "/"), baseUrl).toString();
  }

  function rawJson<T = unknown>(
    path: string,
    requestOptions?: ZelavisClientRequestOptions,
    send = requestTransport,
  ): Promise<T> {
    return present(Effect.gen(function* (): Effect.fn.Return<T, IntegrationFailure> {
    const response = (yield* integrationValue(send(path, requestOptions)));
    if (!response.ok) {
      const body = (yield* integrationValue(response.clone().json().catch(() => undefined)));
      throw new ZelavisClientHttpError(response, body, `${(requestOptions?.method ?? "GET").toUpperCase()} ${path.startsWith("/") ? path : `/${path}`}`);
    }
    if (response.status === 204) return undefined as T;
    return (yield* integrationValue(response.json() as Promise<T>));
  }));
  }

  const bearerHeaders = { "x-zelavis-auth-mode": "bearer" };
  const bearerApi = createAuthClient(<T>(path: string, requestOptions?: ZelavisClientRequestOptions) =>
    rawJson<T>(path, { ...requestOptions, credentials: "omit", headers: bearerHeaders }));
  const session = options.authSession === undefined ? undefined
    : createBrowserAuthSession(absoluteUrl("/auth"), bearerApi.session, options.authSession);

  function request(path: string, requestOptions?: ZelavisClientRequestOptions): Promise<Response> {
    if (session === undefined) return requestTransport(path, requestOptions);
    return present(Effect.gen(function* () {
      const headers = yield* integration(() => resolveHeaders(requestOptions?.headers));
      if (headers.has("authorization")) return yield* integration(() => requestTransport(path, { ...requestOptions, headers }));
      const tokens = yield* integration(() => Effect.runPromise(session.load()));
      const attempt = (accessToken?: string) => integration(() => {
        if (accessToken === undefined) headers.delete("authorization");
        else headers.set("authorization", `Bearer ${accessToken}`);
        headers.set("x-zelavis-auth-mode", "bearer");
        return requestTransport(path, { ...requestOptions, headers, credentials: "omit" });
      });
      let response = yield* attempt(tokens?.accessToken);
      const replayable = typeof ReadableStream === "undefined" || !(requestOptions?.body instanceof ReadableStream);
      if (tokens !== undefined && replayable && response.status === 401) {
        const error: unknown = yield* integration(() => response.clone().json().catch(() => undefined));
        if (typeof error === "object" && error !== null && "code" in error && error.code === "access_token_expired" &&
            (yield* integration(() => Effect.runPromise(session.refresh(tokens.accessToken))))) {
          const current = yield* integration(() => Effect.runPromise(session.load()));
          if (current !== undefined) response = yield* attempt(current.accessToken);
        }
      }
      // Auth methods that establish a bearer session return its tokens in the same envelope.
      if (response.ok && /^\/?auth\//u.test(path) && requestOptions?.method?.toUpperCase() === "POST" &&
          response.headers.get("content-type")?.includes("application/json")) {
        const result: unknown = yield* integration(() => response.clone().json());
        if (typeof result === "object" && result !== null && "status" in result && result.status === "complete" &&
            "tokens" in result && isAuthTokenBundle(result.tokens)) {
          const fresh = result.tokens;
          yield* integration(() => Effect.runPromise(session.accept(fresh)));
        }
      }
      return response;
    }));
  }

  const json = <T = unknown>(path: string, requestOptions?: ZelavisClientRequestOptions): Promise<T> => rawJson<T>(path, requestOptions, request);
  const authClient = createAuthClient(json);
  const auth = session === undefined ? authClient : {
    ...authClient,
    session: {
      ...authClient.session,
      refresh: (input?: { readonly refreshToken?: string }) =>
        input?.refreshToken === undefined ? Effect.runPromise(session.refreshCurrent()) : bearerApi.session.refresh(input),
      signOut: (input?: { readonly refreshToken?: string }) =>
        input?.refreshToken === undefined ? Effect.runPromise(session.signOut()) : bearerApi.session.signOut(input),
    },
  };

  // The last catalogue and its ETag. Every discovery still asks the server,
  // so revocation is immediate; an unchanged catalogue answers 304 and is not
  // transferred again.
  let catalogue: { etag: string; operations: readonly PluginOperation[] } | undefined;
  function discoverPluginOperations(): Promise<readonly PluginOperation[]> {
    return present(Effect.gen(function* (): Effect.fn.Return<readonly PluginOperation[], IntegrationFailure> {
    const response = (yield* integrationValue(request("/runtime/plugin-operations", {
      headers: catalogue ? { "if-none-match": catalogue.etag } : {},
    })));
    if (response.status === 304 && catalogue) return catalogue.operations;
    if (!response.ok) {
      const body = (yield* integrationValue(response.clone().json().catch(() => undefined)));
      throw new ZelavisClientHttpError(response, body);
    }
    const body = (yield* integrationValue(response.json())) as { operations?: readonly PluginOperation[] };
    const operations = body.operations ?? [];
    const etag = response.headers.get("etag");
    catalogue = etag ? { etag, operations } : undefined;
    return operations;
  }));
  }

  return {
    mcp: createMcpSubclient({ endpoint: absoluteUrl("/runtime/mcp"), mcpPath: "/runtime/mcp", request }),
    app: <Shape extends ZelavisAppClientShape = ZelavisAppClient>(projectId?: string, options?: ZelavisAppClientOptions) =>
      createAppClient({ projectId, options, absoluteUrl, request, json }) as ZelavisTypedAppConnection<Shape>,
    plugins: createPluginClients(
      discoverPluginOperations,
      (path, method, body) => present(integration(() => json(path, { method, body: body as object | undefined }))),
    ),
    pluginOperations: discoverPluginOperations,
    projects: createProjectsClient(json),
    marketplace: {
      allowlist: () => json<ZelavisMarketplaceAllowlistStatus>("/runtime/marketplace/allowlist"),
      refresh: () =>
        json<ZelavisMarketplaceRefreshResult>("/runtime/marketplace/allowlist/refresh", { method: "POST" }),
      services: () => json<{ services: readonly PublicServiceRegistryIdentity[] }>("/runtime/services").then((result) => result.services),
      update: (name, options = {}) => json<ServiceUpdateResult>(`/runtime/services/${encodeURIComponent(name)}/update`, { method: "POST", body: options }),
    },
    terminal: {
      status: () => json<ZelavisTerminalOverview>("/runtime/terminal"),
      install: () => json<unknown>("/runtime/terminal/install", { method: "POST", body: {} }).then(() => undefined),
      open: (size) => json<{ session: ZelavisTerminalSession }>("/runtime/terminal/sessions", { method: "POST", body: size }).then((r) => r.session),
      write: (id, data) => json<unknown>(`/runtime/terminal/sessions/${encodeURIComponent(id)}/input`, { method: "POST", body: { data } }).then(() => undefined),
      read: (id, after) => json<ZelavisTerminalOutput>(`/runtime/terminal/sessions/${encodeURIComponent(id)}/output${after === undefined ? "" : `?after=${encodeURIComponent(after)}`}`),
      resize: (id, size) => json<unknown>(`/runtime/terminal/sessions/${encodeURIComponent(id)}/resize`, { method: "POST", body: size }).then(() => undefined),
      close: (id) => json<unknown>(`/runtime/terminal/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }).then(() => undefined),
    },
    logs: {
      read: (query = {}) => {
        const params = new URLSearchParams();
        for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, String(value));
        const text = params.toString();
        return json<ZelavisLogPage>(`/runtime/logs${text ? `?${text}` : ""}`);
      },
    },
    debug: {
      processes: () => json<ZelavisProcessReport>("/runtime/debug/processes"),
      updates: () => json<{ status: ZelavisUpdateStatus; history: readonly ZelavisUpdateRun[] }>("/runtime/debug/updates"),
      project: (projectId) => json<ZelavisProjectDiagnostics>(`/runtime/debug/projects/${encodeURIComponent(projectId)}`),
      bundle: () => json<Record<string, unknown>>("/runtime/debug/bundle"),
    },
    usage: {
      record: (input) => json<ZelavisUsageRecordResult>("/runtime/usage/records", { method: "POST", body: input }),
      projectSummary: (projectId, periodMonth) =>
        json<ZelavisProjectUsageSummary>(
          `/runtime/usage/projects/${encodeURIComponent(projectId)}${periodMonth ? `?periodMonth=${encodeURIComponent(periodMonth)}` : ""}`,
        ),
      setQuota: (projectId, input) =>
        json<{ readonly quota: ZelavisUsageQuotaPolicy }>(
          `/runtime/usage/projects/${encodeURIComponent(projectId)}/quota`,
          { method: "PUT", body: input },
        ),
      drDrills: () => json<{ readonly drills: readonly ZelavisDrDrillRecord[] }>("/runtime/usage/dr-drills"),
      recordDrDrill: (input) =>
        json<{ readonly drill: ZelavisDrDrillRecord }>("/runtime/usage/dr-drills", { method: "POST", body: input }),
    },
    planning: (projectId) => {
      const base = `/runtime/projects/${encodeURIComponent(projectId)}/planning`;
      return {
        listIssues: (filter = {}) => {
          const params = new URLSearchParams();
          if (filter.status) params.set("status", filter.status);
          if (filter.priority) params.set("priority", filter.priority);
          if (filter.cycleId) params.set("cycleId", filter.cycleId);
          if (filter.milestoneId) params.set("milestoneId", filter.milestoneId);
          if (filter.assigneeId) params.set("assigneeId", filter.assigneeId);
          if (filter.label) params.set("label", filter.label);
          const q = params.toString();
          return json<{ readonly issues: readonly ZelavisPlanningIssue[] }>(`${base}/issues${q ? `?${q}` : ""}`);
        },
        createIssue: (input) => json<{ readonly issue: ZelavisPlanningIssue }>(`${base}/issues`, { method: "POST", body: input }),
        updateIssue: (issueId, patch) =>
          json<{ readonly issue: ZelavisPlanningIssue }>(`${base}/issues/${encodeURIComponent(issueId)}`, { method: "PATCH", body: patch }),
        deleteIssue: (issueId) =>
          json<{ readonly deleted: boolean }>(`${base}/issues/${encodeURIComponent(issueId)}`, { method: "DELETE" }),
        listCycles: () => json<{ readonly cycles: readonly ZelavisPlanningCycleWithProgress[] }>(`${base}/cycles`),
        createCycle: (input) => json<{ readonly cycle: ZelavisPlanningCycle }>(`${base}/cycles`, { method: "POST", body: input }),
        roadmap: () => json<{ readonly milestones: readonly ZelavisPlanningMilestoneWithProgress[] }>(`${base}/roadmap`),
        createMilestone: (input) => json<{ readonly milestone: ZelavisPlanningMilestone }>(`${base}/roadmap`, { method: "POST", body: input }),
      };
    },
    collaboration: (projectId) => {
      const base = `/runtime/projects/${encodeURIComponent(projectId)}/collaboration`;
      return {
        heartbeat: (input) =>
          json<{ readonly entry: ZelavisPresenceEntry; readonly peers: readonly ZelavisPresenceEntry[] }>(
            `${base}/presence`,
            { method: "POST", body: input },
          ),
        presence: (surfaceId) =>
          json<{ readonly peers: readonly ZelavisPresenceEntry[] }>(
            `${base}/presence${surfaceId ? `?surfaceId=${encodeURIComponent(surfaceId)}` : ""}`,
          ),
        getDocument: (surfaceId) =>
          json<{ readonly document: ZelavisSharedDocumentState }>(
            `${base}/document?surfaceId=${encodeURIComponent(surfaceId)}`,
          ),
        updateDocument: (input) =>
          json<{ readonly document: ZelavisSharedDocumentState }>(`${base}/document`, { method: "PUT", body: input }),
        listComments: (surfaceId) =>
          json<{ readonly comments: readonly ZelavisCollaborationComment[] }>(
            `${base}/comments${surfaceId ? `?surfaceId=${encodeURIComponent(surfaceId)}` : ""}`,
          ),
        addComment: (input) =>
          json<{ readonly comment: ZelavisCollaborationComment }>(`${base}/comments`, { method: "POST", body: input }),
        updateComment: (commentId, patch) =>
          json<{ readonly comment: ZelavisCollaborationComment }>(
            `${base}/comments/${encodeURIComponent(commentId)}`,
            { method: "PATCH", body: patch },
          ),
        deleteComment: (commentId) =>
          json<{ readonly deleted: boolean }>(`${base}/comments/${encodeURIComponent(commentId)}`, { method: "DELETE" }),
        streamSnapshot: () =>
          present(Effect.gen(function* () {
            const response = yield* integrationValue(request(`${base}/stream`));
            if (!response.ok || !response.body) {
              const body = yield* integrationValue(response.clone().json().catch(() => undefined));
              throw new ZelavisClientHttpError(response, body);
            }
            const reader = response.body.getReader();
            const first = yield* integrationValue(reader.read());
            yield* integrationValue(reader.cancel().catch(() => undefined));
            return {
              contentType: response.headers.get("content-type") ?? "",
              initialEvent: first.value ? new TextDecoder().decode(first.value) : "",
            };
          })),
      };
    },
    metrics: {
      host: (query = {}) => {
        const params = new URLSearchParams();
        if (query.limit !== undefined) params.set("limit", String(query.limit));
        if (query.since !== undefined) params.set("since", query.since);
        const text = params.toString();
        return json<ZelavisHostTelemetrySnapshot>(`/runtime/metrics${text ? `?${text}` : ""}`);
      },
      hostPrometheus: () => present(Effect.gen(function* () {
        const response = yield* integrationValue(request("/runtime/metrics?format=prometheus"));
        if (!response.ok) {
          const body = yield* integrationValue(response.clone().json().catch(() => undefined));
          throw new ZelavisClientHttpError(response, body);
        }
        return yield* integrationValue(response.text());
      })),
      hostOtlp: () => json<Record<string, unknown>>("/runtime/metrics?format=otlp"),
      project: (projectId, query = {}) => {
        const params = new URLSearchParams();
        if (query.limit !== undefined) params.set("limit", String(query.limit));
        if (query.since !== undefined) params.set("since", query.since);
        const text = params.toString();
        return json<ZelavisProjectTelemetrySnapshot>(`/runtime/projects/${encodeURIComponent(projectId)}/metrics${text ? `?${text}` : ""}`);
      },
      projectPrometheus: (projectId) => present(Effect.gen(function* () {
        const response = yield* integrationValue(request(`/runtime/projects/${encodeURIComponent(projectId)}/metrics?format=prometheus`));
        if (!response.ok) {
          const body = yield* integrationValue(response.clone().json().catch(() => undefined));
          throw new ZelavisClientHttpError(response, body);
        }
        return yield* integrationValue(response.text());
      })),
      projectOtlp: (projectId) => json<Record<string, unknown>>(`/runtime/projects/${encodeURIComponent(projectId)}/metrics?format=otlp`),
    },
    updates: {
      status: () => json<ZelavisUpdateStatus>("/runtime/updates"),
      check: () => json<ZelavisUpdateStatus>("/runtime/updates/check", { method: "POST" }),
      apply: () => json<ZelavisUpdateStatus>("/runtime/updates/apply", { method: "POST" }),
    },
    registrar: {
      providers: () => json("/runtime/registrar/providers"),
      connection: () => json("/runtime/registrar/connection"),
      connect: input => json("/runtime/registrar/connection", { method: "PUT", body: input }),
      disconnect: () => json("/runtime/registrar/connection", { method: "DELETE" }),
      contact: () => json("/runtime/registrar/contact"),
      setContact: input => json("/runtime/registrar/contact", { method: "PUT", body: input }),
      check: domains => json("/runtime/registrar/availability", { method: "POST", body: { domains } }),
      quote: input => json("/runtime/registrar/quote", { method: "POST", body: input }),
      order: input => json("/runtime/registrar/orders", { method: "POST", body: input }),
      orders: (page = {}) => {
        const query = new URLSearchParams();
        if (page.limit !== undefined) query.set("limit", String(page.limit));
        if (page.after !== undefined) query.set("after", page.after);
        return json(`/runtime/registrar/orders${query.size ? `?${query}` : ""}`);
      },
      getOrder: id => json(`/runtime/registrar/orders/${encodeURIComponent(id)}`),
      domains: cursor => json(`/runtime/registrar/domains${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`),
      setNameservers: (domain, nameservers) => json(`/runtime/registrar/domains/${encodeURIComponent(domain)}/nameservers`, { method: "PUT", body: { nameservers } }),
    },
    email: {
      settings: () => json<EmailSettings>("/email/settings"),
      setSettings: (input) => json<EmailSettings>("/email/settings", { method: "PUT", body: input }),
      sendTest: (to) => json<{ readonly id: string }>("/email/test", { method: "POST", body: { to } }),
      deliveries: (options) => json<EmailDeliveryPage>(`/email/deliveries${emailPageQuery(options)}`),
    },
    cloud: {
      policy: () => json<ZelavisCloudPolicy>("/runtime/cloud/policy"),
      setPolicy: (policy, options) => json<ZelavisCloudPolicy>("/runtime/cloud/policy", { method: "PUT", body: { policy, ...options } }),
      scaling: () => json<{ scaling: ZelavisCloudScaling }>("/runtime/cloud/scaling").then((r) => r.scaling),
      setScaling: (input) => json<{ settings: ZelavisCloudScalingSettings }>("/runtime/cloud/scaling", { method: "PUT", body: input }).then((r) => r.settings),
      connection: () => json<{ connection: ZelavisCloudConnection | null }>("/runtime/cloud").then((r) => r.connection),
      connect: (input) => json<{ connection: ZelavisCloudConnection }>("/runtime/cloud/connection", { method: "POST", body: input }).then((r) => r.connection),
      disconnect: () => json<{ disconnected: boolean }>("/runtime/cloud/connection", { method: "DELETE" }),
      nodes: () => json<{ nodes: readonly ZelavisCloudNode[] }>("/runtime/cloud/nodes").then((r) => r.nodes),
      requestNode: (input) => json<{ node: ZelavisCloudNode }>("/runtime/cloud/nodes", { method: "POST", body: input }).then((r) => r.node),
      releaseNode: (nodeId) => json<{ released: boolean }>(`/runtime/cloud/nodes/${encodeURIComponent(nodeId)}`, { method: "DELETE" }),
    },
    nodes: {
      trust: () => json<{ trust: Awaited<ReturnType<ZelavisNodesClient["trust"]>> }>("/runtime/nodes/trust", { method: "POST", body: {} }).then((r) => r.trust),
      audit: () => json<{ entries: readonly ZelavisNodeEnrollmentAuditEntry[] }>("/runtime/nodes/audit").then((r) => r.entries),
      updatePolicy: () => json<{ policy: ZelavisWorkerUpdatePolicy }>("/runtime/nodes/update-policy").then((r) => r.policy),
      setUpdatePolicy: (input) => json<{ policy: ZelavisWorkerUpdatePolicy }>("/runtime/nodes/update-policy", { method: "PUT", body: input }).then((r) => r.policy),
      list: () => json<ZelavisNodeList>("/runtime/nodes"),
      createEnrollment: (input) => json<ZelavisNodeEnrollmentToken>("/runtime/nodes/enrollments", { method: "POST", body: input }),
      enroll: (input) => json<ZelavisNodeEnrollResult>("/runtime/nodes/enroll", { method: "POST", body: input }),
      platform: () => json<{ endpoint: { url: string; fingerprint: string } | null }>("/runtime/nodes/platform").then((r) => r.endpoint),
      remove: (nodeId) => json<{ removed: boolean }>(`/runtime/nodes/${encodeURIComponent(nodeId)}`, { method: "DELETE" }),
    },
    shardPlacement: {
      get: (projectId) => json<ZelavisShardPlacementView>(`/runtime/shard-placement/${encodeURIComponent(projectId)}`),
      setAllocation: (projectId, input) => json<{ allocation: ZelavisShardAllocation }>(
        `/runtime/shard-placement/${encodeURIComponent(projectId)}/allocation`, { method: "PUT", body: input },
      ).then((r) => r.allocation),
    },
    data: (projectId) => createDataClient(json, projectId),
    storage: (projectId) => createStorageClient(request, json, projectId, absoluteUrl),
    crossTenantIndexes: (projectId) => createCrossTenantIndexesClient(json, projectId),
    followers: (projectId) => createFollowersClient(json, projectId),
    shards: (projectId) => createShardsClient(json, projectId),
    fabric: createFabricClient(json),
    writerLeases: createWriterLeasesClient(json),
    assistant: createAssistantClient(json, request),
    isolation: createIsolationClient(json),
    agent: createAgentClient(json),
    services: createServicesClient(json),
    workloads: (projectId) => createWorkloadsClient(json, projectId),
    auth,
    edge: {
      status: () => json<ZelavisEdgeStatusResponse>("/runtime/edge"),
      plan: (input) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ plan: ZelavisEdgeSwitchPlan }>("/runtime/edge/plan", {
          method: "POST",
          body: input,
        })))).plan;
  })),
      switch: (input) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ edgeSwitch: ZelavisEdgeSwitchRecord }>(
          "/runtime/edge/switch",
          { method: "POST", body: input },
        )))).edgeSwitch;
  })),
      routes: (filter = {}) => present(Effect.gen(function* () {
        const search = new URLSearchParams();
        if (filter.scope) search.set("scope", filter.scope);
        if (filter.projectId) search.set("projectId", filter.projectId);
        if (filter.hostname) search.set("hostname", filter.hostname);
        const suffix = search.size ? `?${search}` : "";
        return (yield* integrationValue(json<ZelavisEdgeRoutesResponse>(`/runtime/edge/routes${suffix}`)));
      })),
      putRoute: (input) => present(Effect.gen(function* () {
        const body = "id" in input ? { route: input } : input;
        return (yield* integrationValue(json<ZelavisEdgePutRouteResponse>("/runtime/edge/routes", {
          method: "POST",
          body,
        })));
      })),
      deleteRoute: (routeId) => present(integration(() => json<{ deleted?: boolean }>(
        `/runtime/edge/routes/${encodeURIComponent(routeId)}`,
        { method: "DELETE" },
      )).pipe(
        Effect.map((response) => Boolean(response.deleted)),
        Effect.catchIf(isNotFound, () => Effect.succeed(false)),
      )),
      publish: () =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ publication: ZelavisEdgeCompiledPublication }>(
          "/runtime/edge/publish",
          { method: "POST" },
        )))).publication;
  })),
      preflightHostname: (hostname) =>
        present(integration(() => json<ZelavisEdgeOnboardingPreflightResult>(
          `/runtime/edge/onboard/preflight?hostname=${encodeURIComponent(hostname)}`,
        ))),
      onboardHostname: (input) =>
        present(integration(() => json<ZelavisEdgeOnboardingResult>("/runtime/edge/onboard", {
          method: "POST",
          body: input,
        }))),
      certificates: () =>
        present(integration(() => json<ZelavisEdgeCertificatesResponse>("/runtime/edge/certificates"))),
      renewCertificates: (input = {}) =>
        present(integration(() => json<ZelavisEdgeRenewCertificatesResponse>(
          "/runtime/edge/certificates/renew",
          {
            method: "POST",
            body: input,
          },
        ))),
      dns: {
        providers: () => json("/runtime/edge/dns/providers"),
        connect: (provider, input) => json(`/runtime/edge/dns/connections/${encodeURIComponent(provider)}`, { method: "PUT", body: input }),
        disconnect: (provider) => present(integration(() => json(`/runtime/edge/dns/connections/${encodeURIComponent(provider)}`, { method: "DELETE" }))
          .pipe(Effect.asVoid)),
        providerZones: (provider, cursor) => json(`/runtime/edge/dns/connections/${encodeURIComponent(provider)}/zones${
          cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`),
        zones: () => json("/runtime/edge/dns/zones"),
        adoptZone: (apex, input) => json(`/runtime/edge/dns/zones/${encodeURIComponent(apex)}`, { method: "PUT", body: input }),
        releaseZone: (apex) => present(integration(() => json(`/runtime/edge/dns/zones/${encodeURIComponent(apex)}`, { method: "DELETE" }))
          .pipe(Effect.asVoid)),
        orderWildcard: (apex) => json(`/runtime/edge/dns/zones/${encodeURIComponent(apex)}/wildcard-certificate`, { method: "POST" }),
        zoneRecords: (apex, query = {}) => {
          const qs = new URLSearchParams();
          if (query.name) qs.set("name", query.name);
          if (query.type) qs.set("type", query.type);
          if (query.cursor) qs.set("cursor", query.cursor);
          const suffix = qs.toString() ? `?${qs}` : "";
          return json(`/runtime/edge/dns/zones/${encodeURIComponent(apex)}/records${suffix}`);
        },
        createZoneRecord: (apex, input) => json(`/runtime/edge/dns/zones/${encodeURIComponent(apex)}/records`, { method: "POST", body: input }),
        updateZoneRecord: (apex, recordId, input) => json(`/runtime/edge/dns/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(recordId)}`, { method: "PUT", body: input }),
        deleteZoneRecord: (apex, recordId) => present(integration(() => json(`/runtime/edge/dns/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(recordId)}`, { method: "DELETE" }))
          .pipe(Effect.asVoid)),
        policy: () => json("/runtime/edge/dns/policy"),
        setPolicy: (input) => json("/runtime/edge/dns/policy", { method: "PUT", body: input }),
      },
    },
    hostOperations: {
      catalog: () =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ operations: readonly ZelavisHostOperationCatalogEntry[] }>("/runtime/host-operations")))).operations;
  })),
      submit: (input) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ operation: ZelavisHostOperationRecord }>("/runtime/host-operations", {
          method: "POST",
          body: input,
        })))).operation;
  })),
      audit: (query = {}) => present(Effect.gen(function* () {
        const search = new URLSearchParams();
        if (query.projectId !== undefined) search.set("projectId", query.projectId);
        if (query.limit !== undefined) search.set("limit", String(query.limit));
        const suffix = search.size ? `?${search}` : "";
        return ((yield* integrationValue(json<{ records: readonly ZelavisHostOperationRecord[] }>(
          `/runtime/host-operations/audit${suffix}`,
        )))).records;
      })),
      get: (operationId) => present(Effect.gen(function* () {
        if (typeof operationId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(operationId)) {
          throw new TypeError("Invalid host operation id.");
        }
        return ((yield* integrationValue(json<{ operation: ZelavisHostOperationRecord }>(
          `/runtime/host-operations/${operationId}`,
        )))).operation;
      })),
    },
    environment: {
      identity: () =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ environment: ZelavisEnvironmentIdentity }>("/runtime/environment")))).environment;
  })),
      health: () => json<ZelavisEnvironmentHealth>("/runtime/environment/health"),
      createSession: (input = {}) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ session: ZelavisEnvironmentSession }>("/runtime/environment/sessions", {
          method: "POST",
          body: input,
        })))).session;
  })),
      updateSession: (sessionId, update) => present(Effect.gen(function* () {
        if (!sessionId || sessionId === "." || sessionId === "..") throw new TypeError("Invalid environment session id.");
        if (!Number.isSafeInteger(update.expectedVersion) || update.expectedVersion < 0) {
          throw new TypeError("Environment session expectedVersion must be a non-negative integer.");
        }
        return ((yield* integrationValue(json<{ session: ZelavisEnvironmentSession }>(
          `/runtime/environment/sessions/${encodeURIComponent(sessionId)}`,
          { method: "PATCH", body: update },
        )))).session;
      })),
      getSession: (sessionId) => present(Effect.gen(function* () {
        if (!sessionId || sessionId === "." || sessionId === "..") throw new TypeError("Invalid environment session id.");
        return ((yield* integrationValue(json<{ session: ZelavisEnvironmentSession }>(
          `/runtime/environment/sessions/${encodeURIComponent(sessionId)}`,
        )))).session;
      })),
      closeSession: (sessionId) => present(Effect.gen(function* () {
        if (!sessionId || sessionId === "." || sessionId === "..") throw new TypeError("Invalid environment session id.");
        return (yield* integrationValue(json<{ readonly closed: boolean }>(
          `/runtime/environment/sessions/${encodeURIComponent(sessionId)}`,
          { method: "DELETE" },
        )));
      })),
      recordUsage: (sessionId, input) => present(Effect.gen(function* () {
        if (!sessionId || sessionId === "." || sessionId === "..") throw new TypeError("Invalid environment session id.");
        return ((yield* integrationValue(json<{ usage: ZelavisEnvironmentUsageRecord }>(
          `/runtime/environment/sessions/${encodeURIComponent(sessionId)}/usage`,
          { method: "POST", body: input },
        )))).usage;
      })),
      startProcess: (sessionId, input) => present(Effect.gen(function* () {
        if (!sessionId || sessionId === "." || sessionId === "..") throw new TypeError("Invalid environment session id.");
        return ((yield* integrationValue(json<{ process: ZelavisEnvironmentProcess }>(
          `/runtime/environment/sessions/${encodeURIComponent(sessionId)}/processes`,
          { method: "POST", body: input },
        )))).process;
      })),
      getProcess: (processId) => present(Effect.gen(function* () {
        if (!processId || processId === "." || processId === "..") throw new TypeError("Invalid environment process id.");
        return ((yield* integrationValue(json<{ process: ZelavisEnvironmentProcess }>(
          `/runtime/environment/processes/${encodeURIComponent(processId)}`,
        )))).process;
      })),
      operateProcess: (processId, input) => present(Effect.gen(function* () {
        if (!processId || processId === "." || processId === "..") throw new TypeError("Invalid environment process id.");
        return ((yield* integrationValue(json<{ result: ZelavisEnvironmentOperationResult }>(
          `/runtime/environment/processes/${encodeURIComponent(processId)}/operations`,
          { method: "POST", body: input },
        )))).result;
      })),
      readEvents: (sessionId, options = {}) => present(Effect.gen(function* () {
        if (!sessionId || sessionId === "." || sessionId === "..") throw new TypeError("Invalid environment session id.");
        const search = new URLSearchParams();
        if (options.after !== undefined) search.set("after", options.after);
        if (options.limit !== undefined) search.set("limit", String(options.limit));
        const suffix = search.size ? `?${search}` : "";
        return (yield* integrationValue(json<ZelavisEnvironmentEventPage>(
          `/runtime/environment/sessions/${encodeURIComponent(sessionId)}/events${suffix}`,
        )));
      })),
    },
    baseUrl,
    rootPath,
    request,
    json,
    runtime: {
      systemStore: {
        namespaces: () => json<{ namespaces: readonly ZelavisSystemStoreNamespace[] }>("/runtime/system-store/namespaces").then(result => result.namespaces),
        records: (namespace, options = {}) => {
          const query = new URLSearchParams();
          if (options.limit !== undefined) query.set("limit", String(options.limit));
          if (options.after !== undefined) query.set("after", options.after);
          return json<ZelavisSystemStorePage>(`/runtime/system-store/namespaces/${encodeURIComponent(namespace)}/records?${query}`);
        },
      },
      backups: {
        schedules: () => json<{ schedules: ReadonlyArray<BackupSchedule> }>("/runtime/backups/schedules").then((result) => result.schedules),
        createSchedule: (input) => json("/runtime/backups/schedules", { method: "POST", body: input }),
        deleteSchedule: (input) => json(`/runtime/backups/schedules/${encodeURIComponent(input.name)}`, { method: "DELETE", body: { confirm: input.confirm } }),
        run: (name) => json(`/runtime/backups/schedules/${encodeURIComponent(name)}/run`, { method: "POST", body: {} }),
        runs: (options) => json<{ runs: ReadonlyArray<BackupRun> }>(`/runtime/backups/runs${options?.schedule === undefined ? "" : `?schedule=${encodeURIComponent(options.schedule)}`}`).then((result) => result.runs),
        verify: (input) => json(`/runtime/backups/schedules/${encodeURIComponent(input.schedule)}/runs/${encodeURIComponent(input.runId)}/verify`, { method: "POST", body: {} }),
        restore: (input) => json(`/runtime/backups/schedules/${encodeURIComponent(input.schedule)}/runs/${encodeURIComponent(input.runId)}/restore`, {
          method: "POST", body: input.recoveryKey === undefined ? {} : { recoveryKey: input.recoveryKey },
        }),
        drill: (input) => json(`/runtime/backups/schedules/${encodeURIComponent(input.schedule)}/drill${input.runId === undefined ? "" : `?runId=${encodeURIComponent(input.runId)}`}`, { method: "POST", body: {} }),
        drillFrom: (input) => json("/runtime/backups/drills", { method: "POST", body: input }),
      },
      access() {
        return json<ZelavisRuntimeAccessResponse>("/runtime/access");
      },
      serviceSources() {
        return json<{ sources: readonly ServiceSourceDiagnostic[] }>("/runtime/services/sources");
      },
      config() {
        return json<ZelavisRuntimeConfigResponse>("/runtime/config");
      },
      menu(options) {
        const qs = new URLSearchParams();
        if (options && typeof options === "object") {
          if (options.includeDynamic === false) qs.set("includeDynamic", "false");
          if (typeof options.projectId === "string" && options.projectId.trim()) {
            qs.set("projectId", options.projectId.trim());
          }
        }
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return json<ZelavisRuntimeMenuResponse>(`/runtime/menu${suffix}`);
      },
      settings() {
        return json<ZelavisDashboardSettingsResponse>("/runtime/settings");
      },
      updateSettings(update) {
        return json<ZelavisDashboardSettingsResponse>("/runtime/settings", {
          method: "PATCH",
          body: update,
        });
      },
    },
  };
}

function dataPath(projectId: string, path: string): string {
  if (typeof projectId !== "string" || !projectId.trim()) {
    throw new TypeError("A Project id is required.");
  }
  const encoded = encodeURIComponent(projectId);
  if (encoded === "." || encoded === "..") throw new TypeError("Invalid Project id.");
  return `/runtime/projects/${encoded}/data/${path}`;
}

function dataName(value: string, what: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`A ${what} is required.`);
  }
  const encoded = encodeURIComponent(value);
  if (encoded === "." || encoded === "..") throw new TypeError(`Invalid ${what}.`);
  return encoded;
}

/**
 * The App data client for one Project.
 *
 * Every call is a path under that Project's data route, so the Platform
 * resolves the Tenant and the caller never sends one. Bodies are passed
 * through rather than reshaped: the query and write vocabulary is the
 * database's own, and a translation layer here would be a second dialect to
 * keep in step with it.
 */
function createDataClient(
  json: <T>(path: string, options?: ZelavisClientRequestOptions) => Promise<T>,
  projectId: string,
): ZelavisDataClient {
  const post = <T>(path: string, body: object) =>
    json<T>(dataPath(projectId, path), { method: "POST", body });
  const read = <T>(path: string) => json<T>(dataPath(projectId, path));
  const remove = <T>(path: string) => json<T>(dataPath(projectId, path), { method: "DELETE" });
  return {
    events: { read: (input = {}) => post("events/read", input) },
    collections: {
      list: () =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ collections: readonly ZelavisDataCollection[] }>(
          dataPath(projectId, "documents/collections"),
        )))).collections;
  })),
      count: (collection) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ count: number }>(
        dataPath(projectId, `documents/collections/${dataName(collection, "collection name")}/count`),
      )))).count;
  })),
      modalities: (collection) => json<ZelavisDataCollectionModalities>(dataPath(
        projectId,
        `documents/collections/${dataName(collection, "collection name")}/modalities`,
      )),
      create: (input) => post<ZelavisDataCollection>("documents/collections", input),
      setColumns: (collection, columns) =>
        post<ZelavisDataColumnsResult>(`documents/${dataName(collection, "collection name")}/columns`, { columns }),
      exists: (collection) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ exists: boolean }>(
          dataPath(projectId, `documents/collections/${dataName(collection, "collection name")}/exists`),
        )))).exists;
  })),
      drop: (collection) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ dropped: boolean }>(
          dataPath(projectId, `documents/collections/${dataName(collection, "collection name")}`),
          { method: "DELETE", body: {} },
        )))).dropped;
  })),
      setAnalyzer: (collection, analyzer) => post(`documents/${dataName(collection, "collection name")}/analyzer`, { analyzer }),
      setSpatial: (collection, spatial) => post(`documents/${dataName(collection, "collection name")}/geometry`, { spatial }),
      setEmbedding: (collection, embedding) => post(`documents/${dataName(collection, "collection name")}/embedding`, { embedding }),
      rewrite: (collection) => post("maintenance/documents/rewrite", collection === undefined ? {} : { collection }),
    },
    indexes: {
      create: (collection, input) => post(`documents/${dataName(collection, "collection name")}/indexes`, input),
      drop: (collection, name) => remove(`documents/${dataName(collection, "collection name")}/indexes/${dataName(name, "index name")}`),
    },
    checks: {
      add: (collection, input) => post(`documents/${dataName(collection, "collection name")}/checks`, input),
      drop: (collection, name) => remove(`documents/${dataName(collection, "collection name")}/checks/${dataName(name, "check name")}`),
    },
    references: {
      add: (collection, input) => post(`documents/${dataName(collection, "collection name")}/references`, input),
      drop: (collection, name) => remove(`documents/${dataName(collection, "collection name")}/references/${dataName(name, "reference name")}`),
    },
    aggregates: {
      list: () => read("aggregates"),
      get: (name) => read(`aggregates/${dataName(name, "aggregate name")}`),
      define: (input) => post("aggregates", input),
      refresh: (name) => post(`aggregates/${dataName(name, "aggregate name")}/refresh`, {}),
      drop: (name) => remove(`aggregates/${dataName(name, "aggregate name")}`),
    },
    imports: {
      plan: (collection, source) => post(`documents/${dataName(collection, "collection name")}/imports/plan`, source),
      run: (collection, source) => post(`documents/${dataName(collection, "collection name")}/imports/run`, source),
      verify: (collection, source) => post(`documents/${dataName(collection, "collection name")}/imports/verify`, source),
    },
    schemas: {
      export: (options) => post("schemas/collections/export", options ?? {}),
      import: (options) => post("schemas/collections/import", options),
      types: (options) => post("schemas/collections/types", options ?? {}),
      list: () => read("schemas/collections"),
      versions: (collection) => read(`schemas/${dataName(collection, "collection name")}`),
      save: (collection, input) => post(`schemas/${dataName(collection, "collection name")}`, input),
      activate: (collection, version) => post(`schemas/${dataName(collection, "collection name")}/activate`, { version }),
      activations: () => read("schemas/collections/activations"),
      resumeActivations: () => post("schemas/collections/activations/resume", {}),
      validate: (collection, data) => post(`schemas/${dataName(collection, "collection name")}/validate`, { data }),
    },
    timeseries: {
      list: () => read("timeseries/series"),
      range: (series, input) => post(`timeseries/${dataName(series, "series name")}/range`, input ?? {}),
      aggregate: (series, input) => post(`timeseries/${dataName(series, "series name")}/aggregate`, input),
      windows: (series, input) => post(`timeseries/${dataName(series, "series name")}/windows`, input),
      moving: (series, input) => post(`timeseries/${dataName(series, "series name")}/moving`, input),
      histogram: (series, input) => post(`timeseries/${dataName(series, "series name")}/histogram`, input ?? {}),
      interpolate: (series, input) => post(`timeseries/${dataName(series, "series name")}/interpolate`, input),
      ingest: (series) => post(`timeseries/${dataName(series, "series name")}/ingest`, {}),
    },
    health: () => read("health"),
    documents: {
      insert: (collection, input) =>
        post<ZelavisDataDocument>(`documents/${dataName(collection, "collection name")}`, input),
      get: (collection, id) => present(Effect.gen(function* () {
        const path = dataPath(
          projectId,
          `documents/${dataName(collection, "collection name")}/${dataName(id, "document id")}`,
        );
        return yield* integration(() => json<ZelavisDataDocument>(path)).pipe(
          // A document that is not there is an answer, not a failure: callers
          // read before writing and would otherwise wrap every read in a try.
          Effect.catchIf(isNotFound, () => Effect.succeed(undefined)),
        );
      })),
      getMany: (collection, input) =>
        present(Effect.gen(function* () {
          return ((yield* integrationValue(post<{ documents: readonly ZelavisDataDocument[] }>(
            `documents/${dataName(collection, "collection name")}/by-ids`,
            input,
          )))).documents;
        })),
      query: (collection, input = {}) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(post<{ documents: readonly ZelavisDataDocument[] }>(
          `documents/${dataName(collection, "collection name")}/query`,
          input,
        )))).documents;
  })),
      page: (collection, input = {}) =>
        post<ZelavisDataPage>(`documents/${dataName(collection, "collection name")}/page`, input),
      searchStatistics: (collection, input) => post(`documents/${dataName(collection, "collection name")}/search-statistics`, input),
      scatter: (collection, input = {}) => json(projectPath(projectId,
        `${PROJECT_DATABASE_PROXY_PATH}/documents/${dataName(collection, "collection name")}/scatter`), { method: "POST", body: input }),
      update: (collection, id, input) =>
        json<ZelavisDataDocument>(
          dataPath(
            projectId,
            `documents/${dataName(collection, "collection name")}/${dataName(id, "document id")}`,
          ),
          { method: "PATCH", body: input },
        ),
      delete: (collection, id, input = {}) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ deleted: boolean }>(
          dataPath(
            projectId,
            `documents/${dataName(collection, "collection name")}/${dataName(id, "document id")}`,
          ),
          { method: "DELETE", body: input },
        )))).deleted;
  })),
      write: (input) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(post<{ written: readonly ZelavisDataWritten[] }>("documents/write", input)))).written;
  })),
      traverse: (collection, input) => post(`documents/${dataName(collection, "collection name")}/traverse`, input),
      covariance: (collection, input) => post(`documents/${dataName(collection, "collection name")}/covariance`, input),
      histogram: (collection, input) => post(`documents/${dataName(collection, "collection name")}/histogram`, input),
      summarize: (collection, input) => post(`documents/${dataName(collection, "collection name")}/summarize`, input),
      summarizeBy: (collection, input) => post(`documents/${dataName(collection, "collection name")}/summarize-by`, input),
      related: (collection, input) => post(`documents/${dataName(collection, "collection name")}/related`, input),
    },
    kv: {
      get: (namespace, key) => present(Effect.gen(function* () {
        const path = dataPath(
          projectId,
          `kv/${dataName(namespace, "KV namespace")}/${dataName(key, "KV key")}`,
        );
        return yield* integration(() => json<ZelavisDataKeyValueEntry>(path)).pipe(
          Effect.catchIf(isNotFound, () => Effect.succeed(undefined)),
        );
      })),
      has: (namespace, key) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ exists: boolean }>(dataPath(
          projectId,
          `kv/${dataName(namespace, "KV namespace")}/${dataName(key, "KV key")}/exists`,
        ))))).exists;
  })),
      set: (namespace, key, value, options = {}) =>
        json<ZelavisDataKeyValueEntry>(dataPath(
          projectId,
          `kv/${dataName(namespace, "KV namespace")}/${dataName(key, "KV key")}`,
        ), { method: "PUT", body: { value, ...options } }),
      remove: (namespace, key, options = {}) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ deleted: boolean }>(dataPath(
          projectId,
          `kv/${dataName(namespace, "KV namespace")}/${dataName(key, "KV key")}`,
        ), { method: "DELETE", body: options })))).deleted;
  })),
      scan: (namespace, options = {}) =>
        post<ZelavisDataKeyValuePage>(`kv/${dataName(namespace, "KV namespace")}/scan`, options),
      changes: (namespace, options = {}) =>
        post<ZelavisDataKeyValueChanges>(`kv/${dataName(namespace, "KV namespace")}/changes`, options),
      write: (namespace, input) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(post<{
          written: ReadonlyArray<ZelavisDataKeyValueEntry | { readonly key: string; readonly deleted: boolean }>;
        }>(`kv/${dataName(namespace, "KV namespace")}/write`, input)))).written;
  })),
      size: (namespace) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ size: number }>(dataPath(
          projectId,
          `kv/${dataName(namespace, "KV namespace")}`,
        ))))).size;
  })),
      clear: (namespace) =>
        present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ removed: number }>(dataPath(
          projectId,
          `kv/${dataName(namespace, "KV namespace")}`,
        ), { method: "DELETE", body: {} })))).removed;
  })),
    },
    outbox: {
      emit: (input) => post<{ id: string }>("outbox/messages", input),
      read: (options = {}) => {
        const query = new URLSearchParams();
        if (options.after !== undefined) query.set("after", options.after);
        if (options.limit !== undefined) query.set("limit", String(options.limit));
        if (options.topic !== undefined) query.set("topic", options.topic);
        const search = query.toString();
        return json<ZelavisDataOutboxPage>(dataPath(projectId, `outbox/messages${search === "" ? "" : `?${search}`}`));
      },
      remove: (ids) => post<{ removed: number }>("outbox/messages/remove", { ids }),
    },
    entities: (() => {
      const at = (type: string, id: string, rest: string) =>
        `entities/${dataName(type, "entity type")}/${dataName(id, "entity id")}/${rest}`;
      const search = (entries: Record<string, string | number | undefined>) => {
        const query = new URLSearchParams();
        for (const [key, value] of Object.entries(entries)) if (value !== undefined) query.set(key, String(value));
        const text = query.toString();
        return text === "" ? "" : `?${text}`;
      };
      return {
        send: ({ type, id, ...body }) => post(at(type, id, "messages"), body),
        message: ({ type, id, messageKey, tenantId }) => read(`${at(type, id, `messages/${encodeURIComponent(messageKey)}`)}${search({ tenantId })}`),
        cancel: ({ type, id, messageKey, tenantId }) => post(at(type, id, `messages/${encodeURIComponent(messageKey)}/cancel`), tenantId === undefined ? {} : { tenantId }),
        state: ({ type, id, tenantId }) => read(`${at(type, id, "state")}${search({ tenantId })}`),
        mailbox: ({ type, id, after, limit, tenantId }) => read(`${at(type, id, "mailbox")}${search({ tenantId, after, limit })}`),
        list: ({ type, after, limit, tenantId }) => read(`entities/${dataName(type, "entity type")}/list${search({ tenantId, after, limit })}`),
      };
    })(),
  };
}

/** What a Project runtime's own API sits under, behind the Project proxy. */
const PROJECT_RUNTIME_PROXY_PATH = "proxy/zelavis/api/v1";

function storageSegments(path: string): string {
  if (typeof path !== "string" || !path.trim()) throw new TypeError("A storage file path is required.");
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) throw new TypeError("Invalid storage file path.");
  return segments.map(encodeURIComponent).join("/");
}

const failureOf = (response: Response) => Effect.gen(function* () {
  const body = yield* integration(() => response.clone().json()).pipe(Effect.orElseSucceed(() => undefined));
  return yield* Effect.fail(new ZelavisClientHttpError(response, body));
});

function createCrossTenantIndexesClient(
  json: <T>(path: string, options?: ZelavisClientRequestOptions) => Promise<T>,
  projectId: string,
): ZelavisCrossTenantIndexesClient {
  const base = `${PROJECT_DATABASE_PROXY_PATH}/cross-tenant-indexes`;
  const at = (name?: string, action?: string) =>
    projectPath(projectId, `${base}${name === undefined ? "" : `/${encodeURIComponent(name)}`}${action === undefined ? "" : `/${action}`}`);
  return {
    list: () => json(at()),
    get: (name) => json(at(name)),
    define: (definition) => json(at(), { method: "POST", body: definition }),
    drop: (name) => json(at(name), { method: "DELETE" }),
    refresh: (name) => json(at(name, "refresh"), { method: "POST", body: {} }),
    query: (name, input) => json(at(name, "query"), { method: "POST", body: input ?? {} }),
  };
}

function createShardsClient(
  json: <T>(path: string, options?: ZelavisClientRequestOptions) => Promise<T>,
  projectId: string,
): ZelavisShardsClient {
  const at = (action?: string) =>
    projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/shards${action === undefined ? "" : `/${action}`}`);
  return {
    list: () => json(at()),
    place: (input) => json<{ operation: ZelavisShardOperation }>(at("place"), { method: "POST", body: input }).then((answer) => answer.operation),
    release: (shardId, input) =>
      json<{ operation: ZelavisShardOperation }>(at(`${encodeURIComponent(shardId)}/release`), { method: "POST", body: input }).then((answer) => answer.operation),
    replicate: (shardId, resources) =>
      json<{ operation: ZelavisShardOperation }>(at(`${encodeURIComponent(shardId)}/replicate`), { method: "POST", body: { resources } }).then((answer) => answer.operation),
    unreplicate: (shardId) =>
      json<{ operation: ZelavisShardOperation }>(at(`${encodeURIComponent(shardId)}/unreplicate`), { method: "POST" }).then((answer) => answer.operation),
    operation: () => json<{ operation: ZelavisShardOperation | null }>(at("operation")).then((answer) => answer.operation),
  };
}

function createFollowersClient(
  json: <T>(path: string, options?: ZelavisClientRequestOptions) => Promise<T>,
  projectId: string,
): ZelavisFollowersClient {
  const at = (partition: string, action: string) =>
    projectPath(projectId, `followers/${encodeURIComponent(partition)}/${action}`);
  return {
    stats: (partition) => json(at(partition, "stats")),
    records: (partition, input) => json(at(partition, "records"), { method: "POST", body: input }),
    log: (partition, input) => json(at(partition, "log"), { method: "POST", body: input }),
    hold: (partition, input) => json(at(partition, "holds"), { method: "POST", body: input }),
    release: (partition, id) => json(at(partition, `holds/${encodeURIComponent(id)}`), { method: "DELETE" }),
    acknowledge: (partition, input) => json(at(partition, "acknowledgments"), { method: "POST", body: input }),
    acknowledgments: (partition) => json(at(partition, "acknowledgments")),
    lease: (partition) => json(at(partition, "lease")),
    promote: (partition, input) => json(at(partition, "lease/promote"), { method: "POST", body: input }),
    demote: (partition) => json(at(partition, "lease/demote"), { method: "POST", body: {} }),
    feed: (input) => json(projectPath(projectId, "followers/feed"), { method: "POST", body: input ?? {} }),
    partitions: (input) => json(projectPath(projectId, "followers/partitions"), { method: "POST", body: input ?? {} }),
    declarations: () => json(projectPath(projectId, "followers/declarations")),
  };
}

function createStorageClient(
  request: (path: string, options?: ZelavisClientRequestOptions) => Promise<Response>,
  json: <T>(path: string, options?: ZelavisClientRequestOptions) => Promise<T>,
  projectId: string,
  absoluteUrl: (path: string) => string,
): ZelavisStorageClient {
  const base = `${PROJECT_RUNTIME_PROXY_PATH}/storage/files`;
  const uploadUrl = (token: string) => absoluteUrl(projectPath(projectId, `/uploads/${encodeURIComponent(token)}`));
  const at = (path: string) => projectPath(projectId, `${base}/${storageSegments(path)}`);
  return {
    list: (prefix) => json(projectPath(projectId, base) + (prefix === undefined || prefix === "" ? "" : `?prefix=${encodeURIComponent(prefix)}`)),
    metadata: (path) => json(`${at(path)}?format=metadata`),
    read: (path) => present(Effect.gen(function* () {
      const target = yield* evaluate(() => at(path));
      const response = yield* integration(() => request(target));
      if (!response.ok) return yield* failureOf(response);
      const header = (name: string) => response.headers.get(name) ?? undefined;
      const cacheControl = header("cache-control"), contentDisposition = header("content-disposition"), checksum = header("x-zelavis-checksum-sha256");
      return {
        bytes: new Uint8Array(yield* integration(() => response.arrayBuffer())),
        contentType: header("content-type") ?? "application/octet-stream",
        ...(cacheControl === undefined ? {} : { cacheControl }),
        ...(contentDisposition === undefined ? {} : { contentDisposition }),
        ...(checksum === undefined ? {} : { checksum }),
      };
    })),
    write: (path, body, options) => present(Effect.gen(function* () {
      const headers = new Headers();
      if (options?.contentType !== undefined) headers.set("content-type", options.contentType);
      if (options?.cacheControl !== undefined) headers.set("cache-control", options.cacheControl);
      if (options?.contentDisposition !== undefined) headers.set("content-disposition", options.contentDisposition);
      for (const [name, value] of Object.entries(options?.metadata ?? {})) headers.set(`x-file-meta-${name}`, value);
      const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
      const target = yield* evaluate(() => at(path));
      const response = yield* integration(() => request(target, { method: "PUT", headers, body: bytes as unknown as BodyInit }));
      if (!response.ok) return yield* failureOf(response);
      return yield* integration(() => response.json() as Promise<{ readonly file: ZelavisStorageFile; readonly reference: ZelavisFileReference }>);
    })),
    delete: (path) => json(at(path), { method: "DELETE" }),
    import: (input) => json(projectPath(projectId, `${PROJECT_RUNTIME_PROXY_PATH}/storage/import`), { method: "POST", body: input }),
    quota: () => json(projectPath(projectId, `${PROJECT_RUNTIME_PROXY_PATH}/storage/quota`)),
    setQuota: (input) => json(projectPath(projectId, `${PROJECT_RUNTIME_PROXY_PATH}/storage/quota`), { method: "PUT", body: input }),
    createUpload: (input) => present(Effect.map(
      integrationValue(json<{ readonly id: string; readonly path: string; readonly maxBytes: number; readonly contentType?: string; readonly expiresAt: string; readonly token: string }>(projectPath(projectId, `${PROJECT_RUNTIME_PROXY_PATH}/storage/uploads`), { method: "POST", body: input })),
      (upload) => ({ ...upload, url: uploadUrl(upload.token) }))),
    upload: (token, body, options) => present(Effect.gen(function* () {
      const headers = new Headers();
      if (options?.contentType !== undefined) headers.set("content-type", options.contentType);
      const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
      const response = yield* integration(() => request(projectPath(projectId, `/uploads/${encodeURIComponent(token)}`), { method: "PUT", headers, body: bytes as unknown as BodyInit }));
      if (!response.ok) return yield* failureOf(response);
      return yield* integration(() => response.json() as Promise<{ readonly id: string; readonly size: number; readonly sha256: string }>);
    })),
    confirmUpload: (id, expect) => json(projectPath(projectId, `${PROJECT_RUNTIME_PROXY_PATH}/storage/uploads/${encodeURIComponent(id)}/confirm`), { method: "POST", body: expect ?? {} }),
    cleanupUploads: () => json(projectPath(projectId, `${PROJECT_RUNTIME_PROXY_PATH}/storage/uploads/cleanup`), { method: "POST", body: {} }),
  };
}

function createWorkloadsClient(
  json: <T>(path: string, options?: ZelavisClientRequestOptions) => Promise<T>,
  projectId: string,
): ZelavisWorkloadsClient {
  const base = `${PROJECT_RUNTIME_PROXY_PATH}/workloads`;
  const at = (suffix = "", query?: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined) params.set(name, value);
    return projectPath(projectId, `${base}${suffix}`) + (params.size ? `?${params}` : "");
  };
  const id = (value: string) => dataName(value, "workload id");
  const upload = ({ contract, ...body }: ZelavisWorkloadInput) => {
    if (!contract) return body;
    if (body.code === undefined) throw new TypeError("A workload contract must accompany its module source.");
    return { ...body, code: workloadContractSource(contract) + body.code };
  };
  return {
    health: () => json(at("/health")),
    menu: (section) => json(at(`/menu/${dataName(section, "workload section")}`)),
    list: (options) => json(at("", { projectId, type: options?.type })),
    create: (input) => json(at(""), { method: "POST", body: { projectId, type: input.type, ...upload(input) } }),
    get: (workload) => json(at(`/${id(workload)}`)),
    update: (workload, input) => json(at(`/${id(workload)}`), { method: "PUT", body: upload(input) }),
    run: (workload, options) => json(at(`/${id(workload)}/run`), { method: "POST", body: options ?? {} }),
    logs: (options) => json(at("/logs", { projectId, workloadId: options?.workloadId })),
  };
}

/** The deliveries listing's page options as a query string. */
function emailPageQuery(options?: { readonly limit?: number; readonly after?: string }): string {
  const query = new URLSearchParams();
  if (options?.limit !== undefined) query.set("limit", String(options.limit));
  if (options?.after !== undefined) query.set("after", options.after);
  const text = query.toString();
  return text ? `?${text}` : "";
}

function projectPath(projectId: string, action?: string): string {
  if (typeof projectId !== "string" || !projectId.trim()) {
    throw new TypeError("A Project id is required.");
  }
  const encoded = encodeURIComponent(projectId);
  if (encoded === "." || encoded === "..") throw new TypeError("Invalid Project id.");
  return `/runtime/projects/${encoded}${action ? `/${action}` : ""}`;
}

/**
 * A Project runtime's database service, behind the Platform's Project proxy.
 *
 * The same path the Gateway's App data route forwards to, reached here with
 * the caller's Project runtime authority instead, which is what carries
 * `database.backup` and `database.restore`.
 */
const PROJECT_DATABASE_PROXY_PATH = "proxy/zelavis/api/v1/database";

/** The query a system view read carries: which Tenant, and which page. */
function systemViewQuery(options?: { readonly tenantId?: string; readonly limit?: number; readonly after?: string }): string {
  const query = new URLSearchParams();
  if (options?.tenantId !== undefined) query.set("tenantId", options.tenantId);
  if (options?.limit !== undefined) query.set("limit", String(options.limit));
  if (options?.after !== undefined) query.set("after", options.after);
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

function createProjectsClient(
  json: <T>(path: string, options?: ZelavisClientRequestOptions) => Promise<T>,
): ZelavisProjectsClient {
  type ProjectBody = { project: ZelavisProjectRecord };
  const lifecycle = (action: "start" | "stop" | "restart") =>
    (projectId: string) =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<ProjectBody>(projectPath(projectId, action), { method: "POST" })))).project;
  }));
  return {
    domains: projectId => json<ProjectDomainList>(projectPath(projectId, "domains")),
    addDomain: (projectId, input) => json<ProjectDomain>(projectPath(projectId, "domains"), { method: "POST", body: input }),
    hostedZones: projectId => json<ProjectHostedZones>(projectPath(projectId, "domains/hosted-zones")),
    verifyDomain: (projectId, hostname, input) => json<ProjectDomain>(
      projectPath(projectId, `domains/${encodeURIComponent(hostname)}/verify`), { method: "POST", body: input }),
    removeDomain: (projectId, hostname, expectedRevision) => json<RemoveProjectDomainResult>(
      projectPath(projectId, `domains/${encodeURIComponent(hostname)}?revision=${expectedRevision}`), { method: "DELETE" }),
    assignDefaultDomain: (projectId) => json<{ readonly domain: ProjectDomain | null }>(
      projectPath(projectId, "domains/default"), { method: "POST" }),
    autoPublishDomainChallenge: (projectId, hostname) => json(
      projectPath(projectId, `domains/${encodeURIComponent(hostname)}/auto-publish-challenge`), { method: "POST" }),
    dnsProviders: (projectId) => json(projectPath(projectId, "domains/dns/providers")),
    connectDnsProvider: (projectId, provider, input) => json(
      projectPath(projectId, `domains/dns/connections/${encodeURIComponent(provider)}`), { method: "PUT", body: input }),
    disconnectDnsProvider: (projectId, provider) => present(integration(() => json(
      projectPath(projectId, `domains/dns/connections/${encodeURIComponent(provider)}`), { method: "DELETE" })).pipe(Effect.asVoid)),
    dnsProviderZones: (projectId, provider, cursor) => json(
      projectPath(projectId, `domains/dns/connections/${encodeURIComponent(provider)}/zones${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`)),
    dnsZones: (projectId) => json(projectPath(projectId, "domains/dns/zones")),
    adoptDnsZone: (projectId, apex, input) => json(
      projectPath(projectId, `domains/dns/zones/${encodeURIComponent(apex)}`), { method: "PUT", body: input }),
    releaseDnsZone: (projectId, apex) => present(integration(() => json(
      projectPath(projectId, `domains/dns/zones/${encodeURIComponent(apex)}`), { method: "DELETE" })).pipe(Effect.asVoid)),
    dnsRecords: (projectId, apex, query = {}) => {
      const qs = new URLSearchParams();
      if (query.name) qs.set("name", query.name);
      if (query.type) qs.set("type", query.type);
      if (query.cursor) qs.set("cursor", query.cursor);
      const suffix = qs.toString() ? `?${qs}` : "";
      return json(projectPath(projectId, `domains/dns/zones/${encodeURIComponent(apex)}/records${suffix}`));
    },
    createDnsRecord: (projectId, apex, input) => json(
      projectPath(projectId, `domains/dns/zones/${encodeURIComponent(apex)}/records`), { method: "POST", body: input }),
    updateDnsRecord: (projectId, apex, recordId, input) => json(
      projectPath(projectId, `domains/dns/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(recordId)}`), { method: "PUT", body: input }),
    deleteDnsRecord: (projectId, apex, recordId) => present(integration(() => json(
      projectPath(projectId, `domains/dns/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(recordId)}`), { method: "DELETE" })).pipe(Effect.asVoid)),
    registrationSettings: (projectId) => json<RegistrationSettings>(projectPath(projectId, "auth/registration/settings")),
    authMethodSettings: (projectId) => json(projectPath(projectId, "auth/methods/settings")),
    setAuthMethodSettings: (projectId, input) => json(projectPath(projectId, "auth/methods/settings"), { method: "PUT", body: input }),
    passkeySettings: (projectId) => json(projectPath(projectId, "auth/passkeys/settings")),
    setPasskeySettings: (projectId, input) => json(projectPath(projectId, "auth/passkeys/settings"), { method: "PUT", body: input }),
    oauthConnections: (projectId) => json(projectPath(projectId, "auth/oauth/connections")),
    configureOAuthConnection: (projectId, provider, input) =>
      json(projectPath(projectId, `auth/oauth/connections/${dataName(provider, "provider")}`), { method: "PUT", body: input }),
    removeOAuthConnection: (projectId, provider) =>
      json<void>(projectPath(projectId, `auth/oauth/connections/${dataName(provider, "provider")}`), { method: "DELETE" }),
    mfaPolicy: (projectId) => json(projectPath(projectId, "auth/mfa/policy")),
    setMfaPolicy: (projectId, input) => json(projectPath(projectId, "auth/mfa/policy"), { method: "PUT", body: input }),
    rotateAuthKeys: (projectId) => json(projectPath(projectId, "auth/keys/rotate"), { method: "POST", body: {} }),
    setRegistrationSettings: (projectId, input) => json<RegistrationSettings>(
      projectPath(projectId, "auth/registration/settings"), { method: "PUT", body: input },
    ),
    emailSettings: (projectId) => json<EmailSettings>(projectPath(projectId, "email/settings")),
    setEmailSettings: (projectId, input) => json<EmailSettings>(projectPath(projectId, "email/settings"), { method: "PUT", body: input }),
    sendTestEmail: (projectId, to) => json<{ readonly id: string }>(projectPath(projectId, "email/test"), { method: "POST", body: { to } }),
    emailDeliveries: (projectId, options) => json<EmailDeliveryPage>(`${projectPath(projectId, "email/deliveries")}${emailPageQuery(options)}`),
    invitations: (projectId, options) => json(`${projectPath(projectId, "auth/invitations")}${invitationPageQuery(options)}`),
    invite: (projectId, input) => json(projectPath(projectId, "auth/invitations"), { method: "POST", body: input }),
    resendInvitation: (projectId, id) => json(projectPath(projectId, `auth/invitations/${dataName(id, "invitation id")}/resend`), { method: "POST" }),
    revokeInvitation: (projectId, id) => json(projectPath(projectId, `auth/invitations/${dataName(id, "invitation id")}`), { method: "DELETE" }),
    roles: (projectId) => json<RoleCatalogueView>(projectPath(projectId, "auth/roles")),
    createRole: (projectId, input) => json<RoleCatalogueView>(projectPath(projectId, "auth/roles"), { method: "POST", body: input }),
    updateRole: (projectId, roleId, input) => json<RoleCatalogueView>(projectPath(projectId, `auth/roles/${dataName(roleId, "role id")}`), { method: "PUT", body: input }),
    deleteRole: (projectId, roleId, expectedRevision) => json<RoleCatalogueView>(
      `${projectPath(projectId, `auth/roles/${dataName(roleId, "role id")}`)}${revisionQuery(expectedRevision)}`, { method: "DELETE" },
    ),
    setAccountAccess: (projectId, accountId, input) => json<AccountAccessResult>(
      projectPath(projectId, `auth/accounts/${dataName(accountId, "account id")}/access`),
      { method: "PUT", body: input },
    ),
    versions: projectId => json<ZelavisProjectVersions>(projectId === undefined ? "/runtime/project-versions" : projectPath(projectId, "versions")),
    setup: (projectId) => json<{ values: readonly ZelavisProjectSetupValue[] }>(projectPath(projectId, "setup")).then(result => result.values),
    revealSetup: (projectId) => json<{ values: readonly ZelavisProjectSetupValue[] }>(projectPath(projectId, "setup/reveal"), { method: "POST" }).then(result => result.values),
    setupReveals: (projectId) => json<{ reveals: readonly ZelavisProjectSetupReveal[] }>(projectPath(projectId, "setup/audit")).then(result => result.reveals),
    switchVersion: (projectId, version) => json<ProjectBody>(projectPath(projectId, "version"), { method: "POST", body: { version } }).then(result => result.project),
    retainedData: (projectId) => json<{ retained: readonly ZelavisProjectRetainedData[] }>(projectPath(projectId, "retained-data")).then(result => result.retained),
    removeRetainedData: (projectId, name) => json<unknown>(projectPath(projectId, `retained-data/${encodeURIComponent(name)}`), { method: "DELETE" }).then(() => undefined),
    list: () => json<ZelavisProjectListResponse>("/runtime/projects"),
    get: (projectId) => present(Effect.gen(function* () {
    return ((yield* integrationValue(json<ProjectBody>(projectPath(projectId))))).project;
  })),
    create: (input) =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<ProjectBody>("/runtime/projects", { method: "POST", body: input })))).project;
  })),
    clone: (sourceProjectId, input = {}) =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<ProjectBody>(projectPath(sourceProjectId, "clone"), { method: "POST", body: input })))).project;
  })),
    pruneExpiredPreviews: (input = {}) =>
      json<ZelavisPrunePreviewsResult>("/runtime/projects/previews/prune", { method: "POST", body: input }),
    update: (projectId, input) =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<ProjectBody>(projectPath(projectId), { method: "PATCH", body: input })))).project;
  })),
    start: lifecycle("start"),
    stop: lifecycle("stop"),
    restart: lifecycle("restart"),
    upgrade: (projectId, input) =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<ProjectBody>(projectPath(projectId, "upgrade"), {
        method: "POST",
        body: input ?? {},
      })))).project;
  })),
    updatePolicy: (projectId) =>
      json<{ policy: ZelavisProjectUpdatePolicy }>(projectPath(projectId, "update-policy")).then((result) => result.policy),
    setUpdatePolicy: (projectId, policy) =>
      json<{ policy: ZelavisProjectUpdatePolicy }>(projectPath(projectId, "update-policy"), {
        method: "PUT",
        body: policy,
      }).then((result) => result.policy),
    firecrackerMigration: (projectId) => json(projectPath(projectId, "firecracker-migration")),
    setFirecrackerMigration: (projectId, policy) => json<{ migration: FirecrackerMigrationState }>(
      projectPath(projectId, "firecracker-migration"), { method: "PUT", body: policy },
    ).then((result) => result.migration),
    logs: (projectId) =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ logs: readonly ZelavisProjectLogEntry[] }>(projectPath(projectId, "logs"))))).logs;
  })),
    remove: (projectId) =>
      json<{ deleted: boolean }>(projectPath(projectId), { method: "DELETE" }),
    recipes: () =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ projectRecipes: readonly ZelavisProjectRecipeSummary[] }>(
        "/runtime/project-recipes",
      )))).projectRecipes;
  })),
    exportTenant: (projectId, options) =>
      json<ZelavisTenantBackup>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backups/export`), {
        method: "POST",
        body: options?.tenantId === undefined ? {} : { tenantId: options.tenantId },
      }),
    createDatabaseImage: (projectId, input) =>
      json<ZelavisDatabaseImage>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/images`), {
        method: "POST",
        body: { name: input.name, ...(input.engine === undefined ? {} : { engine: input.engine }) },
      }),
    databaseImages: (projectId) =>
      present(Effect.gen(function* () {
        return (yield* integrationValue(json<{ images: readonly ZelavisDatabaseImage[] }>(
          projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/images`),
        ))).images;
      })),
    deleteDatabaseImage: (projectId, input) =>
      json<{ readonly name: string; readonly bytes: number }>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/images/${encodeURIComponent(input.name)}`), {
        method: "DELETE",
        body: { confirm: input.confirm },
      }),
    verifyDatabaseImage: (projectId, name) =>
      json<ZelavisDatabaseImageVerification>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/images/${encodeURIComponent(name)}/verify`), {
        method: "POST",
        body: {},
      }),
    pruneDatabaseImages: (projectId, input) =>
      json<{ readonly removed: readonly string[]; readonly kept: readonly string[] }>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/images/prune`), {
        method: "POST",
        body: { keep: input.keep },
      }),
    exportTenantPage: (projectId, input) =>
      json<ZelavisTenantExportPage>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/tenants/${encodeURIComponent(input.tenantId)}/export`), {
        method: "POST",
        body: { ...(input.cursor === undefined ? {} : { cursor: input.cursor }), ...(input.limit === undefined ? {} : { limit: input.limit }) },
      }),
    tenants: (projectId) =>
      present(Effect.gen(function* () {
    return ((yield* integrationValue(json<{ tenants: readonly ZelavisTenantSummary[] }>(
        projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/tenants/overview`),
      )))).tenants;
  })),
    createTenant: (projectId, input) =>
      json<ZelavisDataCollection>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/documents/collections`), {
        method: "POST",
        body: { tenantId: input.tenantId, name: input.table, surface: "database", metadata: { kind: "table" } },
      }),
    systemViews: (projectId, options) =>
      json<{ views: readonly SystemView[] }>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/system/views${systemViewQuery(options)}`)),
    systemView: (projectId, view, options) =>
      json<SystemViewResult>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/system/views/${encodeURIComponent(view)}${systemViewQuery(options)}`)),
    deleteTenant: (projectId, input) =>
      json<ZelavisTenantRemoval>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/tenants/${encodeURIComponent(input.tenantId)}`), {
        method: "DELETE",
        body: { confirm: input.confirm },
      }),
    branchTenant: (projectId, input) =>
      json<ZelavisTenantBranch>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/tenants/${encodeURIComponent(input.tenantId)}/branch`), {
        method: "POST",
        body: {
          into: input.into, ...(input.outbox === undefined ? {} : { outbox: input.outbox }),
          ...(input.asOf === undefined ? {} : { asOf: input.asOf }), ...(input.asOfTime === undefined ? {} : { asOfTime: input.asOfTime }),
        },
      }),
    mergeTenantBranch: (projectId, input) =>
      json<BranchMerge>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/tenants/${encodeURIComponent(input.tenantId)}/merge`), {
        method: "POST",
        body: {
          ...(input.into === undefined ? {} : { into: input.into }), ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
          ...(input.resolve === undefined ? {} : { resolve: input.resolve }),
        },
      }),
    backupSchedules: (projectId) =>
      present(Effect.map(integrationValue(json<{ schedules: ReadonlyArray<BackupSchedule> }>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-schedules`))), (body) => body.schedules)),
    createBackupSchedule: (projectId, input) =>
      json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-schedules`), { method: "POST", body: input }),
    deleteBackupSchedule: (projectId, input) =>
      json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-schedules/${encodeURIComponent(input.name)}`), { method: "DELETE", body: { confirm: input.confirm } }),
    runBackup: (projectId, name) =>
      json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-schedules/${encodeURIComponent(name)}/run`), { method: "POST", body: {} }),
    backupRuns: (projectId, options) =>
      present(Effect.map(integrationValue(json<{ runs: ReadonlyArray<BackupRun> }>(projectPath(projectId,
        `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-runs${options?.schedule === undefined ? "" : `?schedule=${encodeURIComponent(options.schedule)}`}`))), (body) => body.runs)),
    verifyBackup: (projectId, input) =>
      json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-schedules/${encodeURIComponent(input.schedule)}/runs/${encodeURIComponent(input.runId)}/verify`), { method: "POST", body: {} }),
    restoreBackup: (projectId, input) =>
      json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-schedules/${encodeURIComponent(input.schedule)}/runs/${encodeURIComponent(input.runId)}/restore`), {
        method: "POST", body: input.recoveryKey === undefined ? {} : { recoveryKey: input.recoveryKey },
      }),
    databaseStorage: (projectId) => json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/storage`)),
    setDatabaseStorage: (projectId, input) => json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/storage`), { method: "PUT", body: { durability: input.durability } }),
    drillBackup: (projectId, input) =>
      json(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backup-schedules/${encodeURIComponent(input.schedule)}/drill${input.runId === undefined ? "" : `?runId=${encodeURIComponent(input.runId)}`}`), { method: "POST", body: {} }),
    workflowExecutions: (projectId, options) =>
      present(Effect.map(integrationValue(json<{ executions: ReadonlyArray<WorkflowExecutionSummary> }>(projectPath(projectId,
        `${PROJECT_DATABASE_PROXY_PATH}/workflows/executions${options?.limit === undefined ? "" : `?limit=${options.limit}`}`))), (body) => body.executions)),
    tenantRecoveryWindow: (projectId, tenantId) =>
      json<ZelavisTenantRecoveryWindow>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/tenants/${encodeURIComponent(tenantId)}/recovery`)),
    restoreTenant: (projectId, backup, options) =>
      json<ZelavisTenantRestoreResult>(projectPath(projectId, `${PROJECT_DATABASE_PROXY_PATH}/maintenance/backups/restore`), {
        method: "POST",
        body: {
          backup,
          ...(options?.tenantId === undefined ? {} : { tenantId: options.tenantId }),
          ...(options?.into === undefined ? {} : { into: options.into }),
        },
      }),
  };
}

const isNotFound = (failure: IntegrationFailure): boolean => {
  const error = unwrapFailure(failure);
  return error instanceof ZelavisClientHttpError && error.status === 404;
};

export class ZelavisClientHttpError extends Error {
  readonly response: Response;
  readonly body: unknown;
  /** The server's machine-readable code, when it sent one (`body.code`). */
  readonly code: string | undefined;
  /** `METHOD path` of the request that failed. */
  readonly operation: string;

  constructor(response: Response, body?: unknown, operation = "") {
    super(body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : `Zelavis request failed with status ${response.status}.`);
    this.name = "ZelavisClientHttpError";
    this.response = response;
    this.body = body;
    this.code = body && typeof body === "object" && "code" in body && typeof body.code === "string" ? body.code : undefined;
    this.operation = operation;
  }

  get status(): number {
    return this.response.status;
  }

  /** Whether repeating the same request may succeed: the server was overloaded or briefly unavailable. */
  get retryable(): boolean {
    return [429, 502, 503, 504].includes(this.response.status);
  }
}

export interface ZelavisRoutesApi {
  create(
    routes: ZelavisServerRoute | readonly ZelavisServerRoute[],
  ): readonly ZelavisServerRoute[];
}

export interface ZelavisCommandsApi {
  register(command: ZelavisCommandDefinition): ZelavisCommandDefinition;
}

export interface ZelavisEventsApi {
  on(
    event: string,
    handler: (...args: unknown[]) => void | Promise<void>,
  ): () => void;
}

export type { PluginFrontendBehavior, PluginSetupHandler } from "../core/service/context.js";

export interface ZelavisOperationDeclaration extends ZelavisServerRoute {
  resource: string;
  action: string;
  docstring?: string;
  schemas?: ZelavisOperationSchemas;
}

export interface ZelavisSdk {
  readonly operations: {
    create(operation: ZelavisOperationDeclaration): void;
  };
  readonly action: typeof definePluginAction;
  readonly workload: typeof defineWorkload;
  readonly plugins: RegisteredPluginApis;
  readonly routes: ZelavisRoutesApi;
  readonly commands: ZelavisCommandsApi;
  readonly events: ZelavisEventsApi;
  readonly context: () => PluginExecutionContext | undefined;
  readonly createAPI: typeof createAPI;
  readonly frontend: { configure(behavior: PluginFrontendBehavior): void };
  readonly setup: (handler: PluginSetupHandler) => void;
  createClient(options: ZelavisClientOptions): ZelavisClient;
}

export const zelavis: ZelavisSdk = {
  operations: {
    create({ resource, action, docstring, schemas, ...route }) {
      const context = requireActivePluginContext("zelavis.operations.create");
      validateOperationName(resource);
      validateOperationName(action);
      if (!/^\/(?:[a-zA-Z0-9_-]+|:[a-zA-Z][a-zA-Z0-9]*)(?:\/(?:[a-zA-Z0-9_-]+|:[a-zA-Z][a-zA-Z0-9]*))*$/.test(route.path)) {
        throw new TypeError("Plugin operations require a resource path beginning with / without wildcards, queries or traversal.");
      }
      if (!route.spec && !schemas) {
        throw new TypeError("Plugin operations require a documented route spec.");
      }
      if (context.routes.some((item) => item.meta?.pluginResource === resource && item.meta?.pluginAction === action)) {
        throw new TypeError(`Duplicate plugin operation: ${resource}.${action}`);
      }
      const moduleDoc =
        context.docstrings.get(route.id) ??
        (route.spec?.operationId ? context.docstrings.get(route.spec.operationId) : undefined) ??
        context.docstrings.get(`${resource}.${action}`);
      const fnDoc = extractFunctionDocstring(route.handler);
      const explicitDoc = docstring ? parseDocstring(docstring) : undefined;
      const mergedDoc = mergeDocstrings(explicitDoc, mergeDocstrings(moduleDoc, fnDoc));
      const spec = (schemas || mergedDoc)
        ? compileOperationSpec({
            id: route.id,
            operationId: route.spec?.operationId ?? `${context.manifest.zelavis?.namespace ?? "plugin"}_${resource}_${action}`,
            method: route.method,
            path: route.path,
            summary: route.spec?.summary,
            description: route.spec?.description,
            docstring: mergedDoc,
            tags: route.spec?.tags,
            schemas,
            mcp: route.spec?.mcp,
            baseSpec: route.spec,
          })
        : route.spec!;
      context.routes.push({ ...route, spec, meta: { ...route.meta, pluginResource: resource, pluginAction: action } });
    },
  },
  action: definePluginAction,
  workload: defineWorkload,
  plugins: pluginsProxy,
  routes: {
    create(routes) {
      const context = requireActivePluginContext("zelavis.routes.create");
      const list = Array.isArray(routes) ? routes : [routes];
      context.routes.push(...list);
      return list;
    },
  },
  commands: {
    register(command) {
      const context = requireActivePluginContext("zelavis.commands.register");
      context.commands.set(command.name, command);
      return command;
    },
  },
  events: {
    on(event, handler) {
      const context = requireActivePluginContext("zelavis.events.on");
      const entry = { event, handler };
      context.events.push(entry);
      return () => {
        const index = context.events.indexOf(entry);
        if (index >= 0) context.events.splice(index, 1);
      };
    },
  },
  context: () => getActivePluginContext(),
  createAPI,
  setup(handler) {
    const context = requireActivePluginContext("zelavis.setup");
    if (context.setup) throw new TypeError("Plugin setup is already registered.");
    if (typeof handler !== "function") throw new TypeError("Plugin setup requires a function.");
    context.setup = handler;
  },
  frontend: {
    configure(behavior) {
      const context = requireActivePluginContext("zelavis.frontend.configure");
      if (context.kind !== "frontend" || (context.manifest.zelavis?.frontend as { runtime?: string } | undefined)?.runtime !== "static") {
        throw new TypeError("Frontend behavior requires a static frontend manifest.");
      }
      if (context.frontend) throw new TypeError("Frontend behavior is already registered.");
      for (const key of Object.keys(behavior)) {
        if (!["shell", "devUrl", "devUrlExcludePaths"].includes(key)) {
          throw new TypeError(`Frontend metadata belongs in package.json: ${key}`);
        }
      }
      if (behavior.shell && typeof behavior.shell.render !== "function") {
        throw new TypeError("A frontend shell requires a render function.");
      }
      context.frontend = Object.freeze({ ...behavior });
    },
  },
  createClient: createZelavisClient,
};

export default zelavis;

function normalizeRootPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed || trimmed === "/") {
    return "";
  }

  return `/${trimEnds(trimmed, "/")}`;
}

function isBodyInit(value: unknown): value is BodyInit {
  return (
    typeof value === "string" ||
    value instanceof ArrayBuffer ||
    // Typed arrays and views are raw bytes, not objects to be sent as JSON.
    ArrayBuffer.isView(value) ||
    (typeof Blob !== "undefined" && value instanceof Blob) ||
    (typeof FormData !== "undefined" && value instanceof FormData) ||
    (typeof URLSearchParams !== "undefined" &&
      value instanceof URLSearchParams) ||
    (typeof ReadableStream !== "undefined" && value instanceof ReadableStream)
  );
}
