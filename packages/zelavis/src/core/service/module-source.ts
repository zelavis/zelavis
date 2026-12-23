export interface ServiceModuleSourcePolicy {
  /** Remote HTTPS modules are opt-in. */
  https?: boolean;
  /** Plaintext transport has a separate opt-in. */
  insecureHttp?: boolean;
  data?: boolean;
  filesystem?: boolean;
}

type ModuleSource = "data" | "http" | "https" | "file" | "path" | "package";

export function serviceModuleSource(specifier: string): ModuleSource {
  if (specifier.startsWith("data:")) return "data";
  if (specifier.startsWith("http://")) return "http";
  if (specifier.startsWith("https://")) return "https";
  if (specifier.startsWith("file:")) return "file";
  if (specifier.startsWith("/") || specifier.startsWith("./") || specifier.startsWith("../")) {
    return "path";
  }
  return "package";
}

const sourceRules = {
  data: { setting: "data", label: "data:" },
  http: { setting: "insecureHttp", label: "Plaintext http:" },
  https: { setting: "https", label: "Remote https:" },
  file: { setting: "filesystem", label: "file:" },
  path: { setting: "filesystem", label: "Filesystem path" },
} as const;

/** Bare dependencies and verified host-managed paths are already installed code. */
export function createServiceModuleSourceAuthorizer(
  options: ServiceModuleSourcePolicy | undefined,
  isManaged: (specifier: string, source: "file" | "path") => boolean,
): (specifier: string) => ModuleSource {
  const allowed = {
    data: options?.data ?? false,
    insecureHttp: options?.insecureHttp ?? false,
    https: options?.https ?? false,
    filesystem: options?.filesystem ?? false,
  };
  return (specifier) => {
    const source = serviceModuleSource(specifier);
    if (source === "package") return source;
    const { setting, label } = sourceRules[source];
    if (allowed[setting] || ((source === "file" || source === "path") && isManaged(specifier, source))) {
      return source;
    }
    throw new Error(
      `${label} service module specifiers are disabled. Enable them explicitly with services.sources.${setting} if this host should execute code from that source.`,
    );
  };
}
