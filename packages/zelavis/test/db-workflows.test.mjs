// Sagas on the database's durable workflow engine: a workflow spanning Tenants records each completed step and
// never runs it again (a restart included), compensates completed steps when a later one fails, writes each Tenant
// exactly once through idempotency keys, and is started from a Tenant's outbox exactly once per message.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Deferred, Effect, Exit, Fiber, Layer, Option, Redacted, Schedule, Schema, Scope } from "effect";
import { Activity, DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow";
import { makeDatabase, partitionMapFor, startFromOutbox, tenantWriteActivity } from "../dist/db/index.js";
import { makeNodeSqliteStore } from "../dist/db/engines/node-sqlite.js";

const open = (dir) => makeDatabase({ partitionMap: partitionMapFor(["s0", "s1"]), crossTenantRefresh: false, openShard: (shard) => makeNodeSqliteStore(shard, dir) });
const balance = (db, tenant) => Effect.map(db.forTenant(tenant).documents.findById({ collection: "accounts", id: "main" }), (doc) => doc?.data.balance);

const Transfer = Workflow.make("Transfer", {
  payload: { id: Schema.String, amount: Schema.Number, failAfterDebit: Schema.Boolean },
  idempotencyKey: ({ id }) => id,
});

/** Debit one Tenant, credit another; the debit is undone if anything after it fails. */
const transferLayer = (db, hooks) => Transfer.toLayer(Effect.fnUntraced(function* (payload) {
  const move = (tenant, delta, name) => tenantWriteActivity({
    name, success: Schema.Number,
    write: (idempotencyKey) => Effect.gen(function* () {
      hooks.ran[name] = (hooks.ran[name] ?? 0) + 1;
      const handle = db.forTenant(tenant).documents;
      const current = yield* handle.findById({ collection: "accounts", id: "main" });
      yield* handle.write({ operations: [{ _tag: "Update", collection: "accounts", id: "main", data: { balance: current.data.balance + delta }, expectedVersion: current.version }], idempotencyKey });
      return current.data.balance + delta;
    }).pipe(Effect.orDie),
  });
  yield* move("alice", -payload.amount, "debit").pipe(
    Workflow.withCompensation(() => Effect.asVoid(Effect.orDie(move("alice", payload.amount, "refund")))),
  );
  if (hooks.pause) yield* Deferred.await(hooks.pause);
  if (payload.failAfterDebit) yield* Activity.make({ name: "boom", execute: Effect.die("the credit failed") });
  yield* move("bob", payload.amount, "credit");
}));

const seed = (db) => Effect.gen(function* () {
  for (const tenant of ["alice", "bob"]) {
    yield* db.forTenant(tenant).documents.createCollection({ name: "accounts" });
    yield* db.forTenant(tenant).documents.insert({ collection: "accounts", id: "main", data: { balance: 100 } });
  }
});

test("a saga across Tenants completes, and a failure after a step runs its compensation", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zv-saga-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const db = yield* open(dir);
    yield* seed(db);
    const hooks = { ran: {} };
    yield* Effect.gen(function* () {
      yield* Transfer.execute({ id: "t1", amount: 30, failAfterDebit: false });
      assert.deepEqual([yield* balance(db, "alice"), yield* balance(db, "bob")], [70, 130]);
      const failed = yield* Effect.exit(Transfer.execute({ id: "t2", amount: 50, failAfterDebit: true }));
      assert.equal(failed._tag, "Failure");
      assert.deepEqual([yield* balance(db, "alice"), yield* balance(db, "bob")], [70, 130], "the debit was compensated");
      // Running a finished execution again answers from its record.
      yield* Transfer.execute({ id: "t1", amount: 30, failAfterDebit: false });
      assert.equal(hooks.ran.debit, 2, "t1 and t2 each debited once");
    }).pipe(Effect.provide(Layer.provideMerge(transferLayer(db, hooks), db.workflowEngine)));
  })));
});

