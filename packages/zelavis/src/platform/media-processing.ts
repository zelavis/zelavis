import { Effect } from "effect";
import { integration, present } from "../core/runtime/effect-boundary.js";
import type { ZelavisFileStorage } from "./storage-types.js";

/**
 * Bounded media processing, opt-in compression, derivative cleanup, and
 * CDN / malware-scan provider contracts.
 *
 * Pure JS + Web APIs only (no native binaries), honoring Zelavis's zero
 * native-dependency constraint while letting hosts plug in isolated image/video
 * transform drivers, malware scanners, and CDN providers.
 */

export const MEDIA_DERIVATIVE_PREFIX = ".zelavis/media-derivatives";
export const DEFAULT_MEDIA_MAX_SOURCE_BYTES = 25 * 1024 * 1024;
export const HARD_MEDIA_MAX_SOURCE_BYTES = 100 * 1024 * 1024;
export const DEFAULT_MEDIA_MAX_DERIVATIVE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MEDIA_MAX_DIMENSION = 4096;
export const DEFAULT_MEDIA_MAX_VARIANTS = 8;

export type ZelavisMediaErrorCode =
  | "invalid_input"
  | "source_not_found"
  | "source_too_large"
  | "derivative_too_large"
  | "malware_detected"
  | "scan_error"
  | "unsupported_media";

export class ZelavisMediaError extends Error {
  readonly code: ZelavisMediaErrorCode;
  readonly detail?: string;

  constructor(code: ZelavisMediaErrorCode, message: string, detail?: string) {
    super(detail ? `${message}: ${detail}` : message);
    this.name = "ZelavisMediaError";
    this.code = code;
    this.detail = detail;
  }
}

export interface ZelavisMediaScanInput {
  readonly path: string;
  readonly contentType?: string;
  readonly bytes: Uint8Array;
}

export interface ZelavisMediaScanResult {
  readonly verdict: "clean" | "infected" | "error";
  readonly scanner: string;
  readonly signature?: string;
  readonly detail?: string;
}

/** Provider contract for scanning uploaded or processed media bytes before persistence. */
export interface ZelavisMediaMalwareScanner {
  readonly name: string;
  scan(input: ZelavisMediaScanInput): Promise<ZelavisMediaScanResult> | ZelavisMediaScanResult;
}

/** Provider contract for CDN URL signing/delivery and cache invalidation. */
export interface ZelavisMediaCdnProvider {
  readonly name: string;
  urlFor(input: {
    readonly path: string;
    readonly variant?: string;
    readonly signed?: boolean;
    readonly ttlSeconds?: number;
  }): Promise<string> | string;
  purge(paths: readonly string[]): Promise<{ readonly purged: number }> | { readonly purged: number };
}

export interface ZelavisMediaTransformOutput {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly width?: number;
  readonly height?: number;
}

/** Optional external transform driver (e.g. an isolated image/video transcoder). */
export interface ZelavisMediaTransformDriver {
  readonly name: string;
  transformImage?(input: {
    readonly bytes: Uint8Array;
    readonly contentType: string;
    readonly width?: number;
    readonly height?: number;
    readonly format?: "png" | "jpeg" | "webp" | "svg";
  }): Promise<ZelavisMediaTransformOutput> | ZelavisMediaTransformOutput;
  extractVideoPreview?(input: {
    readonly bytes: Uint8Array;
    readonly contentType: string;
    readonly atSeconds?: number;
    readonly maxWidth?: number;
  }): Promise<ZelavisMediaTransformOutput> | ZelavisMediaTransformOutput;
}

export type ZelavisMediaKind = "image" | "video" | "other";

export interface ZelavisMediaMetadata {
  readonly kind: ZelavisMediaKind;
  readonly format: string;
  readonly width?: number;
  readonly height?: number;
  readonly byteLength: number;
}

