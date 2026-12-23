/**
 * Platform file-storage contracts.
 *
 * Kept free of runtime imports so storage adapters, the bundle store, and the
 * storage subsystem can all depend on the shapes without depending on the
 * Platform composition they are used by.
 */

/**
 * A precondition on a write, checked by the store in the same step as the
 * write. `ifAbsent` creates only where nothing is stored; `ifMatch` replaces
 * only the version whose `etag` the caller read.
 *
 * Leases, fencing and anything published as authoritative rest on these. A
 * store that cannot enforce a condition must refuse the write rather than
 * perform it unconditionally, and `probeFileStorageGuarantees` checks, against
 * the store itself, that it does.
 */
export type ZelavisFileStorageCondition =
  | { readonly ifAbsent: true }
  | { readonly ifMatch: string };

export interface ZelavisFileStoragePutInput {
  path: string;
  body: string | Uint8Array | ArrayBuffer | Blob | ReadableStream<Uint8Array>;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  metadata?: Record<string, string>;
  /** Write only if this holds; a condition that fails writes nothing. */
  condition?: ZelavisFileStorageCondition;
}

export interface ZelavisFileStorageEntry {
  path: string;
  size?: number;
  updatedAt?: Date;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  metadata?: Record<string, string>;
  checksum?: string;
  /** An opaque version of the stored bytes; pass it back as `ifMatch`. */
  etag?: string;
}

export interface ZelavisFileStorageObject extends ZelavisFileStorageEntry {
  body: Uint8Array;
}

export interface ZelavisFileReference {
  kind: "file";
  path: string;
  href: string;
  metadataHref: string;
  size?: number;
  updatedAt?: string;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  metadata?: Record<string, string>;
  checksum?: string;
}

/** The widest coordination boundary an adapter can enforce, not durability. */
export type ZelavisFileStorageScope = "process" | "host" | "distributed";

export interface ZelavisFileStorageCapabilities {
  /** Replace this descriptor when backend configuration/session changes. */
  readonly conditionalCreate: ZelavisFileStorageScope | false;
  readonly conditionalReplace: ZelavisFileStorageScope | false;
}

export interface ZelavisFileStorage {
  readonly capabilities?: ZelavisFileStorageCapabilities;
  get(
    path: string,
  ):
    | Promise<ZelavisFileStorageObject | undefined>
    | ZelavisFileStorageObject
    | undefined;
  put(
    input: ZelavisFileStoragePutInput,
  ):
    | Promise<ZelavisFileStorageEntry>
    | ZelavisFileStorageEntry;
  delete(path: string): Promise<boolean> | boolean;
  list?(
    prefix?: string,
  ): Promise<readonly ZelavisFileStorageEntry[]> | readonly ZelavisFileStorageEntry[];
}

import type {
  ZelavisMediaCdnProvider,
  ZelavisMediaMalwareScanner,
  ZelavisMediaTransformDriver,
} from "./media-processing.js";

export interface ZelavisStorageMediaOptions {
  readonly malwareScanner?: ZelavisMediaMalwareScanner;
  readonly cdn?: ZelavisMediaCdnProvider;
  readonly transformDriver?: ZelavisMediaTransformDriver;
  readonly maxSourceBytes?: number;
  readonly maxDerivativeBytes?: number;
  readonly defaultCompress?: boolean;
}

export interface ZelavisStorageSubsystemOptions {
  storage?: ZelavisFileStorage;
  media?: ZelavisStorageMediaOptions;
}

export type ZelavisStorageOptions =
  | boolean
  | ZelavisStorageSubsystemOptions;
