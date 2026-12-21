/** Persistent engines available to local databases, images and backups. */
export const STORAGE_ENGINES = ["sqlite", "rocksdb"] as const;
export type EngineName = (typeof STORAGE_ENGINES)[number];
export const isStorageEngine = (value: unknown): value is EngineName =>
  STORAGE_ENGINES.some(name => name === value);