export type ZelavisMediaVariantRequest =
  | {
      readonly name: string;
      readonly kind: "thumbnail" | "resize";
      readonly width: number;
      readonly height?: number;
      readonly format?: "png" | "jpeg" | "webp" | "svg";
      readonly compress?: boolean;
    }
  | {
      readonly name: string;
      readonly kind: "video-preview";
      readonly width: number;
      readonly atSeconds?: number;
      readonly compress?: boolean;
    };

export interface ZelavisMediaJobInput {
  readonly sourcePath: string;
  readonly variants: readonly ZelavisMediaVariantRequest[];
  /** Opt-in gzip compression when it reduces derivative size. */
  readonly compress?: boolean;
  /** Request signed CDN delivery URLs when a CDN provider is configured. */
  readonly signCdnUrls?: boolean;
  readonly cdnTtlSeconds?: number;
}

export interface ZelavisMediaDerivativeRecord {
  readonly name: string;
  readonly kind: "thumbnail" | "resize" | "video-preview";
  readonly path: string;
  readonly sourcePath: string;
  readonly contentType: string;
  readonly contentEncoding?: "gzip";
  readonly width?: number;
  readonly height?: number;
  readonly byteLength: number;
  readonly originalByteLength: number;
  readonly compressed: boolean;
  readonly checksum: string;
  readonly cdnUrl?: string;
  readonly createdAt: string;
}

export interface ZelavisMediaJobResult {
  readonly sourcePath: string;
  readonly sourceChecksum: string;
  readonly metadata: ZelavisMediaMetadata;
  readonly scan?: ZelavisMediaScanResult;
  readonly derivatives: readonly ZelavisMediaDerivativeRecord[];
}

export interface ZelavisMediaCleanupResult {
  readonly sourcePath: string;
  readonly deleted: number;
  readonly cdnPurged: number;
}

export interface CreateZelavisMediaProcessorOptions {
  readonly storage: ZelavisFileStorage;
  readonly maxSourceBytes?: number;
  readonly maxDerivativeBytes?: number;
  readonly maxDimension?: number;
  readonly maxVariantsPerJob?: number;
  readonly defaultCompress?: boolean;
  readonly scanner?: ZelavisMediaMalwareScanner;
  readonly cdn?: ZelavisMediaCdnProvider;
  readonly driver?: ZelavisMediaTransformDriver;
  readonly now?: () => Date;
}

export interface ZelavisMediaProcessor {
  process(input: ZelavisMediaJobInput): Promise<ZelavisMediaJobResult>;
  listDerivatives(sourcePath: string): Promise<readonly ZelavisMediaDerivativeRecord[]>;
  cleanupDerivatives(sourcePath: string): Promise<ZelavisMediaCleanupResult>;
  scanBytes(input: ZelavisMediaScanInput): Promise<ZelavisMediaScanResult>;
}

const VARIANT_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function normalizeSourcePath(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("..") || trimmed.startsWith(`${MEDIA_DERIVATIVE_PREFIX}/`)) {
    throw new ZelavisMediaError("invalid_input", `Invalid media source path "${raw}".`);
  }
  return trimmed;
}

function sha256Hex(bytes: Uint8Array) {
  return integration(() => crypto.subtle.digest("SHA-256", bytes as BufferSource)).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );
}

