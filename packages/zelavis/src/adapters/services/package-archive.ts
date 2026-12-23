import { inflateRawSync } from "node:zlib";
import {
  parseServicePackageManifest,
  resolvePackageExportsEntry,
  validatePluginPackageManifest,
  type ZelavisPackageManifest,
} from "../../core/service/manifest.js";
import type { PackageEntry } from "./_package-acquisition.js";

/**
 * Bounds on service package extraction.
 *
 * A ZIP declares its own sizes, so an archive can claim to expand to far more
 * than it occupies. Inflation is synchronous here, which makes an unbounded
 * archive both a memory and an event-loop hazard. Streaming extraction off the
 * event loop is the longer-term fix, tracked in `TODO.md`.
 */
const ZIP_MAX_ENTRIES = 2_000;
const ZIP_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const ZIP_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
/** Highest expanded:compressed ratio accepted for a single entry. */
const ZIP_MAX_COMPRESSION_RATIO = 200;

function readUInt16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUInt32(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

/**
 * ZIP64 stores real sizes and offsets in an extra field; the 32-bit fields hold
 * `0xffffffff` sentinels. This parser reads only the 32-bit fields, so a ZIP64
 * archive would be misread rather than rejected.
 */
function assertNotZip64(value: number, field: string): void {
  if (value === 0xffffffff || value === 0xffff) {
    throw new Error(
      `Service package uses ZIP64 ${field}, which is not supported.`,
    );
  }
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const minimumOffset = Math.max(0, bytes.length - 0xffff - 22);

  for (let offset = bytes.length - 22; offset >= minimumOffset; offset -= 1) {
    if (readUInt32(bytes, offset) === 0x06054b50) {
      return offset;
    }
  }

  throw new Error("Service package is not a valid ZIP archive.");
}

function normalizeZipEntryPath(path: string): string | undefined {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");

  if (
    !normalized ||
    normalized.endsWith("/") ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    normalized.endsWith("/..") ||
    normalized === ".."
  ) {
    return undefined;
  }

  return normalized;
}

function inflateZipEntry(
  bytes: Uint8Array,
  method: number,
  compressedSize: number,
  localHeaderOffset: number,
): Uint8Array {
  if (readUInt32(bytes, localHeaderOffset) !== 0x04034b50) {
    throw new Error("Service package contains an invalid ZIP local header.");
  }

  const fileNameLength = readUInt16(bytes, localHeaderOffset + 26);
  const extraLength = readUInt16(bytes, localHeaderOffset + 28);
  const dataOffset = localHeaderOffset + 30 + fileNameLength + extraLength;
  const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize);

  if (method === 0) {
    if (compressed.length > ZIP_MAX_ENTRY_BYTES) {
      throw new Error(
        `Service package entry exceeds the ${ZIP_MAX_ENTRY_BYTES} byte limit.`,
      );
    }
    return new Uint8Array(compressed);
  }

  if (method === 8) {
    let inflated: Buffer;
    try {
      inflated = inflateRawSync(compressed, {
        maxOutputLength: ZIP_MAX_ENTRY_BYTES,
      });
    } catch (cause) {
      // zlib reports the ceiling as a Buffer allocation failure; say what it
      // actually means so an operator is not left debugging Node internals.
      throw new Error(
        `Service package entry exceeds the ${ZIP_MAX_ENTRY_BYTES} byte expansion limit.`,
        { cause },
      );
    }
    const expanded = new Uint8Array(inflated);
    // A tiny compressed entry that expands enormously is the classic
    // decompression bomb; reject on ratio as well as absolute size.
    if (
      compressed.length > 0 &&
      expanded.length / compressed.length > ZIP_MAX_COMPRESSION_RATIO
    ) {
      throw new Error(
        `Service package entry exceeds the ${ZIP_MAX_COMPRESSION_RATIO}:1 compression ratio limit.`,
      );
    }
    return expanded;
  }

  throw new Error(`Unsupported ZIP compression method ${method}.`);
}

export function readServicePackageZip(bytes: Uint8Array): PackageEntry[] {
  const endOffset = findEndOfCentralDirectory(bytes);
  const entryCount = readUInt16(bytes, endOffset + 10);
  const centralDirectoryOffset = readUInt32(bytes, endOffset + 16);
  const decoder = new TextDecoder();
  if (entryCount > ZIP_MAX_ENTRIES) {
    throw new Error(
      `Service package declares more than ${ZIP_MAX_ENTRIES} entries.`,
    );
  }

  const entries: PackageEntry[] = [];
  const seenPaths = new Set<string>();
  let totalBytes = 0;
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (readUInt32(bytes, offset) !== 0x02014b50) {
      throw new Error("Service package contains an invalid ZIP central directory.");
    }

    const method = readUInt16(bytes, offset + 10);
    const compressedSize = readUInt32(bytes, offset + 20);
    assertNotZip64(compressedSize, "compressed sizes");
    assertNotZip64(readUInt32(bytes, offset + 24), "uncompressed sizes");
    const fileNameLength = readUInt16(bytes, offset + 28);
    const extraLength = readUInt16(bytes, offset + 30);
    const commentLength = readUInt16(bytes, offset + 32);
    const localHeaderOffset = readUInt32(bytes, offset + 42);
    const rawPath = decoder.decode(
      bytes.subarray(offset + 46, offset + 46 + fileNameLength),
    );
    const path = normalizeZipEntryPath(rawPath);

    if (path) {
      // Two entries normalizing to one path would make the extracted result
      // depend on ordering, which is a classic way to smuggle a payload past
      // review of the archive listing.
      if (seenPaths.has(path)) {
        throw new Error(
          `Service package contains a duplicate entry path "${path}".`,
        );
      }
      seenPaths.add(path);

      const body = inflateZipEntry(
        bytes,
        method,
        compressedSize,
        localHeaderOffset,
      );
      totalBytes += body.length;
      if (totalBytes > ZIP_MAX_TOTAL_BYTES) {
        throw new Error(
          `Service package expands beyond the ${ZIP_MAX_TOTAL_BYTES} byte limit.`,
        );
      }

      entries.push({ path, body });
    }

    offset += 46 + fileNameLength + extraLength + commentLength;
  }

  return entries;
}

/**
 * Resolves a service package's ESM entry from its `package.json`.
 *
 * Service and plugin configuration lives in the `package.json` `zelavis`
 * namespace and standard ESM fields, the same as any other npm package.
 *
 * The entry comes from `exports` — the `.` condition, or a bare string — so a
 * package that already works with Node resolution works here unchanged.
 */
export function resolveServicePackageEntry(entries: readonly PackageEntry[]): string {
  const manifestEntry = entries.find((entry) => entry.path === "package.json");

  if (!manifestEntry) {
    throw new Error("Service package must include package.json.");
  }

  let manifest: ZelavisPackageManifest;
  try {
    manifest = parseServicePackageManifest(new TextDecoder().decode(manifestEntry.body));
  } catch {
    throw new Error("Service package package.json is not valid JSON.");
  }

  validatePluginPackageManifest(manifest);

  const entry = resolvePackageExportsEntry(manifest.exports);
  if (!entry) {
    throw new Error(
      'Service package package.json must declare an ESM entry through "exports".',
    );
  }

  const normalized = normalizeZipEntryPath(entry.replace(/^\.\//, ""));
  if (!normalized) {
    throw new Error("Service package must declare a valid entry path.");
  }

  if (!entries.some((candidate) => candidate.path === normalized)) {
    throw new Error(`Service package entry "${normalized}" does not exist.`);
  }

  return normalized;
}
