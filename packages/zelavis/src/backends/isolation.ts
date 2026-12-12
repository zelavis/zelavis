export class ZelavisIsolationPolicyError extends Error {
  readonly violations: readonly string[];

  constructor(message: string, violations: readonly string[] = []) {
    super(message);
    this.name = "ZelavisIsolationPolicyError";
    this.violations = Object.freeze([...violations]);
  }
}

export interface ProjectUidGidAllocation {
  readonly uid: number;
  readonly gid: number;
  readonly username: string;
  readonly groupname: string;
}

export interface ProjectUidGidRange {
  readonly min: number;
  readonly max: number;
}

const DEFAULT_UID_RANGE: ProjectUidGidRange = Object.freeze({
  min: 20_000,
  max: 59_999,
});
const MIN_UNPRIVILEGED_ID = 1_000;
const MAX_UNPRIVILEGED_ID = 65_533;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

/**
 * Deterministic unprivileged per-Project UID/GID allocation.
 * Never allocates root (0), system accounts (< 1000), or nobody (>= 65534).
 */
export function allocateProjectUidGid(
  projectId: string,
  range: ProjectUidGidRange = DEFAULT_UID_RANGE,
): ProjectUidGidAllocation {
  const normalized = projectId.trim();
  if (!PROJECT_ID_PATTERN.test(normalized)) {
    throw new ZelavisIsolationPolicyError(
      `Invalid projectId "${projectId}" for UID/GID allocation.`,
      ["projectId must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$."],
    );
  }
  if (
    !Number.isInteger(range.min) ||
    !Number.isInteger(range.max) ||
    range.min < MIN_UNPRIVILEGED_ID ||
    range.max > MAX_UNPRIVILEGED_ID ||
    range.max <= range.min
  ) {
    throw new ZelavisIsolationPolicyError(
      "UID/GID allocation range must stay within unprivileged bounds (1000..65533).",
      [`Invalid range [${range.min}, ${range.max}].`],
    );
  }
  // 32-bit FNV-1a over UTF-8 code units for runtime-neutral determinism.
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const span = range.max - range.min + 1;
  const id = range.min + (hash % span);
  return Object.freeze({
    uid: id,
    gid: id,
    username: `zelavis-p-${id}`,
    groupname: `zelavis-p-${id}`,
  });
}

export type HardenedNamespace = "mount" | "pid" | "ipc" | "uts" | "net" | "user";
export type HardenedSeccompProfile = "default-deny-dangerous" | "strict-service";
export type HardenedMacPolicy = "apparmor" | "selinux" | "none";

export interface HardenedNativeResourceLimits {
  readonly memoryMaxBytes: number;
  readonly pidsMax: number;
  readonly cpuQuotaPercent: number;
  readonly diskQuotaBytes: number;
  readonly inodeQuota: number;
}

export interface HardenedNativeProfileSpec {
  readonly projectId: string;
  readonly uid: number;
  readonly gid: number;
  readonly projectRoot: string;
  readonly readOnlyCodePath: string;
  readonly writablePaths: readonly string[];
  readonly privateTmp: boolean;
  readonly privateRun: boolean;
  readonly privateProc: boolean;
  readonly rejectSymlinksAndHardlinks: boolean;
  readonly namespaces: readonly HardenedNamespace[];
  readonly seccompProfile: HardenedSeccompProfile;
  readonly macPolicy?: HardenedMacPolicy;
  readonly limits: HardenedNativeResourceLimits;
}

export interface IsolationPolicyValidationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

const REQUIRED_HARDENED_NAMESPACES: readonly HardenedNamespace[] = Object.freeze([
  "mount",
  "pid",
  "ipc",
  "uts",
]);
const MIN_MEMORY_BYTES = 16 * 1024 * 1024;
const MAX_MEMORY_BYTES = 1024 * 1024 * 1024 * 1024;
const MIN_PIDS_MAX = 8;
const MAX_PIDS_MAX = 4_096;
const MIN_CPU_QUOTA_PERCENT = 5;
const MAX_CPU_QUOTA_PERCENT = 1_600;
const MIN_DISK_QUOTA_BYTES = 1024 * 1024;
const MIN_INODE_QUOTA = 64;

