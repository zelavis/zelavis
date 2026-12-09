import { bodyFlag, required, runTable, type CliInput, type CliTable } from "./command-table.js";

const usage =
  "zelavis planning <issues|create-issue|update-issue|delete-issue|cycles|create-cycle|roadmap|create-milestone> --project ID [issue-id] [--status S] [--priority P] [--cycle ID] [--milestone ID] [--assignee ID] [--label L] [--data JSON] [--url URL] [--token TOKEN] [--json]";

const planning = (input: CliInput) => {
  const project = input.flags.get("--project");
  if (!project) throw new Error(`--project is required. ${usage}`);
  return input.client.planning(project);
};

const table: CliTable = {
  name: "planning",
  usage,
  valued: ["--project", "--status", "--priority", "--cycle", "--milestone", "--assignee", "--label", "--data"],
  actions: {
    issues: {
      run: (input) =>
        planning(input).listIssues({
          ...(input.flags.has("--status") ? { status: input.flags.get("--status") as never } : {}),
          ...(input.flags.has("--priority") ? { priority: input.flags.get("--priority") as never } : {}),
          ...(input.flags.has("--cycle") ? { cycleId: input.flags.get("--cycle")! } : {}),
          ...(input.flags.has("--milestone") ? { milestoneId: input.flags.get("--milestone")! } : {}),
          ...(input.flags.has("--assignee") ? { assigneeId: input.flags.get("--assignee")! } : {}),
          ...(input.flags.has("--label") ? { label: input.flags.get("--label")! } : {}),
        }),
    },
    "create-issue": {
      run: (input) => planning(input).createIssue(bodyFlag(input, "--data", "planning create-issue") as never),
    },
    "update-issue": {
      run: (input) =>
        planning(input).updateIssue(
          required(input, 0, "An issue id"),
          bodyFlag(input, "--data", "planning update-issue") as never,
        ),
    },
    "delete-issue": {
      run: (input) => planning(input).deleteIssue(required(input, 0, "An issue id")),
    },
    cycles: {
      run: (input) => planning(input).listCycles(),
    },
    "create-cycle": {
      run: (input) => planning(input).createCycle(bodyFlag(input, "--data", "planning create-cycle") as never),
    },
    roadmap: {
      run: (input) => planning(input).roadmap(),
    },
    "create-milestone": {
      run: (input) => planning(input).createMilestone(bodyFlag(input, "--data", "planning create-milestone") as never),
    },
  },
};

/** `zelavis planning` — Project-scoped issues, cycles, and roadmap milestones. */
export function runPlanningCommand(args: readonly string[]): Promise<void> {
  return runTable(table, args);
}