function sha256Text(text: string) {
  return sha256Hex(new TextEncoder().encode(text));
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

/**
 * Pure-JS bounded header inspection for PNG, JPEG, GIF, WebP, SVG, MP4, and WebM.
 */
export function inspectMediaMetadata(bytes: Uint8Array, contentType?: string): ZelavisMediaMetadata {
  const lowerType = (contentType ?? "").split(";", 1)[0]!.trim().toLowerCase();

  // PNG: 8-byte signature + IHDR chunk at offset 16 (width) and 20 (height)
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return {
      kind: "image",
      format: "png",
      width: readUint32BE(bytes, 16),
      height: readUint32BE(bytes, 20),
      byteLength: bytes.byteLength,
    };
  }

  // GIF87a / GIF89a
  if (
    bytes.byteLength >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46
  ) {
    return {
      kind: "image",
      format: "gif",
      width: readUint16LE(bytes, 6),
      height: readUint16LE(bytes, 8),
      byteLength: bytes.byteLength,
    };
  }

  // JPEG: scan SOF markers bounded to first 64 KiB
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const scanLimit = Math.min(bytes.byteLength - 9, 65_536);
    let offset = 2;
    while (offset < scanLimit) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1]!;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return {
          kind: "image",
          format: "jpeg",
          height: readUint16BE(bytes, offset + 5),
          width: readUint16BE(bytes, offset + 7),
          byteLength: bytes.byteLength,
        };
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const segmentLength = readUint16BE(bytes, offset + 2);
      if (segmentLength < 2) break;
      offset += 2 + segmentLength;
    }
    return { kind: "image", format: "jpeg", byteLength: bytes.byteLength };
  }

  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return { kind: "image", format: "webp", width, height, byteLength: bytes.byteLength };
    }
    return { kind: "image", format: "webp", byteLength: bytes.byteLength };
  }

  // SVG (bounded prefix check)
  if (lowerType === "image/svg+xml" || bytes[0] === 0x3c) {
    const sample = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.byteLength, 2048)));
    if (sample.includes("<svg")) {
      const widthMatch = /\bwidth=["'](\d+(?:\.\d+)?)/.exec(sample);
      const heightMatch = /\bheight=["'](\d+(?:\.\d+)?)/.exec(sample);
      const viewBoxMatch = /\bviewBox=["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/.exec(sample);
      const width = widthMatch ? Math.round(Number(widthMatch[1])) : viewBoxMatch ? Math.round(Number(viewBoxMatch[1])) : undefined;
      const height = heightMatch ? Math.round(Number(heightMatch[1])) : viewBoxMatch ? Math.round(Number(viewBoxMatch[2])) : undefined;
      return {
        kind: "image",
        format: "svg",
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        byteLength: bytes.byteLength,
      };
    }
  }

  // MP4 (ISO BMFF ftyp box)
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return { kind: "video", format: "mp4", byteLength: bytes.byteLength };
  }

  // WebM / EBML
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return { kind: "video", format: "webm", byteLength: bytes.byteLength };
  }

  if (lowerType.startsWith("image/")) {
    return { kind: "image", format: lowerType.slice(6) || "unknown", byteLength: bytes.byteLength };
  }
  if (lowerType.startsWith("video/")) {
    return { kind: "video", format: lowerType.slice(6) || "unknown", byteLength: bytes.byteLength };
  }
  return { kind: "other", format: lowerType || "application/octet-stream", byteLength: bytes.byteLength };
}

/**
 * Runtime-neutral gzip compression using Web `CompressionStream`.
 * Returns the original bytes unchanged if compression does not reduce size.
 */