test("a saga cut off by a restart resumes without running a recorded step again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zv-saga-restart-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = { ran: {} };
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const db = yield* open(dir);
    yield* seed(db);
    first.pause = yield* Deferred.make();
    yield* Effect.gen(function* () {
      yield* Transfer.execute({ id: "t3", amount: 10, failAfterDebit: false }, { discard: true });
      for (let tries = 0; tries < 200 && first.ran.debit !== 1; tries++) yield* Effect.sleep("5 millis");
      yield* Effect.sleep("20 millis");
      assert.equal(yield* balance(db, "alice"), 90, "debited before the restart");
    }).pipe(Effect.provide(Layer.provideMerge(transferLayer(db, first), db.workflowEngine)));
  })));
  const second = { ran: {} };
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const db = yield* open(dir);
    yield* Effect.gen(function* () {
      // Registering the workflow resumed it; polling waits for its recorded result.
      let result;
      const executionId = yield* Transfer.executionId({ id: "t3", amount: 10, failAfterDebit: false });
      for (let tries = 0; tries < 400 && result === undefined; tries++) {
        const polled = yield* Transfer.poll(executionId);
        if (polled._tag === "Some" && polled.value._tag === "Complete") result = polled.value;
        else yield* Effect.sleep("5 millis");
      }
      assert.ok(result, "the execution finished after the restart");
      assert.equal(second.ran.debit, undefined, "the recorded debit did not run again");
      assert.equal(second.ran.credit, 1);
      assert.deepEqual([yield* balance(db, "alice"), yield* balance(db, "bob")], [90, 110]);
    }).pipe(Effect.provide(Layer.provideMerge(transferLayer(db, second), db.workflowEngine)));
  })));
});

test("a completed workflow with no result can be polled and retried after reopening", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zv-void-workflow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workflow = Workflow.make("VoidWorkflow", { payload: { id: Schema.String }, idempotencyKey: ({ id }) => id });
  const payload = { id: "once" };
  let runs = 0;
  const layer = workflow.toLayer(() => Effect.sync(() => { runs += 1; }));
  const run = (effect) => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const db = yield* open(dir);
    return yield* effect.pipe(Effect.provide(Layer.provideMerge(layer, db.workflowEngine)));
  })));

  assert.equal(await run(workflow.execute(payload)), undefined);
  await run(Effect.gen(function* () {
    const result = yield* workflow.poll(yield* workflow.executionId(payload));
    assert.equal(result._tag, "Some");
    assert.equal(result.value._tag, "Complete");
    assert.equal(result.value.exit._tag, "Success");
    assert.equal(result.value.exit.value, undefined);
    assert.equal(yield* workflow.execute(payload), undefined);
  }));
  assert.equal(runs, 1);
});

test("a reopened workflow reuses void activity results and durable deferred completions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zv-void-workflow-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workflow = Workflow.make("VoidStepWorkflow", {
    payload: { id: Schema.String }, success: Schema.String, idempotencyKey: ({ id }) => id,
  });
  const payload = { id: "once" };
  const gate = DurableDeferred.make("gate", { success: Schema.String });
  const completed = DurableDeferred.make("completed", { success: Schema.Any });
  let steps = 0;
  const layer = workflow.toLayer(Effect.fnUntraced(function* () {
    yield* Activity.make({ name: "void-step", success: Schema.Any, execute: Effect.sync(() => { steps += 1; }) });
    const signal = yield* DurableDeferred.await(gate);
    yield* DurableDeferred.await(completed);
    return signal;
  }));
  const run = (effect) => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const db = yield* open(dir);
    return yield* effect.pipe(Effect.provide(Layer.provideMerge(layer, db.workflowEngine)));
  })));

  await run(Effect.gen(function* () {
    const executionId = yield* workflow.executionId(payload);
    const token = yield* DurableDeferred.tokenFromPayload(completed, { workflow, payload });
    yield* DurableDeferred.succeed(completed, { token, value: undefined });
    yield* workflow.execute(payload, { discard: true });
    const result = yield* workflow.poll(executionId).pipe(
      Effect.repeat({ while: (result) => result._tag === "None", schedule: Schedule.spaced("5 millis") }),
      Effect.timeout("5 seconds"),
    );
    assert.equal(result._tag, "Some");
    assert.equal(result.value._tag, "Suspended");
  }));

  await run(Effect.gen(function* () {
    const token = yield* DurableDeferred.tokenFromPayload(gate, { workflow, payload });
    yield* DurableDeferred.succeed(gate, { token, value: "resumed" });
    assert.equal(yield* workflow.execute(payload).pipe(Effect.timeout("5 seconds")), "resumed");
  }));
  assert.equal(steps, 1);
});

