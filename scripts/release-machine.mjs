/**
 * Refuses to start release qualification on a machine that cannot finish it. The gates run published releases whose own
 * start limits are short, so a machine that is swapping or slowed on battery fails them after an hour, for no fault of
 * the candidate.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statfsSync } from "node:fs";
import { totalmem } from "node:os";
import { fileURLToPath } from "node:url";

const GIB = 1024 ** 3;

/** What keeps the machine from qualifying a release; empty when nothing does. A value that could not be read is undefined. */
export function machineProblems({ onBattery, availableMemory, freeDisk, dockerMemory }) {
  return [
    ...(onBattery ? ["It runs on battery. Connect the charger."] : []),
    ...(availableMemory !== undefined && availableMemory < 4 * GIB
      ? [`Only ${(availableMemory / GIB).toFixed(1)} GiB of memory is available and the gates need 4. Quit other apps.`] : []),
    ...(freeDisk < 10 * GIB ? [`Only ${(freeDisk / GIB).toFixed(1)} GiB of disk is free and the gates need 10.`] : []),
    ...(dockerMemory === undefined ? ["Docker does not answer. Start it."]
      : dockerMemory < 4_000_000_000 ? [`Docker has ${(dockerMemory / GIB).toFixed(1)} GiB of memory and one guest needs 4.`] : []),
  ];
}

const output = (command, args) => {
  try { return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 }); } catch { return undefined; }
};

function readMachine() {
  const free = /free percentage: (\d+)%/.exec(process.platform === "darwin" ? output("memory_pressure", ["-Q"]) ?? "" : "")?.[1];
  const available = process.platform === "linux" ? /^MemAvailable:\s+(\d+) kB$/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1] : undefined;
  const disk = statfsSync(process.cwd());
  const docker = Number(output("docker", ["info", "--format", "{{.MemTotal}}"]));
  return {
    onBattery: process.platform === "darwin" && /'Battery Power'/.test(output("pmset", ["-g", "batt"]) ?? ""),
    availableMemory: free !== undefined ? totalmem() * Number(free) / 100 : available !== undefined ? Number(available) * 1024 : undefined,
    freeDisk: disk.bavail * disk.bsize,
    dockerMemory: docker > 0 ? docker : undefined,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const machine = readMachine();
  const problems = machineProblems(machine);
  if (problems.length > 0) {
    console.error(`This machine cannot qualify a release now:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`The machine is ready: ${machine.availableMemory === undefined ? "unknown" : (machine.availableMemory / GIB).toFixed(1)} GiB of memory available, ${(machine.freeDisk / GIB).toFixed(0)} GiB of disk free.`);
}