export function compressMediaBytes(
  bytes: Uint8Array,
): Promise<{ readonly bytes: Uint8Array; readonly compressed: boolean }> {
  return present(Effect.gen(function* () {
    if (typeof CompressionStream === "undefined" || bytes.byteLength < 64) {
      return { bytes, compressed: false };
    }
    const compressed = yield* integration(() => {
      const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
      return new Response(stream).arrayBuffer().then((buf) => new Uint8Array(buf));
    });
    if (compressed.byteLength < bytes.byteLength) {
      return { bytes: compressed, compressed: true };
    }
    return { bytes, compressed: false };
  }));
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function computeTargetDimensions(
  source: ZelavisMediaMetadata,
  requestedWidth: number,
  requestedHeight?: number,
): { readonly width: number; readonly height: number } {
  const width = Math.max(1, Math.round(requestedWidth));
  if (requestedHeight !== undefined) {
    return { width, height: Math.max(1, Math.round(requestedHeight)) };
  }
  if (source.width && source.height && source.width > 0 && source.height > 0) {
    return { width, height: Math.max(1, Math.round((width * source.height) / source.width)) };
  }
  return { width, height: Math.max(1, Math.round((width * 9) / 16)) };
}

function synthesizeBoundedSvgDerivative(
  metadata: ZelavisMediaMetadata,
  variant: ZelavisMediaVariantRequest,
  sourceChecksum: string,
): ZelavisMediaTransformOutput {
  const dims = computeTargetDimensions(
    metadata,
    variant.width,
    variant.kind === "video-preview" ? undefined : variant.height,
  );
  const label = variant.kind === "video-preview"
    ? `VIDEO PREVIEW ${metadata.format.toUpperCase()}${variant.atSeconds !== undefined ? ` @ ${variant.atSeconds}s` : ""}`
    : `${variant.kind.toUpperCase()} ${metadata.format.toUpperCase()} ${dims.width}x${dims.height}`;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${dims.width}" height="${dims.height}" viewBox="0 0 ${dims.width} ${dims.height}" role="img" aria-label="${escapeXml(label)}">`,
    `<rect width="100%" height="100%" fill="#18181b"/>`,
    `<text x="50%" y="48%" fill="#f4f4f5" font-family="sans-serif" font-size="14" text-anchor="middle">${escapeXml(label)}</text>`,
    `<text x="50%" y="62%" fill="#a1a1aa" font-family="monospace" font-size="11" text-anchor="middle">${escapeXml(sourceChecksum.slice(0, 12))}</text>`,
    `</svg>`,
  ].join("");
  return {
    bytes: new TextEncoder().encode(svg),
    contentType: "image/svg+xml",
    width: dims.width,
    height: dims.height,
  };
}

function parseManifest(raw: Uint8Array): readonly ZelavisMediaDerivativeRecord[] {
  const text = new TextDecoder().decode(raw);
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { derivatives?: unknown }).derivatives)) {
    return [];
  }
  return ((parsed as { derivatives: unknown[] }).derivatives).filter(
    (entry): entry is ZelavisMediaDerivativeRecord =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as { path?: unknown }).path === "string" &&
      typeof (entry as { name?: unknown }).name === "string",
  );
}