test("a Tenant's outbox starts one execution per message, and a message delivered twice starts one", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zv-saga-outbox-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const db = yield* open(dir);
    yield* seed(db);
    const hooks = { ran: {} };
    const alice = db.forTenant("alice");
    yield* alice.documents.write({ operations: [{ _tag: "Update", collection: "accounts", id: "main", data: { note: "pay bob" } }], emit: [{ topic: "transfers", payload: { amount: 5 }, id: "m1" }] });
    yield* Effect.gen(function* () {
      const consumer = yield* Effect.forkChild(startFromOutbox({
        outbox: alice.outbox, topic: "transfers", workflow: Transfer, interval: "5 millis",
        payloadOf: (message) => ({ id: message.id, amount: message.payload.amount, failAfterDebit: false }),
      }));
      for (let tries = 0; tries < 400 && (yield* balance(db, "bob")) !== 105; tries++) yield* Effect.sleep("5 millis");
      // The same message id again (a redelivery): the execution exists, so nothing moves twice.
      yield* Transfer.execute({ id: "m1", amount: 5, failAfterDebit: false });
      assert.deepEqual([yield* balance(db, "alice"), yield* balance(db, "bob")].slice(1), [105]);
      assert.equal((yield* alice.outbox.read({ topic: "transfers" })).messages.some((m) => m.id === "m1"), false, "the handled message was removed");
      yield* Fiber.interrupt(consumer);
    }).pipe(Effect.provide(Layer.provideMerge(transferLayer(db, hooks), db.workflowEngine)));
  })));
});

test("recorded executions are listed the same through HTTP, the SDK and the CLI", async (t) => {
  const { openTemporaryDatabase } = await import("./_database.mjs");
  const { defineDatabaseService } = await import("../dist/db/index.js");
  const { createZelavisClient } = await import("../dist/sdk/fetch.js");
  const { runProjectsCommand } = await import("../dist/cli/projects.js");
  const opened = await openTemporaryDatabase(t, { crossTenantRefresh: false });
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* seed(opened.database);
    yield* Transfer.execute({ id: "listed", amount: 1, failAfterDebit: false })
      .pipe(Effect.provide(Layer.provideMerge(transferLayer(opened.database, { ran: {} }), opened.database.workflowEngine)));
  })));
  const route = defineDatabaseService(opened.api).api.v1.find((entry) => entry.id === "database.workflows.executions");
  const call = async () => (await route.handler({ service: opened.api, params: {}, query: new URLSearchParams(), body: undefined, principal: undefined, headers: {}, request: undefined })).body;
  const fetch = async () => new Response(JSON.stringify(await call()), { status: 200, headers: { "content-type": "application/json" } });
  const http = (await call()).executions;
  const sdk = await createZelavisClient({ baseUrl: "http://zv.test", rootPath: "/zelavis", fetch }).projects.workflowExecutions("p1");
  const originalFetch = globalThis.fetch, originalLog = console.log, lines = [];
  globalThis.fetch = fetch; console.log = (line) => lines.push(String(line));
  try { await runProjectsCommand(["workflows", "p1", "--url", "http://zv.test/zelavis", "--json"]); } finally { globalThis.fetch = originalFetch; console.log = originalLog; }
  const cli = JSON.parse(lines.join("\n")).executions;
  assert.equal(http.length, 1);
  assert.deepEqual([http[0].workflow, http[0].complete, http[0].activities], ["Transfer", true, 2]);
  assert.deepEqual(sdk, http);
  assert.deepEqual(cli, http);
});