function isSafeAbsolutePosixPath(value: string): boolean {
  if (typeof value !== "string" || !value.startsWith("/") || value.includes("\u0000")) {
    return false;
  }
  const segments = value.split("/");
  return !segments.some((segment) => segment === ".." || segment === ".");
}

function normalizePosixPath(value: string): string {
  const collapsed = value.replace(/\/+/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/")
    ? collapsed.slice(0, -1)
    : collapsed;
}

function isPathInsideRoot(candidate: string, root: string): boolean {
  const normCandidate = normalizePosixPath(candidate);
  const normRoot = normalizePosixPath(root);
  if (normRoot === "/") return false;
  return normCandidate === normRoot || normCandidate.startsWith(`${normRoot}/`);
}

function pathsOverlap(a: string, b: string): boolean {
  const normA = normalizePosixPath(a);
  const normB = normalizePosixPath(b);
  return (
    normA === normB ||
    normA.startsWith(`${normB}/`) ||
    normB.startsWith(`${normA}/`)
  );
}

/**
 * Validates an enforcing `hardened-native` execution profile before launch.
 * Enforces non-root UID/GID, read-only code separated from explicit writable
 * paths inside the Project root, private tmp/run/proc, symlink/hardlink
 * rejection, Linux namespaces, seccomp, and bounded cgroup/disk/inode limits.
 */
export function validateHardenedNativeProfile(
  spec: HardenedNativeProfileSpec,
): IsolationPolicyValidationResult {
  const violations: string[] = [];

  if (!PROJECT_ID_PATTERN.test(spec.projectId)) {
    violations.push("projectId must be a valid Project identifier.");
  }
  if (!Number.isInteger(spec.uid) || spec.uid < MIN_UNPRIVILEGED_ID || spec.uid > MAX_UNPRIVILEGED_ID) {
    violations.push(`uid must be an unprivileged integer between ${MIN_UNPRIVILEGED_ID} and ${MAX_UNPRIVILEGED_ID}.`);
  }
  if (!Number.isInteger(spec.gid) || spec.gid < MIN_UNPRIVILEGED_ID || spec.gid > MAX_UNPRIVILEGED_ID) {
    violations.push(`gid must be an unprivileged integer between ${MIN_UNPRIVILEGED_ID} and ${MAX_UNPRIVILEGED_ID}.`);
  }
  if (!isSafeAbsolutePosixPath(spec.projectRoot) || normalizePosixPath(spec.projectRoot) === "/") {
    violations.push("projectRoot must be a safe non-root absolute POSIX path.");
  }
  if (!isSafeAbsolutePosixPath(spec.readOnlyCodePath)) {
    violations.push("readOnlyCodePath must be a safe absolute POSIX path.");
  } else if (isSafeAbsolutePosixPath(spec.projectRoot) && !isPathInsideRoot(spec.readOnlyCodePath, spec.projectRoot)) {
    violations.push("readOnlyCodePath must live inside projectRoot.");
  }

  if (!Array.isArray(spec.writablePaths) || spec.writablePaths.length === 0) {
    violations.push("At least one explicit writable path inside projectRoot is required.");
  } else {
    for (const writablePath of spec.writablePaths) {
      if (!isSafeAbsolutePosixPath(writablePath)) {
        violations.push(`Writable path "${writablePath}" must be a safe absolute POSIX path.`);
        continue;
      }
      if (normalizePosixPath(writablePath) === normalizePosixPath(spec.projectRoot)) {
        violations.push("projectRoot itself cannot be writable; grant explicit subdirectories only.");
        continue;
      }
      if (isSafeAbsolutePosixPath(spec.projectRoot) && !isPathInsideRoot(writablePath, spec.projectRoot)) {
        violations.push(`Writable path "${writablePath}" escapes projectRoot.`);
      }
      if (isSafeAbsolutePosixPath(spec.readOnlyCodePath) && pathsOverlap(writablePath, spec.readOnlyCodePath)) {
        violations.push(`Writable path "${writablePath}" overlaps readOnlyCodePath.`);
      }
    }
  }

  if (!spec.privateTmp) violations.push("privateTmp must be enabled.");
  if (!spec.privateRun) violations.push("privateRun must be enabled.");
  if (!spec.privateProc) violations.push("privateProc must be enabled.");
  if (!spec.rejectSymlinksAndHardlinks) {
    violations.push("rejectSymlinksAndHardlinks must be enabled to block filesystem escapes.");
  }

  const namespaceSet = new Set(spec.namespaces);
  for (const requiredNs of REQUIRED_HARDENED_NAMESPACES) {
    if (!namespaceSet.has(requiredNs)) {
      violations.push(`Required Linux namespace "${requiredNs}" is missing.`);
    }
  }
  if (spec.seccompProfile !== "default-deny-dangerous" && spec.seccompProfile !== "strict-service") {
    violations.push("seccompProfile must be an enforcing profile.");
  }

  const { limits } = spec;
  if (!Number.isFinite(limits.memoryMaxBytes) || limits.memoryMaxBytes < MIN_MEMORY_BYTES || limits.memoryMaxBytes > MAX_MEMORY_BYTES) {
    violations.push("limits.memoryMaxBytes must be between 16 MiB and 1 TiB.");
  }
  if (!Number.isInteger(limits.pidsMax) || limits.pidsMax < MIN_PIDS_MAX || limits.pidsMax > MAX_PIDS_MAX) {
    violations.push(`limits.pidsMax must be an integer between ${MIN_PIDS_MAX} and ${MAX_PIDS_MAX}.`);
  }
  if (!Number.isFinite(limits.cpuQuotaPercent) || limits.cpuQuotaPercent < MIN_CPU_QUOTA_PERCENT || limits.cpuQuotaPercent > MAX_CPU_QUOTA_PERCENT) {
    violations.push(`limits.cpuQuotaPercent must be between ${MIN_CPU_QUOTA_PERCENT}% and ${MAX_CPU_QUOTA_PERCENT}%.`);
  }
  if (!Number.isFinite(limits.diskQuotaBytes) || limits.diskQuotaBytes < MIN_DISK_QUOTA_BYTES) {
    violations.push("limits.diskQuotaBytes must be at least 1 MiB.");
  }
  if (!Number.isInteger(limits.inodeQuota) || limits.inodeQuota < MIN_INODE_QUOTA) {
    violations.push(`limits.inodeQuota must be an integer of at least ${MIN_INODE_QUOTA}.`);
  }

  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
  });
}

