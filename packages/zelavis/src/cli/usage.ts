import { bodyFlag, required, runTable, type CliTable } from "./command-table.js";

const usage =
  "zelavis usage <record|project|set-quota|dr-drills|record-dr-drill> [project-id] [--month YYYY-MM] [--data JSON] [--url URL] [--token TOKEN] [--json]";

const table: CliTable = {
  name: "usage",
  usage,
  valued: ["--month", "--data"],
  actions: {
    record: {
      run: (input) => input.client.usage.record(bodyFlag(input, "--data", "usage record") as never),
    },
    project: {
      run: (input) =>
        input.client.usage.projectSummary(
          required(input, 0, "A Project id"),
          input.flags.get("--month"),
        ),
    },
    "set-quota": {
      run: (input) =>
        input.client.usage.setQuota(
          required(input, 0, "A Project id"),
          bodyFlag(input, "--data", "usage set-quota") as never,
        ),
    },
    "dr-drills": {
      run: (input) => input.client.usage.drDrills(),
    },
    "record-dr-drill": {
      run: (input) => input.client.usage.recordDrDrill(bodyFlag(input, "--data", "usage record-dr-drill") as never),
    },
  },
};

/** `zelavis usage` — attributable usage metering, quotas, budget alerts, and DR drills. */
export function runUsageCommand(args: readonly string[]): Promise<void> {
  return runTable(table, args);
}