/** A database directory, and one process lifetime over it at a time: open, build the workflows, run, shut down. */
const lifetimes = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zv-workflow-life-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (layer, body, seeDirectory = () => {}) => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    seeDirectory(dir);
    const db = yield* open(dir);
    return yield* Effect.scoped(body.pipe(Effect.provide(Layer.provideMerge(layer, db.workflowEngine)), Effect.timeout("10 seconds")));
  })));
};
const simple = (name, options = {}) => Workflow.make(name, { payload: { id: Schema.String }, success: Schema.Any, idempotencyKey: ({ id }) => id, ...options });
const step = (name, execute = Effect.succeed(1)) => Activity.make({ name, success: Schema.Any, execute });
const gateNamed = (name) => DurableDeferred.make(name, { success: Schema.Any });
const complete = (workflow, gate, id) => Effect.gen(function* () {
  yield* DurableDeferred.succeed(gate, { token: yield* DurableDeferred.tokenFromPayload(gate, { workflow, payload: { id } }), value: 1 });
});
/** Polls until `accept` holds, and fails with what it last saw. */
const until = (read, accept, what) => Effect.gen(function* () {
  let last;
  for (let tries = 0; tries < 400; tries++) {
    last = yield* read;
    if (accept(last)) return last;
    yield* Effect.sleep("5 millis");
  }
  return yield* Effect.die(new Error(`${what}: ${JSON.stringify(last)}`));
});
const reaches = (workflow, id, tag) => Effect.gen(function* () {
  const executionId = yield* workflow.executionId({ id });
  const found = yield* until(workflow.poll(executionId), (result) => Option.isSome(result) && result.value._tag === tag, `${workflow._tag} never became ${tag}`);
  return found.value;
});

test("finished and replayed runs leave nothing behind on the workflow's scope", (t) => {
  const gate = gateNamed("gate");
  const quick = simple("Quick"), waiting = simple("Waiting");
  return lifetimes(t)(Layer.empty, Effect.gen(function* () {
    const engine = yield* WorkflowEngine.WorkflowEngine;
    const scope = yield* Scope.make();
    yield* engine.register(quick, () => Effect.succeed(1)).pipe(Scope.provide(scope));
    yield* engine.register(waiting, () => DurableDeferred.await(gate)).pipe(Scope.provide(scope));
    const held = () => scope.state.finalizers?.size ?? 0;
    const before = held();
    for (let i = 0; i < 30; i++) yield* quick.execute({ id: `q${i}` });
    yield* waiting.execute({ id: "w" }, { discard: true });
    const executionId = yield* waiting.executionId({ id: "w" });
    for (let i = 0; i < 30; i++) {
      yield* reaches(waiting, "w", "Suspended");
      yield* waiting.resume(executionId);
    }
    assert.equal(held(), before);
    yield* Scope.close(scope, Exit.void);
  }));
});

test("a parent that suspends on failure still does after a child it retried wakes it", (t) => {
  const child = simple("RetriedChild"), parent = simple("RetryingParent").annotate(Workflow.SuspendOnFailure, true);
  const layer = Layer.provideMerge(
    parent.toLayer(Effect.fnUntraced(function* () {
      yield* child.execute({ id: "c" }).pipe(Activity.retry({ times: 1 }));
      return yield* Effect.die("the parent failed");
    })),
    child.toLayer(() => Effect.as(Effect.sleep("20 millis"), 1)),
  );
  return lifetimes(t)(layer, Effect.gen(function* () {
    yield* parent.execute({ id: "p" }, { discard: true });
    // The child wakes its parent once more after the parent first suspends.
    yield* reaches(child, "c", "Complete");
    yield* Effect.sleep("150 millis");
    yield* reaches(parent, "p", "Suspended");
  }));
});

test("a shutdown compensates nothing, and the workflow finishes after it", async (t) => {
  const life = lifetimes(t), workflow = simple("ShutDown"), seen = { undone: 0, finalized: 0 };
  let busy = true;
  const layer = workflow.toLayer(Effect.fnUntraced(function* () {
    yield* Workflow.addFinalizer(() => Effect.sync(() => { seen.finalized += 1; }));
    yield* step("first").pipe(Workflow.withCompensation(() => Effect.sync(() => { seen.undone += 1; })));
    if (busy) yield* Effect.never;
    return "done";
  }));
  await life(layer, Effect.andThen(workflow.execute({ id: "x" }, { discard: true }), Effect.sleep("50 millis")));
  assert.deepEqual(seen, { undone: 0, finalized: 0 });
  busy = false;
  await life(layer, reaches(workflow, "x", "Complete"));
  assert.deepEqual(seen, { undone: 0, finalized: 1 });
});