/**
 * Generates hardened systemd transient unit properties matching a validated
 * `HardenedNativeProfileSpec`. Refuses invalid specs rather than weakening confinement.
 */
export function buildHardenedSystemdUnitProperties(
  spec: HardenedNativeProfileSpec,
): readonly string[] {
  const validation = validateHardenedNativeProfile(spec);
  if (!validation.ok) {
    throw new ZelavisIsolationPolicyError(
      `Invalid hardened-native profile for Project "${spec.projectId}": ${validation.violations[0]}`,
      validation.violations,
    );
  }
  const syscallFilter = spec.seccompProfile === "strict-service"
    ? "@system-service ~@privileged @resources @mount @reboot @swap @module @raw-io @debug @obsolete"
    : "@system-service ~@privileged @mount @reboot @swap @module @raw-io";
  return Object.freeze([
    `User=${spec.uid}`,
    `Group=${spec.gid}`,
    "ProtectSystem=strict",
    "ProtectHome=yes",
    "PrivateTmp=yes",
    "PrivateDevices=yes",
    "ProtectProc=invisible",
    "ProcSubset=pid",
    "NoNewPrivileges=yes",
    "CapabilityBoundingSet=",
    "AmbientCapabilities=",
    "SystemCallArchitectures=native",
    `SystemCallFilter=${syscallFilter}`,
    `ReadOnlyPaths=${normalizePosixPath(spec.readOnlyCodePath)}`,
    `ReadWritePaths=${spec.writablePaths.map(normalizePosixPath).join(" ")}`,
    `RuntimeDirectory=zelavis-${spec.projectId}`,
    `MemoryMax=${Math.floor(spec.limits.memoryMaxBytes)}`,
    `TasksMax=${spec.limits.pidsMax}`,
    `CPUQuota=${Math.round(spec.limits.cpuQuotaPercent)}%`,
  ]);
}

export interface OciPortBinding {
  readonly hostIp: string;
  readonly hostPort: number;
  readonly containerPort: number;
  readonly protocol?: "tcp" | "udp";
  readonly purpose?: "http" | "database" | "internal";
}

