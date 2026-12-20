import { spawnSync } from "node:child_process";

/**
 * Whether a native engine can actually be loaded here.
 *
 * Asked in a child process rather than by importing. A native module that is
 * installed but not built does not throw — rocksdb aborts the process with
 * `std::bad_alloc` from inside the library — and nothing in JavaScript can
 * catch a process that dies. The child absorbs that, and its exit status is
 * the answer.
 *
 * RocksDB is optional for consumers, but required in the development workspace.
 * A missing or broken binding must fail qualification before tests can skip it.
 */
export const engineAvailable = (specifier) => {
  const probe = spawnSync(
    process.execPath,
    ["-e", `import(${JSON.stringify(specifier)}).then(() => process.exit(0), () => process.exit(1))`],
    { cwd: new URL("../", import.meta.url), stdio: "ignore", timeout: 30_000 },
  );
  if (specifier === "@harperfast/rocksdb-js" && probe.status !== 0) {
    throw new Error(`The database tests require ${specifier}. Import failed with ${probe.error?.message ?? probe.signal ?? probe.status}.`);
  }
  return probe.status === 0;
};