for (const how of ["interrupt", "interruptUnsafe"]) {
  test(`${how} survives a shutdown: the saga is undone once and never completes`, async (t) => {
    const life = lifetimes(t), workflow = simple(`Stopped-${how}`), seen = { undone: 0, credited: 0 };
    let busy = true;
    const layer = workflow.toLayer(Effect.fnUntraced(function* () {
      yield* step("debit").pipe(Workflow.withCompensation(() => Effect.sync(() => { seen.undone += 1; })));
      if (busy) yield* Effect.never;
      yield* step("credit", Effect.sync(() => { seen.credited += 1; return 1; }));
      return "done";
    }));
    await life(layer, Effect.gen(function* () {
      const engine = yield* WorkflowEngine.WorkflowEngine;
      const executionId = yield* workflow.executionId({ id: "x" });
      yield* workflow.execute({ id: "x" }, { discard: true });
      yield* Effect.sleep("50 millis");
      yield* engine[how](workflow, executionId);
      yield* Effect.sleep("50 millis");
    }));
    busy = false;
    const result = await life(layer, reaches(workflow, "x", "Complete"));
    assert.equal(Exit.hasInterrupts(result.exit), true);
    assert.deepEqual(seen, { undone: 1, credited: 0 });
    // The outcome is recorded: another start neither runs nor undoes it again.
    await life(layer, Effect.andThen(reaches(workflow, "x", "Complete"), Effect.sleep("30 millis")));
    assert.deepEqual(seen, { undone: 1, credited: 0 });
  });
}

test("an interrupt reaches an execution whose workflow is not registered yet", async (t) => {
  const life = lifetimes(t), workflow = simple("InterruptedLater"), gate = gateNamed("gate");
  let undone = 0;
  const layer = workflow.toLayer(Effect.fnUntraced(function* () {
    yield* step("debit").pipe(Workflow.withCompensation(() => Effect.sync(() => { undone += 1; })));
    return yield* DurableDeferred.await(gate);
  }));
  await life(layer, Effect.andThen(workflow.execute({ id: "x" }, { discard: true }), reaches(workflow, "x", "Suspended")));
  await life(Layer.empty, Effect.flatMap(workflow.executionId({ id: "x" }), (id) => workflow.interrupt(id)));
  const result = await life(layer, reaches(workflow, "x", "Complete"));
  assert.equal(Exit.hasInterrupts(result.exit), true);
  assert.equal(undone, 1);
});

test("an interrupt leaves a run that finishes on its own finished", (t) => {
  const workflow = simple("FinishesAnyway");
  let undone = 0;
  const layer = workflow.toLayer(Effect.fnUntraced(function* () {
    yield* step("first").pipe(Workflow.withCompensation(() => Effect.sync(() => { undone += 1; })));
    yield* Effect.sleep("60 millis");
    return "done";
  }));
  return lifetimes(t)(layer, Effect.gen(function* () {
    yield* workflow.execute({ id: "x" }, { discard: true });
    yield* Effect.sleep("20 millis");
    yield* workflow.interrupt(yield* workflow.executionId({ id: "x" }));
    const result = yield* reaches(workflow, "x", "Complete");
    assert.deepEqual([result.exit._tag, undone], ["Success", 0]);
  }));
});

test("a run that fails with an interrupt pending still runs its compensating step", (t) => {
  const workflow = simple("FailsWhileInterrupted");
  let refunds = 0;
  const layer = workflow.toLayer(Effect.fnUntraced(function* () {
    yield* step("debit").pipe(Workflow.withCompensation(() => Effect.asVoid(step("refund", Effect.sync(() => { refunds += 1; return 1; })))));
    yield* Effect.sleep("60 millis");
    return yield* Effect.die("failed on its own");
  }));
  return lifetimes(t)(layer, Effect.gen(function* () {
    yield* workflow.execute({ id: "x" }, { discard: true });
    yield* Effect.sleep("20 millis");
    yield* workflow.interrupt(yield* workflow.executionId({ id: "x" }));
    const result = yield* reaches(workflow, "x", "Complete");
    assert.deepEqual([result.exit._tag, refunds], ["Failure", 1]);
  }));
});