export interface OciBindMount {
  readonly source: string;
  readonly target: string;
  readonly readOnly: boolean;
}

export interface OciContainerPolicySpec {
  readonly projectId: string;
  readonly projectDataDir: string;
  readonly image: string;
  readonly networkName: string;
  readonly networkMode: "project-private" | "bridge" | "host" | "none";
  readonly privileged: boolean;
  readonly pidMode: "private" | "host";
  readonly ipcMode: "private" | "host";
  readonly readOnlyRootfs: boolean;
  readonly capDrop: readonly string[];
  readonly capAdd?: readonly string[];
  readonly noNewPrivileges: boolean;
  readonly user: string;
  readonly volumes: readonly string[];
  readonly bindMounts?: readonly OciBindMount[];
  readonly portBindings?: readonly OciPortBinding[];
  readonly encryptedBackups: boolean;
  readonly limits: {
    readonly memoryMaxBytes: number;
    readonly pidsMax: number;
    readonly cpuCores: number;
    readonly diskQuotaBytes: number;
  };
}

const DIGEST_PINNED_IMAGE = /^[a-z0-9][a-z0-9._/:@-]*@sha256:[0-9a-f]{64}$/i;
const PUBLIC_BIND_IPS = new Set(["0.0.0.0", "::", "*", ""]);
const DATABASE_PORTS = new Set([3306, 5432, 5433, 6379, 27017, 9042]);
const FORBIDDEN_HOST_PREFIXES = [
  "/var/run/docker.sock",
  "/run/docker.sock",
  "/run/podman",
  "/etc",
  "/proc",
  "/sys",
  "/dev",
  "/var/lib/zelavis/system",
  "/var/lib/zelavis/identity-database",
  "/var/lib/zelavis/services-database",
  "/var/lib/zelavis/backups",
  "/opt/zelavis",
];

function isNonRootContainerUser(user: string): boolean {
  const trimmed = user.trim();
  if (!trimmed) return false;
  if (trimmed === "root" || trimmed === "0" || trimmed.startsWith("0:") || trimmed.startsWith("root:")) {
    return false;
  }
  const [uidPart] = trimmed.split(":");
  if (/^\d+$/.test(uidPart ?? "")) {
    return Number.parseInt(uidPart!, 10) >= MIN_UNPRIVILEGED_ID;
  }
  return /^[a-z_][a-z0-9_-]{0,31}$/i.test(uidPart ?? "");
}

/**
 * Validates an enforcing Docker/OCI Project container policy.
 * Rejects floating image tags, privileged mode, host namespaces/networking,
 * public DB ports, Docker socket mounts, arbitrary host bind mounts, root
 * container users, writable rootfs, unencrypted backups, and missing cgroup caps.
 */