export function createZelavisMediaProcessor(
  options: CreateZelavisMediaProcessorOptions,
): ZelavisMediaProcessor {
  const { storage, scanner, cdn, driver } = options;
  const maxSourceBytes = Math.min(
    HARD_MEDIA_MAX_SOURCE_BYTES,
    Math.max(1024, options.maxSourceBytes ?? DEFAULT_MEDIA_MAX_SOURCE_BYTES),
  );
  const maxDerivativeBytes = Math.max(1024, options.maxDerivativeBytes ?? DEFAULT_MEDIA_MAX_DERIVATIVE_BYTES);
  const maxDimension = Math.max(16, options.maxDimension ?? DEFAULT_MEDIA_MAX_DIMENSION);
  const maxVariantsPerJob = Math.max(1, options.maxVariantsPerJob ?? DEFAULT_MEDIA_MAX_VARIANTS);
  const defaultCompress = options.defaultCompress ?? false;
  const now = options.now ?? (() => new Date());

  const manifestPathFor = (sourcePath: string) =>
    sha256Text(sourcePath).pipe(
      Effect.map((hash) => `${MEDIA_DERIVATIVE_PREFIX}/${hash}/manifest.json`),
    );

  const readManifest = (sourcePath: string) =>
    Effect.gen(function* () {
      const mPath = yield* manifestPathFor(sourcePath);
      const entry = yield* integration(() => storage.get(mPath));
      if (!entry) return { manifestPath: mPath, derivatives: [] as readonly ZelavisMediaDerivativeRecord[] };
      const parsed = yield* Effect.try({
        try: () => parseManifest(entry.body),
        catch: () => [] as readonly ZelavisMediaDerivativeRecord[],
      }).pipe(Effect.orElseSucceed(() => [] as readonly ZelavisMediaDerivativeRecord[]));
      return { manifestPath: mPath, derivatives: parsed };
    });

  return {
    scanBytes(input) {
      return present(Effect.gen(function* () {
        if (!scanner) {
          return { verdict: "clean" as const, scanner: "none" };
        }
        return yield* integration(() => scanner.scan(input));
      }));
    },

    process(input) {
      return present(Effect.gen(function* () {
        const sourcePath = normalizeSourcePath(input.sourcePath);
        if (!Array.isArray(input.variants) || input.variants.length === 0) {
          throw new ZelavisMediaError("invalid_input", "At least one media variant is required.");
        }
        if (input.variants.length > maxVariantsPerJob) {
          throw new ZelavisMediaError("invalid_input", `At most ${maxVariantsPerJob} variants may be processed per job.`);
        }
        const seenNames = new Set<string>();
        for (const variant of input.variants) {
          if (!VARIANT_NAME_PATTERN.test(variant.name) || seenNames.has(variant.name)) {
            throw new ZelavisMediaError("invalid_input", `Invalid or duplicate variant name "${variant.name}".`);
          }
          seenNames.add(variant.name);
          if (!Number.isInteger(variant.width) || variant.width < 1 || variant.width > maxDimension) {
            throw new ZelavisMediaError("invalid_input", `Variant "${variant.name}" width must be 1..${maxDimension}.`);
          }
          if (
            variant.kind !== "video-preview" &&
            variant.height !== undefined &&
            (!Number.isInteger(variant.height) || variant.height < 1 || variant.height > maxDimension)
          ) {
            throw new ZelavisMediaError("invalid_input", `Variant "${variant.name}" height must be 1..${maxDimension}.`);
          }
        }

        const source = yield* integration(() => storage.get(sourcePath));
        if (!source) {
          throw new ZelavisMediaError("source_not_found", `Media source "${sourcePath}" was not found.`);
        }
        if (source.body.byteLength > maxSourceBytes) {
          throw new ZelavisMediaError(
            "source_too_large",
            `Media source exceeds maximum allowed size (${maxSourceBytes} bytes).`,
          );
        }

        let scan: ZelavisMediaScanResult | undefined;
        if (scanner) {
          scan = yield* integration(() =>
            scanner.scan({ path: sourcePath, contentType: source.contentType, bytes: source.body }),
          );
          if (scan.verdict === "infected") {
            throw new ZelavisMediaError(
              "malware_detected",
              `Media "${sourcePath}" failed malware scan (${scan.scanner})`,
              scan.signature ?? scan.detail,
            );
          }
          if (scan.verdict === "error") {
            throw new ZelavisMediaError(
              "scan_error",
              `Malware scanner "${scan.scanner}" could not verify "${sourcePath}"`,
              scan.detail,
            );
          }
        }

        const metadata = inspectMediaMetadata(source.body, source.contentType);
        const sourceChecksum = yield* sha256Hex(source.body);
        const sourceKeyHash = yield* sha256Text(sourcePath);
        const createdAt = now().toISOString();
        const derivatives: ZelavisMediaDerivativeRecord[] = [];

        for (const variant of input.variants) {
          if (variant.kind === "video-preview" && metadata.kind !== "video") {
            throw new ZelavisMediaError("unsupported_media", `Variant "${variant.name}" requires a video source.`);
          }
          if (variant.kind !== "video-preview" && metadata.kind !== "image") {
            throw new ZelavisMediaError("unsupported_media", `Variant "${variant.name}" requires an image source.`);
          }

          let transformed: ZelavisMediaTransformOutput;
          if (variant.kind === "video-preview" && driver?.extractVideoPreview) {
            transformed = yield* integration(() =>
              driver.extractVideoPreview!({
                bytes: source.body,
                contentType: source.contentType ?? `video/${metadata.format}`,
                atSeconds: variant.atSeconds,
                maxWidth: variant.width,
              }),
            );
          } else if (variant.kind !== "video-preview" && driver?.transformImage) {
            transformed = yield* integration(() =>
              driver.transformImage!({
                bytes: source.body,
                contentType: source.contentType ?? `image/${metadata.format}`,
                width: variant.width,
                height: variant.height,
                format: variant.format,
              }),
            );
          } else {
            transformed = synthesizeBoundedSvgDerivative(metadata, variant, sourceChecksum);
          }

          if (transformed.bytes.byteLength > maxDerivativeBytes) {
            throw new ZelavisMediaError(
              "derivative_too_large",
              `Derivative "${variant.name}" exceeds maximum size (${maxDerivativeBytes} bytes).`,
            );
          }

          const shouldCompress = variant.compress ?? input.compress ?? defaultCompress;
          const payload = shouldCompress
            ? yield* integration(() => compressMediaBytes(transformed.bytes))
            : { bytes: transformed.bytes, compressed: false };
          const checksum = yield* sha256Hex(payload.bytes);
          const derivativePath = `${MEDIA_DERIVATIVE_PREFIX}/${sourceKeyHash}/${variant.name}`;

          yield* integration(() =>
            storage.put({
              path: derivativePath,
              body: payload.bytes,
              contentType: transformed.contentType,
              cacheControl: "public, max-age=31536000, immutable",
              metadata: {
                "media-source-path": sourcePath,
                "media-source-checksum": sourceChecksum,
                "media-variant": variant.name,
                "media-kind": variant.kind,
                ...(payload.compressed ? { "content-encoding": "gzip" } : {}),
              },
            }),
          );

          const cdnUrl = cdn
            ? yield* integration(() =>
                cdn.urlFor({
                  path: derivativePath,
                  variant: variant.name,
                  signed: input.signCdnUrls,
                  ttlSeconds: input.cdnTtlSeconds,
                }),
              )
            : undefined;

          derivatives.push({
            name: variant.name,
            kind: variant.kind,
            path: derivativePath,
            sourcePath,
            contentType: transformed.contentType,
            ...(payload.compressed ? { contentEncoding: "gzip" as const } : {}),
            ...(transformed.width !== undefined ? { width: transformed.width } : {}),
            ...(transformed.height !== undefined ? { height: transformed.height } : {}),
            byteLength: payload.bytes.byteLength,
            originalByteLength: transformed.bytes.byteLength,
            compressed: payload.compressed,
            checksum,
            ...(cdnUrl ? { cdnUrl } : {}),
            createdAt,
          });
        }

        // Merge with any previously generated variants for this sourcePath and write manifest
        const existing = yield* readManifest(sourcePath);
        const merged = new Map<string, ZelavisMediaDerivativeRecord>();
        for (const item of existing.derivatives) merged.set(item.name, item);
        for (const item of derivatives) merged.set(item.name, item);

        const manifestBody = new TextEncoder().encode(
          JSON.stringify({ schemaVersion: 1, sourcePath, updatedAt: createdAt, derivatives: [...merged.values()] }),
        );
        yield* integration(() =>
          storage.put({
            path: existing.manifestPath,
            body: manifestBody,
            contentType: "application/json",
          }),
        );

        return {
          sourcePath,
          sourceChecksum,
          metadata,
          ...(scan ? { scan } : {}),
          derivatives,
        };
      }));
    },

    listDerivatives(sourcePath) {
      return present(Effect.gen(function* () {
        const normalized = normalizeSourcePath(sourcePath);
        const existing = yield* readManifest(normalized);
        return existing.derivatives;
      }));
    },

    cleanupDerivatives(sourcePath) {
      return present(Effect.gen(function* () {
        const normalized = normalizeSourcePath(sourcePath);
        const existing = yield* readManifest(normalized);
        let deleted = 0;
        const purgedPaths: string[] = [];
        for (const item of existing.derivatives) {
          const removed = yield* integration(() => storage.delete(item.path));
          if (removed) {
            deleted += 1;
            purgedPaths.push(item.path);
          }
        }
        yield* integration(() => storage.delete(existing.manifestPath));
        let cdnPurged = 0;
        if (cdn && purgedPaths.length > 0) {
          const purgeResult = yield* integration(() => cdn.purge(purgedPaths));
          cdnPurged = purgeResult.purged;
        }
        return { sourcePath: normalized, deleted, cdnPurged };
      }));
    },
  };
}
