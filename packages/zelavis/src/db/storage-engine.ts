/** Persistent engines available to local databases, images and backups. */
export const STORAGE_ENGINES = ["sqlite", "rocksdb"] as const;
export type EngineName = (typeof STORAGE_ENGINES)[number];

/** Default local storage engine when no explicit engine is selected. */
export const DEFAULT_STORAGE_ENGINE: EngineName = "sqlite";

/** Default storage engine selected once an App scales shards off its writer Node. */
export const SCALE_OUT_STORAGE_ENGINE: EngineName = "rocksdb";

export const isStorageEngine = (value: unknown): value is EngineName =>
  STORAGE_ENGINES.some(name => name === value);

/** Fabric node capability label advertising support for a storage engine. */
export const storageEngineLabel = (engine: EngineName): string =>
  `zelavis.storage.${engine}`;

/** Extracts the advertised storage engines from a Fabric node's labels. */
export const storageEnginesFromLabels = (
  labels: Readonly<Record<string, string>> | undefined,
): ReadonlyArray<EngineName> => {
  const engines: EngineName[] = [DEFAULT_STORAGE_ENGINE];
  if (!labels) return engines;
  for (const engine of STORAGE_ENGINES) {
    if (engine !== DEFAULT_STORAGE_ENGINE && labels[storageEngineLabel(engine)] === "ready") {
      engines.push(engine);
    }
  }
  return engines;
};