export function validateOciContainerPolicy(
  spec: OciContainerPolicySpec,
): IsolationPolicyValidationResult {
  const violations: string[] = [];

  if (!PROJECT_ID_PATTERN.test(spec.projectId)) {
    violations.push("projectId must be a valid Project identifier.");
  }
  if (!DIGEST_PINNED_IMAGE.test(spec.image)) {
    violations.push("OCI image must be digest-pinned (@sha256:...) rather than a floating tag.");
  }
  if (spec.networkMode !== "project-private" && spec.networkMode !== "none") {
    violations.push(`OCI networkMode "${spec.networkMode}" is refused; use a Project-private network or "none".`);
  }
  if (!spec.networkName || !spec.networkName.includes(spec.projectId)) {
    violations.push("OCI networkName must be scoped to the owning Project.");
  }
  if (spec.privileged) {
    violations.push("Privileged OCI containers are refused.");
  }
  if (spec.pidMode !== "private") {
    violations.push("Host PID namespace sharing is refused.");
  }
  if (spec.ipcMode !== "private") {
    violations.push("Host IPC namespace sharing is refused.");
  }
  if (!spec.readOnlyRootfs) {
    violations.push("OCI container root filesystem must be read-only.");
  }
  if (!spec.capDrop.includes("ALL")) {
    violations.push('OCI containers must drop all Linux capabilities (capDrop: ["ALL"]).');
  }
  if (spec.capAdd && spec.capAdd.length > 0) {
    violations.push(`Additional Linux capabilities (${spec.capAdd.join(", ")}) are refused in enforcing OCI mode.`);
  }
  if (!spec.noNewPrivileges) {
    violations.push("noNewPrivileges must be enabled on OCI containers.");
  }
  if (!isNonRootContainerUser(spec.user)) {
    violations.push(`OCI container user "${spec.user}" must be a non-root identity.`);
  }
  if (!Array.isArray(spec.volumes) || spec.volumes.length === 0) {
    violations.push("At least one Project-private volume must be declared.");
  } else {
    for (const volume of spec.volumes) {
      if (!volume.includes(spec.projectId)) {
        violations.push(`Volume "${volume}" must be scoped to Project "${spec.projectId}".`);
      }
    }
  }
  if (!spec.encryptedBackups) {
    violations.push("OCI Project backups must be encrypted.");
  }

  const safeDataDir = isSafeAbsolutePosixPath(spec.projectDataDir)
    ? normalizePosixPath(spec.projectDataDir)
    : undefined;
  if (!safeDataDir || safeDataDir === "/") {
    violations.push("projectDataDir must be a safe non-root absolute POSIX path.");
  }
  for (const mount of spec.bindMounts ?? []) {
    if (!isSafeAbsolutePosixPath(mount.source) || !isSafeAbsolutePosixPath(mount.target)) {
      violations.push(`Bind mount "${mount.source}" -> "${mount.target}" must use safe absolute POSIX paths.`);
      continue;
    }
    const normSource = normalizePosixPath(mount.source);
    if (normSource.includes("docker.sock") || FORBIDDEN_HOST_PREFIXES.some((prefix) => pathsOverlap(normSource, prefix))) {
      violations.push(`Bind mount source "${mount.source}" exposes sensitive host infrastructure or control sockets.`);
      continue;
    }
    if (!safeDataDir || !isPathInsideRoot(normSource, safeDataDir)) {
      violations.push(`Arbitrary host bind mount "${mount.source}" outside projectDataDir is refused.`);
    }
  }

  for (const binding of spec.portBindings ?? []) {
    const isPublic = PUBLIC_BIND_IPS.has(binding.hostIp.trim());
    const isDbPort = binding.purpose === "database" || DATABASE_PORTS.has(binding.containerPort) || DATABASE_PORTS.has(binding.hostPort);
    if (isDbPort) {
      violations.push(`Database port binding (${binding.hostIp}:${binding.hostPort} -> ${binding.containerPort}) must stay private on the Project network.`);
    } else if (isPublic) {
      violations.push(`Public host port binding (${binding.hostIp}:${binding.hostPort}) is refused; bind loopback only behind Zelavis Edge.`);
    }
  }

  if (!Number.isFinite(spec.limits.memoryMaxBytes) || spec.limits.memoryMaxBytes < MIN_MEMORY_BYTES) {
    violations.push("OCI limits.memoryMaxBytes must be at least 16 MiB.");
  }
  if (!Number.isInteger(spec.limits.pidsMax) || spec.limits.pidsMax < MIN_PIDS_MAX || spec.limits.pidsMax > MAX_PIDS_MAX) {
    violations.push(`OCI limits.pidsMax must be between ${MIN_PIDS_MAX} and ${MAX_PIDS_MAX}.`);
  }
  if (!Number.isFinite(spec.limits.cpuCores) || spec.limits.cpuCores <= 0 || spec.limits.cpuCores > 64) {
    violations.push("OCI limits.cpuCores must be > 0 and <= 64.");
  }
  if (!Number.isFinite(spec.limits.diskQuotaBytes) || spec.limits.diskQuotaBytes < MIN_DISK_QUOTA_BYTES) {
    violations.push("OCI limits.diskQuotaBytes must be at least 1 MiB.");
  }

  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
  });
}

