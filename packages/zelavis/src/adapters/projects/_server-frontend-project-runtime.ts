import { IntegrationFailure, unwrapFailure } from "../../core/runtime/effect-boundary.js";
import type { TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { defineEffectProjectRuntime } from "../project-runtime.js";
import { Cause, Effect } from "effect";
import { evaluate, integration, type EffectOperations } from "../../core/runtime/effect-boundary.js";
import { isString, objectFields, parseJson } from "../../core/json-validation.js";
/**
 * Runs a `server` frontend as a Project-owned runtime.
 *
 * A server frontend is an application that brings its own HTTP server — Next,
 * Nuxt, SvelteKit, or anything else that binds a port. It needs a process, a
 * data directory, a lifecycle, logs, and a routed target, which is what a
 * Project already is, so it reuses the Project runtime contract rather than
 * introducing a second supervisor.
 *
 * Readiness is a port check, not a protocol handshake. The official Zelavis
 * runner emits a JSON readiness event on stdout, but an arbitrary frontend
 * knows nothing about Zelavis, so the only portable signal is that the port it
 * was told to bind starts accepting connections.
 *
 * Behind an Agent that outlives the Platform, a frontend keeps serving through
 * a Platform restart or update and is taken back afterwards (`adopt`).
 */
import { connect, createServer } from "node:net";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import type { ZelavisProjectRecipeLock, ZelavisProjectDescriptor, ZelavisProjectLogEntry, ZelavisProjectRuntimeDriver, ZelavisProjectRuntimeSnapshot, } from "../../project.js";
import { ZelavisProjectRuntimeError } from "../../project.js";
import type { ZelavisProjectDriverCapabilities } from "../../core/workload/index.js";
import { MAX_CHILD_LOG_MESSAGE_BYTES } from "./_node-project-runtime.js";
import { projectProcessEnvironment } from "./_project-process-environment.js";
import { createLocalAgentProcessRunner } from "../agent/_agent-process-runner.js";
import type { ZelavisAgentProcess, ZelavisAgentProcessExit, ZelavisAgentProcessRunner, } from "../../core/agent/process-command.js";
import { readFrontendManifest, type ZelavisServerFrontendManifest, } from "../../core/service/frontend.js";
import type { ZelavisPackageManifest } from "../../core/service/manifest.js";

const effectSleep = (milliseconds: number) => Effect.sleep(milliseconds);
const DEFAULT_PORT_ENV = "PORT";
const DEFAULT_STARTUP_TIMEOUT_MS = 30000;
const READINESS_POLL_INTERVAL_MS = 100;
const LOG_LIMIT = 200;
export interface ServerFrontendProjectRuntimeOptions {
    /** Root directory holding one subdirectory per Project. */
    readonly directory: string;
    /**
     * Resolves the installed package directory for a frontend specifier.
     *
     * Acquisition — npm, `npx create`, an uploaded archive, a Git source — is a
     * separate concern with its own trust policy. This driver only runs what is
     * already on disk.
     */
    readonly resolveFrontendDirectory: (project: Readonly<ZelavisProjectDescriptor>, recipe: ZelavisProjectRecipeLock) => Promise<string>;
    readonly startupTimeoutMs?: number;
    /**
     * Agent that executes the frontend's process.
     *
     * Defaults to the local runner. The driver issues the same command whichever
     * Agent runs it.
     */
    readonly agent?: ZelavisAgentProcessRunner;
}
interface FrontendProcess {
    process?: ZelavisAgentProcess;
    snapshot: ZelavisProjectRuntimeSnapshot;
    logs: ZelavisProjectLogEntry[];
    stopping: boolean;
}
interface PreparedFrontend {
    readonly directory: string;
    readonly start: readonly string[];
    readonly portEnv: string;
}
/** Which process serves a frontend and where: the Agent hands a process back without its environment, so without its port. */
interface ServedFrontend {
    readonly processId: string;
    readonly port: number;
    readonly startedAt: string;
}
const isServedFrontend = objectFields<ServedFrontend>({ processId: isString, startedAt: isString,
    port: (value): value is number => Number.isInteger(value) && Number(value) > 0 && Number(value) < 65536 });
const capabilitiesOf = (agent: ZelavisAgentProcessRunner): ZelavisProjectDriverCapabilities => Object.freeze({
    independentRuntimeVersion: true,
    movable: false,
    liveMigration: false,
    // A frontend runs as an ordinary child process. This is operational
    // isolation, not a security sandbox.
    secureIsolation: false,
    resourceLimits: false,
    persistentFilesystem: true,
    statelessRuntimeReplicas: false,
    managedStorage: false,
    managedDatabase: false,
    databaseReplication: false,
    tenantPlacement: false,
    databaseSharding: false,
    runtimeOwnership: "platform-process",
    survivesControlPlaneRestart: agent.survivesControlPlaneRestart === true && typeof agent.attach === "function",
    description: "Runs a server frontend as a child process owned by the Project it serves.",
});
/**
 * An installation carries its own Node and needs none on the host, so `node`,
 * `npm` and `npx` in a frontend's start command must still be found. The host's
 * own tools come first. Read at every start: an update moves the private Node.
 */
function frontendProcessEnvironment(): Record<string, string> {
    const environment = projectProcessEnvironment();
    const directories = (environment.PATH ?? ["/usr/bin", "/bin"].join(delimiter)).split(delimiter);
    const platformNode = dirname(process.execPath);
    if (!directories.includes(platformNode)) directories.push(platformNode);
    return { ...environment, PATH: directories.join(delimiter) };
}

const allocatePort = () => Effect.callback<number, TaggedFailure>(resume => {
    const server = createServer();
    server.once("error", error => resume(Effect.fail(new IntegrationFailure(error))));
    server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
            resume(Effect.fail(new IntegrationFailure(new Error("Could not allocate a port for the frontend."))));
            return;
        }
        server.close(error => resume(error ? Effect.fail(new IntegrationFailure(error)) : Effect.succeed(address.port)));
    });
    return Effect.sync(() => { if (server.listening) server.close(); });
});

