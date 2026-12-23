import { required, runTable, type CliTable } from "./command-table.js";

const usage = "zelavis isolation <list|detect|minimum|docker|snapshot|restore> [value] [--confirm PROJECT_ID] [--url URL] [--token TOKEN] [--json]";

const table: CliTable = {
  name: "isolation",
  usage,
  valued: ["--confirm"],
  actions: {
    snapshot: { run: input => input.client.isolation.snapshot(required(input, 0, "A Project id")) },
    restore: { run: input => {
      const projectId = required(input, 0, "A Project id");
      const confirm = input.flags.get("--confirm");
      if (confirm !== projectId) throw new Error("Restore replaces local data. Repeat the Project id with --confirm.");
      return input.client.isolation.restore(projectId, confirm);
    } },
    list: { run: (input) => input.client.isolation.list() },
    detect: { run: (input) => input.client.isolation.detect() },
    minimum: { run: input => {
      const minimum = required(input, 0, "An isolation minimum");
      if (minimum !== "auto" && minimum !== "hardened-os" && minimum !== "microvm") throw new Error("Expected auto, hardened-os or microvm.");
      return input.client.isolation.setPolicy({ minimum });
    } },
    docker: { run: input => {
      const value = required(input, 0, "on or off");
      if (value !== "on" && value !== "off") throw new Error("Expected on or off.");
      return input.client.isolation.setPolicy({ docker: value === "on" });
    } },
  },
};

/** `zelavis isolation` — where the Platform may run Projects, through the SDK client. */
export function runIsolationCommand(args: readonly string[]): Promise<void> {
  return runTable(table, args);
}
