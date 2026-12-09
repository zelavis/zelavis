import { bodyFlag, required, runTable, type CliInput, type CliTable } from "./command-table.js";

const usage =
  "zelavis collaboration <heartbeat|presence|document|update-document|comments|add-comment|update-comment|delete-comment|stream> --project ID [comment-id] [--surface ID] [--data JSON] [--url URL] [--token TOKEN] [--json]";

const collaboration = (input: CliInput) => {
  const project = input.flags.get("--project");
  if (!project) throw new Error(`--project is required. ${usage}`);
  return input.client.collaboration(project);
};

const table: CliTable = {
  name: "collaboration",
  usage,
  valued: ["--project", "--surface", "--data"],
  actions: {
    heartbeat: {
      run: (input) => collaboration(input).heartbeat(bodyFlag(input, "--data", "collaboration heartbeat") as never),
    },
    presence: {
      run: (input) => collaboration(input).presence(input.flags.get("--surface")),
    },
    document: {
      run: (input) => {
        const surface = input.flags.get("--surface");
        if (!surface) throw new Error(`--surface is required. ${usage}`);
        return collaboration(input).getDocument(surface);
      },
    },
    "update-document": {
      run: (input) =>
        collaboration(input).updateDocument(bodyFlag(input, "--data", "collaboration update-document") as never),
    },
    comments: {
      run: (input) => collaboration(input).listComments(input.flags.get("--surface")),
    },
    "add-comment": {
      run: (input) => collaboration(input).addComment(bodyFlag(input, "--data", "collaboration add-comment") as never),
    },
    "update-comment": {
      run: (input) =>
        collaboration(input).updateComment(
          required(input, 0, "A comment id"),
          bodyFlag(input, "--data", "collaboration update-comment") as never,
        ),
    },
    "delete-comment": {
      run: (input) => collaboration(input).deleteComment(required(input, 0, "A comment id")),
    },
    stream: {
      run: (input) => collaboration(input).streamSnapshot(),
    },
  },
};

/** `zelavis collaboration` — Project-scoped presence, shared editing, comments, and live streams. */
export function runCollaborationCommand(args: readonly string[]): Promise<void> {
  return runTable(table, args);
}