const portAccepts = (port: number) => Effect.callback<boolean>(resume => {
    const socket = connect({ host: "127.0.0.1", port });
    const settle = (accepted: boolean) => { socket.destroy(); resume(Effect.succeed(accepted)); };
    socket.setTimeout(READINESS_POLL_INTERVAL_MS, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
    return Effect.sync(() => socket.destroy());
});

export function createServerFrontendProjectRuntime(options: ServerFrontendProjectRuntimeOptions): ZelavisProjectRuntimeDriver {
    const root = resolve(options.directory);
    const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    const processes = new Map<string, FrontendProcess>();
    const agent = options.agent ??
        createLocalAgentProcessRunner({
            stateDirectory: join(root, ".agent-processes"),
        });
    const capabilities = capabilitiesOf(agent);
    const prepared = new Map<string, PreparedFrontend>();
    const projectDirectory = (projectId: string) => join(root, projectId);
    function appendLog(state: FrontendProcess, stream: ZelavisProjectLogEntry["stream"], message: string): void {
        const trimmed = message.trimEnd();
        if (!trimmed)
            return;
        const normalized = trimmed.length > MAX_CHILD_LOG_MESSAGE_BYTES
            ? `${trimmed.slice(0, MAX_CHILD_LOG_MESSAGE_BYTES)}… (truncated ${trimmed.length - MAX_CHILD_LOG_MESSAGE_BYTES} bytes)`
            : trimmed;
        state.logs.push({
            timestamp: new Date().toISOString(),
            stream,
            message: normalized,
        });
        if (state.logs.length > LOG_LIMIT)
            state.logs.splice(0, state.logs.length - LOG_LIMIT);
    }
    const readPrepared = Effect.fn("FrontendProjects.readPrepared")(function* (projectId: string): Effect.fn.Return<PreparedFrontend, TaggedFailure> {
        const cached = prepared.get(projectId);
        if (cached)
            return cached;
        // Survives a Platform restart: the resolved command lives beside the
        // Project rather than only in memory.
        const raw = yield* Effect.catch(integration(() => readFile(join(projectDirectory(projectId), "frontend.json"), "utf8")), Effect.fn("FrontendProjects.recover")(function* () { return undefined; }));
        if (!raw) {
            return yield* Effect.fail(new ZelavisProjectRuntimeError(`Frontend "${projectId}" has not been prepared.`));
        }
        const value = (yield* evaluate(() => JSON.parse(raw))) as PreparedFrontend;
        prepared.set(projectId, value);
        return value;
    });
    const servedFile = (projectId: string) => join(projectDirectory(projectId), "frontend-process.json");
    const writeServed = Effect.fn("FrontendProjects.writeServed")(function* (projectId: string, served: ServedFrontend) {
        const file = servedFile(projectId);
        yield* integration(() => writeFile(`${file}.next`, `${JSON.stringify(served)}\n`, { encoding: "utf8", mode: 0o600 }));
        yield* integration(() => rename(`${file}.next`, file));
    });
    /** The record is a hint: without a readable one, a process found running is stopped and started afresh. */
    const readServed = (projectId: string) => integration(() => readFile(servedFile(projectId), "utf8")).pipe(
        Effect.flatMap(raw => evaluate(() => parseJson(raw, isServedFrontend, "Frontend process record"))),
        Effect.orElseSucceed(() => undefined),
    );
    /** A frontend that ended by itself must not look like one that serves: the Platform starts what is not running. */
    function recordExit(state: FrontendProcess, exit: ZelavisAgentProcessExit): void {
        const stoppedAt = new Date().toISOString();
        if (state.stopping || exit.requested) {
            state.snapshot = { status: "stopped", stoppedAt };
            return;
        }
        const output = state.logs.filter((entry) => entry.stream === "stderr").slice(-5).map((entry) => entry.message).join("\n");
        const error = `Frontend exited unexpectedly (${exit.reason ?? `code ${exit.code}, signal ${exit.signal}`}).${output ? `\n${output}` : ""}`;
        state.snapshot = { status: "failed", stoppedAt, error };
        appendLog(state, "system", error);
    }
    /**
     * Takes back the process the Agent kept running for a frontend while the Platform was away. One that is not the
     * recorded process, no longer runs the prepared command or does not answer is stopped: nothing else would ever
     * stop it, and the next start would run beside it.
     */
    const adoptFrontend = Effect.fn("FrontendProjects.adoptFrontend")(function* (projectId: string): Effect.fn.Return<void, TaggedFailure> {
        if (!agent.attach || processes.get(projectId)?.process?.running) return;
        const attached = (yield* integration(() => agent.attach!(projectId))).filter(entry => entry.process.running);
        if (attached.length === 0) return;
        const plan = yield* readPrepared(projectId).pipe(Effect.orElseSucceed(() => undefined));
        const served = yield* readServed(projectId);
        for (const { process: child, command, replay } of attached) {
            const current = plan !== undefined && served !== undefined && child.id === served.processId && child.listen !== undefined &&
                !processes.get(projectId)?.process?.running && command.cwd === plan.directory &&
                JSON.stringify([command.executable, ...(command.args ?? [])]) === JSON.stringify(plan.start) && (yield* portAccepts(served.port));
            if (!current) {
                yield* integration(() => child.stop());
                continue;
            }
            const url = `http://127.0.0.1:${served.port}`;
            const state: FrontendProcess = { process: child, logs: [], snapshot: { status: "running", url, startedAt: served.startedAt }, stopping: false };
            processes.set(projectId, state);
            for (const { stream, line } of replay) appendLog(state, stream, line);
            appendLog(state, "system", `Re-attached to the running frontend at ${url}.`);
            child.listen!(({ stream, line }) => appendLog(state, stream, line));
            void child.exit.then(exit => recordExit(state, exit));
        }
    });
    function stoppedSnapshot(state?: FrontendProcess): ZelavisProjectRuntimeSnapshot {
        return {
            status: "stopped",
            stoppedAt: new Date().toISOString(),
            ...(state?.snapshot.error ? { error: state.snapshot.error } : {}),
        };
    }
    const driver: EffectOperations<ZelavisProjectRuntimeDriver> = {
        name: "server-frontend",
        runtimeKinds: Object.freeze(["native" as const]),
        defaultRuntimeKind: "native",
        capabilities: () => capabilities,
        prepare: Effect.fn("FrontendProjects.prepare")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepare"]>>[0], recipe: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepare"]>>[1]) {
            if (!recipe) return yield* Effect.fail(new ZelavisProjectRuntimeError("Server frontends require a recipe lock."));
            const directory = projectDirectory(project.id);
            yield* integration(() => mkdir(directory, { recursive: true, mode: 0o700 }));
            const packageDirectory = yield* integration(() => options.resolveFrontendDirectory(project, recipe));
            const manifestRaw = yield* Effect.catch(integration(() => readFile(join(packageDirectory, "package.json"), "utf8")), Effect.fn("FrontendProjects.recover")(function* () { return undefined; }));
            if (!manifestRaw) {
                return yield* Effect.fail(new ZelavisProjectRuntimeError(`Frontend "${recipe.specifier}" has no package.json at ${packageDirectory}.`));
            }
            const manifest = (yield* evaluate(() => JSON.parse(manifestRaw))) as ZelavisPackageManifest;
            const frontend = yield* evaluate(() => readFrontendManifest(manifest));
            if (!frontend || frontend.runtime !== "server") {
                return yield* Effect.fail(new ZelavisProjectRuntimeError(`Frontend "${recipe.specifier}" is not a server frontend.`));
            }
            const value: PreparedFrontend = {
                directory: packageDirectory,
                start: (frontend as ZelavisServerFrontendManifest).start,
                portEnv: (frontend as ZelavisServerFrontendManifest).portEnv ?? DEFAULT_PORT_ENV,
            };
            prepared.set(project.id, value);
            yield* integration(() => writeFile(join(directory, "frontend.json"), `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 }));
            // The Project record too, in the same shape the Zelavis runner writes.
            // The local runtime routes `stop`, `logs`, and `destroy` by reading this
            // file back — those take a Project id, not a descriptor — so a frontend
            // that only wrote `frontend.json` could be started and never stopped.
            yield* integration(() => writeFile(join(directory, "project.json"), `${JSON.stringify({
                ...project,
                recipe,
                runtime: { driver: "server-frontend", capabilities },
            }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 }));
        }),
        adopt: Effect.fn("FrontendProjects.adopt")(function* () {
            const entries = yield* Effect.orElseSucceed(integration(() => readdir(root, { withFileTypes: true })), () => []);
            for (const entry of entries) {
                if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
                // Only a frontend was prepared with this file; every other Project belongs to another driver.
                if (!(yield* readPrepared(entry.name).pipe(Effect.as(true), Effect.orElseSucceed(() => false)))) continue;
                yield* adoptFrontend(entry.name);
            }
        }),
        start: Effect.fn("FrontendProjects.start")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["start"]>>[0], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["start"]>>[1]) {
            const plan = yield* readPrepared(project.id);
            yield* adoptFrontend(project.id);
            const running = processes.get(project.id);
            if (running?.process?.running && running.snapshot.status === "running") return running.snapshot;
            const port = yield* allocatePort();
            const state: FrontendProcess = {
                logs: processes.get(project.id)?.logs ?? [],
                snapshot: { status: "starting" },
                stopping: false,
            };
            processes.set(project.id, state);
            appendLog(state, "system", `Starting frontend on port ${port}.`);
            const [command, ...args] = plan.start;
            let exited: {
                code: number | null;
                signal: string | null;
            } | undefined;
            return yield* Effect.uninterruptibleMask(restore => Effect.gen(function* () {
            const child = yield* integration(() => agent.start({
                workloadId: project.id,
                ...(placement ? { placement } : {}),
                executable: command!,
                args,
                cwd: plan.directory,
                env: {
                    ...frontendProcessEnvironment(),
                    [plan.portEnv]: String(port),
                },
            }, {
                onOutput: ({ stream, line }: {
                    stream: "stdout" | "stderr";
                    line: string;
                }) => appendLog(state, stream, line),
                onExit: (exit: ZelavisAgentProcessExit) => {
                    exited = exit;
                    if (state.snapshot.status === "running") recordExit(state, exit);
                },
            }));
            state.process = child;
            return yield* restore(Effect.gen(function* () {
            const deadline = Date.now() + startupTimeoutMs;
            while (Date.now() < deadline) {
                if (exited) {
                    const detail = state.logs
                        .filter((entry) => entry.stream === "stderr")
                        .slice(-5)
                        .map((entry) => entry.message)
                        .join("\n");
                    state.snapshot = {
                        status: "failed",
                        stoppedAt: new Date().toISOString(),
                        error: `Frontend exited before binding ${plan.portEnv}=${port} ` +
                            `(code ${exited.code}, signal ${exited.signal}).` +
                            (detail ? `\n${detail}` : ""),
                    };
                    return yield* Effect.fail(new ZelavisProjectRuntimeError(state.snapshot.error!));
                }
                if ((yield* portAccepts(port)) && !exited) {
                    const startedAt = new Date().toISOString();
                    if (child.id) yield* writeServed(project.id, { processId: child.id, port, startedAt });
                    if (exited) continue;
                    state.snapshot = {
                        status: "running",
                        url: `http://127.0.0.1:${port}`,
                        startedAt,
                    };
                    appendLog(state, "system", `Frontend ready at ${state.snapshot.url}.`);
                    return state.snapshot;
                }
                yield* effectSleep(READINESS_POLL_INTERVAL_MS);
            }
            state.stopping = true;
            yield* Effect.catch(integration(() => child.stop()), Effect.fn("FrontendProjects.recover")(function* () { return undefined; }));
            state.snapshot = {
                status: "failed",
                stoppedAt: new Date().toISOString(),
                error: `Frontend did not bind ${plan.portEnv}=${port} within ${startupTimeoutMs}ms.`,
            };
            return yield* Effect.fail(new ZelavisProjectRuntimeError(state.snapshot.error!));
            })).pipe(Effect.onError(cause => Effect.gen(function* () {
                state.stopping = true;
                yield* integration(() => child.stop()).pipe(Effect.ignore);
                state.snapshot = { status: "failed", stoppedAt: new Date().toISOString(), error: String(unwrapFailure(Cause.squash(cause))) };
            })));
            }));
        }),
        stop: Effect.fn("FrontendProjects.stop")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["stop"]>>[0]) {
            const state = processes.get(projectId);
            if (!state?.process?.running) {
                const snapshot = stoppedSnapshot(state);
                if (state)
                    state.snapshot = snapshot;
                return snapshot;
            }
            state.stopping = true;
            appendLog(state, "system", "Stopping frontend.");
            // The Agent escalates SIGTERM to SIGKILL and resolves only once the
            // process is actually gone, so a frontend that ignores SIGTERM cannot
            // hold the lifecycle open.
            yield* integration(() => state.process!.stop()).pipe(Effect.uninterruptible);
            state.snapshot = stoppedSnapshot(state);
            return state.snapshot;
        }),
        status: Effect.fn("FrontendProjects.status")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["status"]>>[0]) {
            return processes.get(projectId)?.snapshot ?? { status: "stopped" };
        }),
        logs: Effect.fn("FrontendProjects.logs")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["logs"]>>[0]) {
            return [...(processes.get(projectId)?.logs ?? [])];
        }),
        destroy: Effect.fn("FrontendProjects.destroy")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["destroy"]>>[0]) {
            yield* driver.stop(projectId);
            processes.delete(projectId);
            prepared.delete(projectId);
            yield* integration(() => rm(projectDirectory(projectId), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
        }),
        close: Effect.fn("FrontendProjects.close")(function* () {
            yield* Effect.forEach([...processes.keys()], id => driver.stop(id), { concurrency: 8, discard: true });
        }),
    };
    return defineEffectProjectRuntime(driver);
}