test("an activity cut off by a completed deferred runs again on the replay", (t) => {
  const workflow = simple("Preempted"), gate = gateNamed("gate");
  let starts = 0;
  const layer = workflow.toLayer(() => Effect.all([
    step("slow", Effect.gen(function* () { starts += 1; yield* Effect.sleep("80 millis"); return "slow"; })),
    DurableDeferred.await(gate),
  ], { concurrency: "unbounded" }));
  return lifetimes(t)(layer, Effect.gen(function* () {
    const running = yield* Effect.forkChild(workflow.execute({ id: "x" }));
    yield* Effect.sleep("30 millis");
    yield* complete(workflow, gate, "x");
    assert.deepEqual(yield* Fiber.join(running), ["slow", 1]);
    assert.equal(starts, 2);
  }));
});

test("a step is undone once however often the workflow was replayed", (t) => {
  const workflow = simple("ReplayedThenFails"), gates = ["a", "b", "c"].map(gateNamed);
  let undone = 0;
  const layer = workflow.toLayer(Effect.fnUntraced(function* () {
    yield* step("first").pipe(Workflow.withCompensation(() => Effect.sync(() => { undone += 1; })));
    for (const gate of gates) yield* DurableDeferred.await(gate);
    return yield* Effect.die("failed late");
  }));
  return lifetimes(t)(layer, Effect.gen(function* () {
    yield* workflow.execute({ id: "x" }, { discard: true });
    for (const gate of gates) {
      yield* reaches(workflow, "x", "Suspended");
      yield* complete(workflow, gate, "x");
    }
    assert.equal((yield* reaches(workflow, "x", "Complete")).exit._tag, "Failure");
    assert.equal(undone, 1);
  }));
});

test("resuming after an uncaptured defect undoes nothing while the new run succeeds", (t) => {
  const workflow = simple("DefectThenResume").annotate(Workflow.CaptureDefects, false), order = [];
  let runs = 0;
  const layer = workflow.toLayer(Effect.fnUntraced(function* () {
    const run = ++runs;
    yield* step("first").pipe(Workflow.withCompensation(() => Effect.sync(() => { order.push(`undo ${run}`); })));
    order.push(`body ${run}`);
    if (run === 1) return yield* Effect.die("once");
    return "done";
  }));
  return lifetimes(t)(layer, Effect.gen(function* () {
    yield* workflow.execute({ id: "x" }, { discard: true });
    yield* Effect.sleep("50 millis");
    yield* workflow.resume(yield* workflow.executionId({ id: "x" }));
    yield* reaches(workflow, "x", "Complete");
    assert.deepEqual(order, ["body 1", "undo 1", "body 2"]);
  }));
});

test("concurrent starts of one execution run it once", (t) => {
  const workflow = simple("StartedTogether");
  let runs = 0;
  const layer = workflow.toLayer(() => Effect.andThen(Effect.sync(() => { runs += 1; }), Effect.as(Effect.sleep("10 millis"), "done")));
  return lifetimes(t)(layer, Effect.gen(function* () {
    const results = yield* Effect.all(Array.from({ length: 10 }, () => workflow.execute({ id: "same" })), { concurrency: "unbounded" });
    assert.deepEqual([new Set(results).size, results[0], runs], [1, "done", 1]);
  }));
});

test("every parent waiting on one child is woken when it completes", (t) => {
  const child = simple("SharedChild"), parent = simple("WaitingParent"), gate = gateNamed("gate");
  const layer = Layer.provideMerge(parent.toLayer(() => child.execute({ id: "c" })), child.toLayer(() => DurableDeferred.await(gate)));
  return lifetimes(t)(layer, Effect.gen(function* () {
    for (const id of ["p1", "p2", "p3"]) {
      yield* parent.execute({ id }, { discard: true });
      yield* reaches(parent, id, "Suspended");
    }
    yield* complete(child, gate, "c");
    for (const id of ["p1", "p2", "p3"]) assert.equal((yield* reaches(parent, id, "Complete")).exit._tag, "Success");
  }));
});