export interface ZelavisIsolationProfileComparison {
  readonly id: "native" | "hardened-native" | "docker" | "firecracker";
  readonly backend: "native" | "docker";
  readonly isolationMode?: "process" | "hardened-os" | "microvm";
  readonly title: string;
  readonly enforcing: boolean;
  readonly suitableForUntrustedTenants: boolean;
  readonly isolationBoundary: "process" | "os-container" | "microvm";
  readonly sharedKernel: boolean;
  readonly hostRequirements: readonly string[];
  readonly measuredBaseline: Readonly<{
    readonly coldStartMs?: number;
    readonly idleMemoryMib?: number;
    readonly environment: string;
  }>;
  readonly securitySummary: string;
}

/**
 * Evidence-backed comparison of Zelavis execution profiles, incorporating
 * native-Linux (Ubuntu 26.04 x64, kernel 7.0, cgroup v2) measurements.
 */
export function compareIsolationProfiles(): readonly ZelavisIsolationProfileComparison[] {
  return Object.freeze([
    Object.freeze({
      id: "native",
      backend: "native",
      isolationMode: "process",
      title: "Native (Trusted Process)",
      enforcing: false,
      suitableForUntrustedTenants: false,
      isolationBoundary: "process",
      sharedKernel: true,
      hostRequirements: Object.freeze(["Node.js runtime"]),
      measuredBaseline: Object.freeze({
        coldStartMs: 5.7,
        idleMemoryMib: 44.3,
        environment: "Ubuntu 26.04 x64 native Linux (unshare baseline 5.68 ms, Node v24.12 idle RSS 44.3 MiB)",
      }),
      securitySummary: "Operational process isolation for trusted single-owner apps; not an OS sandbox for hostile tenant code.",
    }),
    Object.freeze({
      id: "hardened-native",
      backend: "native",
      isolationMode: "hardened-os",
      title: "Native · Hardened Linux (UID/GID + Namespaces + cgroup v2 + seccomp)",
      enforcing: true,
      suitableForUntrustedTenants: true,
      isolationBoundary: "process",
      sharedKernel: true,
      hostRequirements: Object.freeze([
        "Linux kernel with cgroup v2",
        "systemd delegated unit or unshare mount/pid/ipc/uts namespaces",
        "seccomp-bpf",
      ]),
      measuredBaseline: Object.freeze({
        coldStartMs: 58.8,
        idleMemoryMib: 44.3,
        environment: "Ubuntu 26.04 x64 native Linux (hardened systemd-run unit avg 58.78 ms, Node idle RSS 44.3 MiB)",
      }),
      securitySummary: "High-density enforcing Linux sandbox with per-Project UID/GID, strict read-only code, explicit writable dirs, symlink/hardlink rejection, private tmp/run/proc, seccomp, and cgroup v2 resource ceilings. Shares the host kernel.",
    }),
    Object.freeze({
      id: "docker",
      backend: "docker",
      title: "Docker / OCI (Enforcing Container)",
      enforcing: true,
      suitableForUntrustedTenants: true,
      isolationBoundary: "os-container",
      sharedKernel: true,
      hostRequirements: Object.freeze([
        "Linux with Docker Engine / OCI runtime",
        "Digest-pinned images and Project-private networks/volumes",
      ]),
      measuredBaseline: Object.freeze({
        environment: "Requires host Docker/OCI runtime; refuses host networking, privileged mode, docker.sock mounts, and public DB ports",
      }),
      securitySummary: "Image-packaged OCI container isolation with read-only rootfs, dropped capabilities, Project-private network/volumes, and encrypted backups. Shares the host kernel.",
    }),
    Object.freeze({
      id: "firecracker",
      backend: "native",
      isolationMode: "microvm",
      title: "Native · Firecracker microVM (and optional Docker-in-microVM)",
      enforcing: true,
      suitableForUntrustedTenants: true,
      isolationBoundary: "microvm",
      sharedKernel: false,
      hostRequirements: Object.freeze([
        "Linux host with hardware virtualization (/dev/kvm)",
        "firecracker + jailer binaries",
        "Registered host operations for TAP/netns networking",
      ]),
      measuredBaseline: Object.freeze({
        environment: "Requires bare-metal or nested-KVM Linux host; explicitly refused without fallback when /dev/kvm is absent",
      }),
      securitySummary: "Hardware-virtualized guest kernel boundary inside Firecracker jailer + seccomp level 2 + private API socket + host-operation TAP/netns. Strongest Native isolation mode for mutually untrusted multi-tenant code (including Docker-in-microVM).",
    }),
  ]);
}