test("a restart hands back typed payloads, results and errors", async (t) => {
  const life = lifetimes(t), gate = gateNamed("gate");
  class Refused extends Schema.TaggedError()("Refused", { until: Schema.Date }) {}
  const waits = Workflow.make("TypedPayload", {
    payload: { id: Schema.String, at: Schema.Date, amount: Schema.NumberFromString, note: Schema.optional(Schema.String) },
    success: Schema.Struct({ next: Schema.Date, seen: Schema.Array(Schema.String) }), idempotencyKey: ({ id }) => id,
  });
  const fails = Workflow.make("TypedError", { payload: { id: Schema.String }, error: Refused, idempotencyKey: ({ id }) => id });
  const layer = Layer.mergeAll(
    waits.toLayer(Effect.fnUntraced(function* (payload) {
      yield* DurableDeferred.await(gate);
      return { next: new Date(payload.at.getTime() + 1), seen: [typeof payload.amount, typeof payload.note] };
    })),
    fails.toLayer(() => new Refused({ until: new Date(9) })),
  );
  const payload = { id: "x", at: new Date(5), amount: 3, note: undefined };
  const executionId = await life(layer, Effect.gen(function* () {
    yield* waits.execute(payload, { discard: true });
    yield* Effect.exit(fails.execute({ id: "f" }));
    return yield* waits.executionId(payload);
  }));
  const expected = { next: new Date(6), seen: ["number", "undefined"] };
  // Recovered from its record, with no caller handing the payload over again.
  await life(layer, Effect.gen(function* () {
    yield* DurableDeferred.succeed(gate, { token: yield* DurableDeferred.tokenFromPayload(gate, { workflow: waits, payload }), value: 1 });
    const result = yield* until(waits.poll(executionId), (found) => Option.isSome(found) && found.value._tag === "Complete", "never completed");
    assert.deepEqual(result.value.exit, Exit.succeed(expected));
  }));
  // Answered from the recorded result.
  await life(layer, Effect.gen(function* () {
    assert.deepEqual(yield* waits.execute(payload), expected);
    const refused = yield* Effect.flip(fails.execute({ id: "f" }));
    assert.ok(refused instanceof Refused);
    assert.deepEqual(refused.until, new Date(9));
  }));
});

test("a recorded value its schema cannot read back is handed over as recorded", async (t) => {
  const life = lifetimes(t), gate = gateNamed("gate");
  const shape = (size) => Workflow.make("Changed", { payload: { id: Schema.String, size }, success: Schema.Any, idempotencyKey: ({ id }) => id });
  const before = shape(Schema.Any), after = shape(Schema.Number);
  const payloads = [{ id: "old", size: "large" }, { id: "good", size: 2 }];
  await life(before.toLayer(() => DurableDeferred.await(gate)), Effect.forEach(payloads, (payload) => before.execute(payload, { discard: true })));
  await life(after.toLayer(({ size }) => Effect.succeed(size)), Effect.forEach(payloads, (payload) => Effect.gen(function* () {
    const id = yield* before.executionId(payload);
    const found = yield* until(after.poll(id), (result) => Option.isSome(result) && result.value._tag === "Complete", "never completed");
    assert.deepEqual(found.value.exit, Exit.succeed(payload.size));
  })));
});

test("fields recorded as left out read back, and a secret is never written", async (t) => {
  const life = lifetimes(t);
  const Row = Schema.Struct({ gone: Schema.UndefinedOr(Schema.String), at: Schema.Date });
  const workflow = Workflow.make("LeftOut", {
    payload: { id: Schema.String, secret: Schema.Redacted(Schema.String) }, success: Schema.Array(Row), idempotencyKey: ({ id }) => id,
  });
  const at = new Date(7), rows = [{ gone: undefined, at }, { gone: "here", at }];
  const layer = workflow.toLayer(() => Effect.succeed(rows)), payload = { id: "x", secret: Redacted.make("hunter2-never-stored") };
  let dir;
  await life(layer, workflow.execute(payload), (used) => { dir = used; });
  assert.deepEqual((await life(layer, workflow.execute(payload))).map(({ gone, at }) => ({ gone, at })), rows);
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  assert.ok(files.length > 0);
  for (const file of files) assert.equal(readFileSync(join(file.parentPath, file.name)).includes("hunter2-never-stored"), false);
});
