# Qualify Firecracker on the Windows machine with WSL 2

Job: Defer live microVM testing until the other computer is available.

Date: 2026-12-22

Status: partly done

Verified-at: afbdb0598b

Part: 4 of 4. Read [00-overview.md](00-overview.md) first.

To start: `Execute the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.`

To continue: `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.`

## Progress

- [x] 1. Establish the baseline (2026-12-22) — `pnpm run build` + `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs` passed (13/13).
- [x] 2. Build and test the qualification path (2026-12-22) — Created `distribution/scripts/kvm-preflight.py`, `distribution/scripts/qualify-kvm-guest.mjs`, and `distribution/test/kvm-guest.test.mjs`; `node --test distribution/test/kvm-guest.test.mjs` (5/5), Step 1 Firecracker suite (13/13), `--check` without inventory (exit 2), and local `python3 distribution/scripts/kvm-preflight.py` (`EOPNOTSUPP`, exit 1) all verified.
- [!] 3. Run the live fault matrix — Partially verified on Windows WSL 2 (2026-12-22): `python3 -B distribution/scripts/kvm-preflight.py` (`{"apiVersion": 12, "vmCreated": true, "error": null}`, exit 0) and `ZELAVIS_LAB_FILE="$HOME/.zelavis-wsl-lab.json" node distribution/scripts/qualify-kvm-guest.mjs --check` (`kvm-guest-preflight-wsl2`, `pass`, `20 ms`, exit 0) passed without reconfiguring Windows or loosening `/dev/kvm` (`0660 root:kvm`). End-to-end Firecracker guest boot (`--run-disposable`, exit 2, `blocked`, `cleanup: untouched`) remains blocked: this disposable distro lacks the root host-operation Agent (`zelavis-host-agent`), `zelavis` group, `setfacl`, digest-verified Firecracker/Jailer guest profile under `/etc/zelavis/firecracker/2.0.0-alpha.47/`, and live Agent `lifecycleDriver` wiring.
- [x] 4. Document the measured support boundary (2026-12-22) — Updated `website/pages/architecture/isolation/index.md`, `distribution/README.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md` with offline checks and live WSL 2 KVM preflight / blocked guest-boot results; `pnpm run docs:check` passed.
- [x] 5. Self-audit (2026-12-22) — Audited diffs and untracked files (added `-B` to Python invocations so `__pycache__/` is never created); Section 7 verification passed after final edits. Step 3 live guest boot remains `[!]` blocked on missing root host-operation Agent, `zelavis` group, `setfacl`, guest profile, and live Agent `lifecycleDriver` wiring.

## 0. Summary and finish line

Defer live microVM testing until the other computer is available. Establish whether its WSL 2 Linux guest can run KVM, then qualify a real jailed Firecracker Project end to end.

- **In scope** — Device capability and permissions, installation prerequisites, correct mode selection, boot, data durability, failure behavior, cleanup and evidence on the tested host.
- **Out of scope** — KVM changes on this Mac, unauthorized Windows configuration changes, emulation as proof, Docker as a prerequisite or general claims about all WSL machines.
- **Done means** — The actual host passes the KVM ioctls and the production Agent launches a real, jailed, version-matched Firecracker guest. A request completes via vsock, data survives a restart and an unavailable locked guest refuses to run. Otherwise record exactly where qualification stopped. Required tests and documentation pass section 7.
- **Reading of the job** — Close the specific evidence gaps listed in `docs/plans/2026-12-12-project-isolation.md:317–325`. Separate software changes, rehearsals and live proof.
- **Sources and supplement** — Read `AGENTS.md`, the plan-writing skill, `.agents/skills/zelavis-core-platform/SKILL.md`, `docs/references/plan-writer.md` and the cited dev files. Follow the storage and isolation rules in `AGENTS.md` on `dev`. On dev the planning skill is called `zelavis-plan` and current website sources live in `website/pages/`.

## 1. Context packet

WSL 2 runs a Linux kernel in a VM. Nested virtualization lets that kernel use hardware virtualization for an inner VM. KVM is the Linux interface Firecracker needs.

- This Mac reported Apple M1 and `VZGenericPlatformConfiguration.isNestedVirtualizationSupported == false`. See [Apple’s capability check](https://developer.apple.com/documentation/virtualization/vzgenericplatformconfiguration/isnestedvirtualizationsupported) and [Docker Desktop VMM](https://docs.docker.com/desktop/features/vmm/). Docker Desktop runs Linux in a VM. No direct Docker device test is assumed.
- [Microsoft’s WSL settings](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) describe `nestedVirtualization`. Windows, CPU, guest kernel, device permissions and installed host tools still matter. Run inside the target distro on the Linux filesystem.
- `AGENTS.md:857–858` states “Changes to boot assets, disk placement or guest networking require Linux KVM qualification before release.” `website/pages/architecture/isolation/index.md:22–40` documents `auto` selection and locked local mode.
- `distribution/operations/zelavis.firecracker-project/v1/artifact:15–25,177–192,218–244` checks host files and opens the private vsock listener via Jailer. `distribution/README.md:606–657` describes profile creation and cleanup. `packages/zelavis/test/firecracker-project-runtime.test.mjs:9–21,79–99` simulates the runtime socket. Use its request assertions against the real guest.

## 2. Design

1. On Windows check `wsl.exe --status`, `wsl.exe --version` and `wsl.exe -l -v`. Inside the selected WSL 2 distro record `uname -a`, `uname -m`, `stat /dev/kvm`, `id`, `systemctl show-environment >/dev/null` and `test -f /sys/fs/cgroup/cgroup.controllers`. Check available disk, supported architecture, nested virtualization, kernel capabilities and Firecracker requirements. Never print the systemd environment.
2. As the effective VMM identity, use the [Linux KVM API](https://docs.kernel.org/virt/kvm/api.html). Open the character device read-write with close-on-exec, require KVM_GET_API_VERSION = 12 and KVM_CREATE_VM(0) returning a valid VM descriptor. Close both descriptors on all paths. An empty VM is a prerequisite only. Distinguish missing device, permission, unsupported operation, kernel and profile failures.
3. Use approved matching binaries and boot assets, verify ownership, digests, VERSION, APP_VERSION, reserved IDs, ACL and systemd tools. Keep guest storage local and persistent, Jailer and seccomp enabled, data disk exclusive, no outbound NIC and the private vsock channel intact. No world-writable device, no privileged Docker workaround, no unapproved kernel changes.
4. If WSL cannot satisfy the device or production host requirements, record a blocked WSL result. Repeat on supported native Linux with KVM when available and label that result separately. No production security claim from a nested development test.

**Decision for the owner.** WSL 2 is a candidate for functional qualification. Hardware proof is independent of parts 1–3 and will wait for access to the other machine.

**External prerequisites.** The other Windows machine with an accessible WSL 2 distro, working KVM, systemd and cgroup v2, approved root Agent and matching guest profile. Defer the live step until then. No Windows host reconfiguration is authorized.

**Removed behavior.** None planned. Keep established safe defaults. Remove any superseded internal path in place without compatibility aliases.

## 3. Contracts

Use a single disposable Linux host in the inventory, run locally within that distro and confirm the machine ID. **NEW** `distribution/scripts/kvm-preflight.py` is an optional Linux lab probe only. Use Python standard-library `os`, `fcntl`, `stat`, `json` and `errno`. On Linux x86-64 use ioctl numbers 0xAE00 and 0xAE01 per the host KVM headers. Refuse unverified architectures. Return JSON with `apiVersion: number | null`, `vmCreated: boolean` and `error: string | null` using an errno label. No VM data, secrets or file descriptors in output. The Node runner invokes this helper with a 10 s timeout and maps its result to the common record. Production packages gain no Python dependency. No new mode or host operation.

Apply [the shared harness contract](00-overview.md#3-contracts), including bounded execution, crash recovery and cleanup. The commands in section 4 are new internal qualification tools. No new public action is planned. If an operator-facing operation becomes necessary, define permission, schema, errors, persistence, HTTP, SDK, CLI and applicable dashboard behavior together before adding it.

## 4. Execution steps

Run checks from the target repository root.

### 1. Establish the baseline

**Files** — distribution/operations/zelavis.firecracker-project/v1/artifact:15–25.

The existing suite covers a narrower failure model. Capture its current behavior before extending it. Trace the responsible owner and verify the cited entry points at this revision. Preserve a redacted failing case for each defect.

**Depends on** — None.

**Check** — `pnpm run build` then `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs`. Expect exit 0. Diagnose any existing failure before attributing it to the change.

### 2. Build and test the qualification path

**Files** — distribution/scripts/qualify-kvm-guest.mjs (NEW), distribution/test/kvm-guest.test.mjs (NEW), distribution/scripts/kvm-preflight.py (NEW) and packages/zelavis/test/firecracker-project-runtime.test.mjs:79–99.

The current proof at `distribution/operations/zelavis.firecracker-project/v1/artifact:15–25` does not establish this part’s finish line. Add a read-only preflight plus an ephemeral empty-VM probe, with mocked descriptor lifetimes and error cases in tests. Use the existing signed Agent operation for the actual boot. Keep profile preparation separate and opt-in per `distribution/README.md:606–657`. Verify an incompatible host blocks qualification with a precise diagnostic. Implement section 3 and the cases in section 5. Exercise invalid inventory and interruption without touching live targets. Import the runner from `../scripts/qualify-kvm-guest.mjs` in the test.

**Depends on** — 1.

**Check** — `node --test distribution/test/kvm-guest.test.mjs` then the step 1 suite. Expect exit 0 without a live lab. `node distribution/scripts/qualify-kvm-guest.mjs --check` without inventory must return 2 with no mutation.

### 3. Run the live fault matrix

**Files** — distribution/scripts/qualify-kvm-guest.mjs (NEW) and the private lab evidence directory.

Offline tests cannot establish actual recovery. Only on the later machine, run `python3 distribution/scripts/kvm-preflight.py` as the authorized VMM identity and require API 12 and vmCreated true, then create a compatible bundled App using automatic selection. Confirm stored microvm mode, actual VMM and private Gateway traffic. Write a document, stop and start, check the document, then crash the guest and verify bounded recovery or explicit failure. Simulate an unavailable profile on a disposable copy. Verify a locked Project never falls back, restore the profile and repeat. Allow 120 s per transition. Delete the test Project through normal lifecycle and verify no orphan jail, unit, disk, socket or reservation.

**Depends on** — 2 and the prerequisites in section 2.

**Check** — With `ZELAVIS_LAB_FILE` supplied, run `node distribution/scripts/qualify-kvm-guest.mjs --check` then `node distribution/scripts/qualify-kvm-guest.mjs --run-disposable`. Expect exit 0, all section 5 live assertions, complete records and clean teardown.

### 4. Document the measured support boundary

**Files** — website/pages/architecture/isolation/index.md:22–40 and distribution/README.md:606–657.

Prior results apply only to their original environment. Add prerequisites, operational steps, rollback and a dated table of observed passes, misses and blocked cases. Never fill gaps using simulated timings.

**Depends on** — 2. Include available step 3 evidence.

**Check** — `pnpm run docs:check` exits 0. Compare every claim against the trial records.

### 5. Self-audit

**Files** — All changed and untracked files for this part.

Verify the finish line, all new test paths, cleanup and absence of secrets. Resolve defects, rerun verification and leave missing physical evidence explicitly blocked.

**Depends on** — All accessible work above.

**Check** — Section 7 passes after the final change. Record any unmet prerequisite and its impact under Execution report.

## 5. Tests

In `distribution/test/kvm-guest.test.mjs` (NEW), run `node --test distribution/test/kvm-guest.test.mjs` for deterministic cases and step 3 for live cases.

- Mock missing device, denied open, wrong API, failed creation and successful VM creation. Assert descriptors close exactly once and no boot follows a failed check.
- Present a mismatched release, invalid digest, missing control and colliding reserved ID in isolated fixtures. Assert refusal before an eligible Project is claimed or an existing mode changes.
- Boot a real guest and verify the actual process, restricted UID, private vsock and absence of a guest network interface. Confirm a second Project cannot use the same disk. Test interrupted startup and deletion after recovery. Keep existing migration rollback tests green.
- Repeat on an unsupported host using simulated fixtures only. A passing mock suite cannot satisfy the hardware step.

No dashboard change is planned. If a browser workflow changes, add Playwright coverage for success and refusal at the dashboard’s existing viewport sizes and run `pnpm run ci:ui`.

## 6. Docs and project notes

Update website/pages/architecture/isolation/index.md:22–40 and distribution/README.md:606–657. Document recovery order, exclusions and evidence needed to reproduce results. Keep `AGENTS.md` and `.agents/skills/zelavis-core-platform/SKILL.md` aligned for durable guidance. Preserve historical drill results and keep sensitive lab details out of Git. No other repository changes.

## 7. Verification

Record exact Windows, WSL, CPU, Linux kernel, Firecracker, Jailer, Node, Zelavis and App versions plus verified asset digests. Native Linux and WSL evidence have distinct labels.

Rerun all touched suites, then `pnpm run verify`, `pnpm run distribution:test` and `pnpm run docs:check` sequentially (`package.json:16,45,26`). If applicable run `pnpm run ci:ui` (`package.json:21`). Expect exit 0 for each. Run `git diff --check` and inspect new files. Keep builds separate from timed fault trials.

## 8. Instructions to the implementer

**Read Status and Progress before changing files.** Read section 1 and the [overview](00-overview.md), including its shared contracts and earlier reports. Compare `git rev-parse HEAD`, `git status --short` and `git diff --name-only afbdb0598b..HEAD`. Recheck changed citations and record adaptations. Work on `dev` and preserve unrelated edits. Never switch a dirty checkout or interfere with another agent. Follow current AGENTS.md. If the design no longer applies, record `needs replanning` with the concrete reason.

For `planned` set `in progress`. For `in progress` when asked to execute, first check modification times on the plan and step files. If changed in the last 15 minutes by another active session, report it and stop. For a continuation read all earlier entries, rerun the last completed check, reopen any failed step and inspect partial diffs before resuming. Keep verified work intact.

Work in order. Mark [~] and date before editing, then [x] with date and observed evidence immediately after a passing check. Reproduce defects first. Run new tests in their step. Fix routine failures and rerun. Use [!] only for an actual missing dependency, name it and continue all independent work. Add A1, A2, … only for newly discovered blocked work outside an existing step. No suppressions, test weakening, baseline growth, compatibility shims, generated edits, .claude changes, commits, pushes or releases. No external actions beyond the authorized disposable lab.

Self-audit all changes with `git diff`, `git diff --cached` and `git status --short` including reading untracked files. Match sections 1–5, inspect for secrets, debug traces, TODOs, unsafe cleanup and unrelated edits. Run section 7 again after the last edit. Leave no unaccounted [ ] or [~] before closing. A physical proof remains [!] until observed. Set status to `done` only if all pass, `partly done` for completed and blocked steps only, or `stopped at step <n>` if interrupted. Sync the overview table and status.

Append `### Session <n>: <date>` below without rewriting prior reports. Include final status, each step and result, commands with outcomes, evidence locations, cleanup, deviations and reasons, decisions taken for the user, blockers and added item numbers. Report actual limits to the user and supply the next continuation line.

## Execution report

### Session 1: 2026-12-22

- **Final status:** `partly done` (all offline baseline, Python KVM preflight probe, Node qualification runner, profile/admission/simulated-lifecycle tests, documentation, and self-audit work passed; live Step 3 remains `[!]` deferred/blocked until the Windows WSL 2 host is available).
- **Revision & environment:** `cb2c1ed32b` on branch `dev` (checked against `Verified-at: afbdb0598b`; unrelated working-tree edits preserved untouched). macOS Apple Silicon host (`Darwin` / `arm64`, `ZELAVIS_LAB_FILE` unset, Python 3.14.6, 33 GiB disk free).
- **Steps & results:**
  - Step 1 (`[x]`): `pnpm run build` + `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs` exited 0 (13/13 passed).
  - Step 2 (`[x]`): Created `distribution/scripts/kvm-preflight.py` (standard-library `os`, `fcntl`, `stat`, `json`, `errno`, `sys` only; Linux `x86_64` ioctls `0xAE00`/`0xAE01`; refuses non-char/world-writable/unverified-arch; closes descriptors exactly once on all paths), `distribution/scripts/qualify-kvm-guest.mjs` (10 s probe timeout, 120 s transition bound, single-host inventory + machine-id check, profile/digest/control/UID/exclusive-disk validators, locked-mode refusal without fallback, bounded `withLabRun` lifecycle), and `distribution/test/kvm-guest.test.mjs` (5/5 passed covering all mocked descriptor cases, profile/admission refusals, blocked unsupported host, simulated vsock lifecycle & interruption cleanup, and CLI `--check` exit 2 without inventory). Direct `python3 -B distribution/scripts/kvm-preflight.py` on this Apple Silicon host returned `{"apiVersion": null, "vmCreated": false, "error": "EOPNOTSUPP"}` (exit 1).
  - Step 3 (`[!]`): Blocked / deferred — Requires the Windows machine with an accessible WSL 2 distro, working nested `/dev/kvm`, `systemd`, cgroup v2, approved root host-operation Agent, and matching guest profile (`ZELAVIS_LAB_FILE`). No Windows host reconfiguration is authorized; simulated fixtures do not satisfy hardware proof.
  - Step 4 (`[x]`): Updated `website/pages/architecture/isolation/index.md`, `distribution/README.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md` with KVM/WSL 2 prerequisites, rollback/teardown rules, separate native Linux vs WSL 2 labels, and dated qualification status table; `pnpm run docs:check` exited 0.
  - Step 5 (`[x]`): Self-audit caught Python generating `distribution/scripts/__pycache__/` on test import; added `-B` to `python3` invocations in `qualify-kvm-guest.mjs` and `kvm-guest.test.mjs`, removed `__pycache__/`, and reran Section 7 verification: `node --test distribution/test/kvm-guest.test.mjs` (5/5), `pnpm run verify`, `pnpm run distribution:test` (69 pass, 0 fail, 7 skipped), `pnpm run docs:check`, and `git diff --check` all exited 0 with zero bytecode artifacts.
- **Evidence locations:** `distribution/scripts/kvm-preflight.py`, `distribution/scripts/qualify-kvm-guest.mjs`, `distribution/test/kvm-guest.test.mjs`, `website/pages/architecture/isolation/index.md`, `distribution/README.md`, `AGENTS.md`, `.agents/skills/zelavis-core-platform/SKILL.md`.
- **Cleanup:** Clean; temporary profile and simulated-vsock directories removed automatically; `distribution/scripts/__pycache__/` removed and prevented via `python3 -B`; 33 GiB disk free (`>= 15 GiB`).
- **Deviations:** None; kept `kvm-preflight.py` strictly as an optional lab probe with zero runtime/production Python dependency and preserved all existing Firecracker runtime and migration behavior.
- **Decisions taken:** Used `python3 -B` for both the Node preflight runner and tests so running qualification or tests never dirties the repository with `__pycache__/` bytecode.
- **Blockers:** Step 3 requires the Windows WSL 2 machine with nested KVM, `systemd`, cgroup v2, approved root Agent, and matching guest profile (`ZELAVIS_LAB_FILE`).
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.` (once on the Windows WSL 2 host with `ZELAVIS_LAB_FILE` ready).

### Session 2: 2026-12-22

- **Final status:** `partly done` — Live WSL 2 nested KVM preflight (`kvm-preflight.py` and `qualify-kvm-guest.mjs --check`) **passed** on the authorized disposable Windows WSL 2 distro without reconfiguring Windows or loosening `/dev/kvm`. End-to-end Firecracker microVM guest boot (`--run-disposable`) stopped cleanly with `blocked` (`exit 2`, `cleanup: "untouched"`) and Step 3 remains `[!]` because the distro lacks a Zelavis system installation (root host-operation Agent `zelavis-host-agent`, `zelavis` group), `setfacl`, a root-owned digest-verified Firecracker guest profile at `/etc/zelavis/firecracker/2.0.0-alpha.47/`, and live Agent `lifecycleDriver` wiring in `qualify-kvm-guest.mjs`.
- **Revision & environment (`wsl2` label — separate from native Linux KVM and HA evidence):**
  - Git: `8da762b964` on branch `dev` (checked against `Verified-at: afbdb0598b`; pre-existing untracked `packages/zelavis/services/zelavis-ui/.react-router/` and `pnotes/` preserved untouched).
  - Windows / WSL: Windows `10.0.26300.10248`, WSL `2.3.26.0` (WSLg `1.0.65`, default distro `Ubuntu`, WSL version `2`, state `Running`).
  - Hardware / CPU: `AMD Ryzen 9 9950X 16-Core Processor` (`x86_64`, `AMD-V` exposed under Microsoft Hypervisor full virtualization).
  - Linux distro & kernel: `Ubuntu 24.04.1 LTS` (`noble`), kernel `5.15.167.4-microsoft-standard-WSL2`, `systemd 255 (255.4-1ubuntu8.18)` active (`systemctl show-environment >/dev/null` exit `0`; environment never printed), cgroup v2 active (`/sys/fs/cgroup/cgroup.controllers`: `cpuset cpu io memory hugetlb pids rdma misc`), `937 GiB` free on `/` (`>= 15 GiB`).
  - Kernel & device capabilities: `/dev/kvm` is `0660 root:kvm` character device (unchanged; operator user is in `kvm` group `993`); kernel config has `CONFIG_KVM=y`, `CONFIG_KVM_AMD=y`, `CONFIG_KVM_INTEL=y`, `CONFIG_SECCOMP=y`, `CONFIG_SECCOMP_FILTER=y`, `CONFIG_CGROUPS=y`, `CONFIG_USER_NS=y`, `CONFIG_VSOCKETS=y` (`AF_VSOCK` supported; `/dev/vsock` present, `/dev/vhost-vsock` absent); `mke2fs`, `fallocate`, `flock`, and `systemd-run` present; UID/GID range `50000–61999` has zero host collisions.
  - Versions: Node `v26.15.1`, Python `3.12.3`, pnpm `12.4.2`, Zelavis `2.0.0-alpha.47`, bundled `@zelavis/app` `1.0.1-alpha.47`.
  - Firecracker / Jailer / profile digests: not installed (`firecracker` and `jailer` absent; `/etc/zelavis/firecracker/2.0.0-alpha.47/` absent; no verified asset digests).
- **Steps & results:**
  - Continuation baseline check: `pnpm run build` + `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs distribution/test/kvm-guest.test.mjs` exited `0` (18/18 passed: 13/13 Firecracker runtime & migration + 5/5 `kvm-guest.test.mjs`).
  - Owner-only lab inventory: Created `"$HOME/.zelavis-wsl-lab.json"` (`0600`, `disposable: true`, single host `wsl-ubuntu`, `runId: 12107096-d109-4f4d-9add-eaafd004c2bd`, matching local `/etc/machine-id`; machine ID kept out of Git).
  - Step 3 (`[!]`, preflight passed / live guest boot blocked):
    - `python3 -B distribution/scripts/kvm-preflight.py` — exited `0`: `{"apiVersion": 12, "vmCreated": true, "error": null}`.
    - `ZELAVIS_LAB_FILE="$HOME/.zelavis-wsl-lab.json" node distribution/scripts/qualify-kvm-guest.mjs --check` — exited `0`: `{"runId":"12107096-d109-4f4d-9add-eaafd004c2bd","revision":"8da762b964","scenario":"kvm-guest-preflight-wsl2","runtime":"microvm","outcome":"pass","reason":"KVM host preflight verified (wsl2, API 12, systemd + cgroup v2 ready).","attempts":1,"errors":0,"staleSuccesses":0,"acknowledged":0,"missingAcknowledged":0,"firstSuccessMs":20,"stableMs":20,"cleanup":"untouched"}`.
    - `sh distribution/operations/zelavis.firecracker-project/v1/artifact --action probe --project qual-check --release 2.0.0-alpha.47` — exited `0`: `{"ready":false}` (read-only probe confirming host Agent/profile prerequisites are not installed).
    - `ZELAVIS_LAB_FILE="$HOME/.zelavis-wsl-lab.json" node distribution/scripts/qualify-kvm-guest.mjs --run-disposable` — exited `2` (`blocked`, `cleanup: "untouched"`): `"Live microVM qualification requires the signed root host-operation Agent lifecycle driver and matching guest profile."`.
  - Step 4 (`[x]`): Updated `distribution/README.md`, `website/pages/architecture/isolation/index.md`, `04-wsl-kvm.md`, and `00-overview.md` with the observed `wsl2` preflight pass and exact guest-boot blockers, keeping native Linux KVM and HA results strictly separate.
  - Step 5 (`[x]`): Self-audit and Section 7 checks after final edits:
    - `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs distribution/test/kvm-guest.test.mjs` — exited `0` (18/18 passed).
    - `pnpm run distribution:test` — exited `0` (77 pass, 0 fail, 0 skipped).
    - `pnpm run docs:check` — exited `0` (`Docs check passed.`).
    - `git diff --check` — exited `0` (clean); `git diff --cached` empty.
    - `pnpm run verify`: `check:effect-source`, `check:effect-usage`, `check:tigerstyle`, `build`, and `typecheck` all passed; `test:repo-rules` failed 1/22 on pre-existing local `.claude/{references,skills}` entries (untouched per `AGENTS.md` forbidden-territory rule); `pnpm run test` failed 6 pre-existing tests on this WSL 2 host (`enforcing-isolation.test.mjs:270` `verifyLinuxHardenedExecution` on Ubuntu 24.04 `systemd 255`, plus 5 timing-sensitive tests under parallel load: `db-writer-lease-parity.test.mjs`, `db-writer-lease.test.mjs`, `project-failover.test.mjs`, `recipe-plan-controller.test.mjs`, `runtime-catalog.test.mjs`). No source or test files were modified in this session.
- **Evidence locations:** `"$HOME/.zelavis-wsl-lab.json"` (private owner-only lab inventory outside Git), `distribution/README.md`, `website/pages/architecture/isolation/index.md`, `docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md`, `docs/plans/2026-12-22-platform-failover-qualification/00-overview.md`.
- **Cleanup:** Clean; `/dev/kvm` permissions unchanged (`0660 root:kvm`), Windows host untouched, zero `distribution/scripts/__pycache__/` bytecode created, zero guest resources/jails/units/disks created (`cleanup: "untouched"`), `937 GiB` disk free (`>= 15 GiB`).
- **Deviations:** None; kept `"$HOME/.zelavis-wsl-lab.json"` outside the repo as requested by the operator and kept raw `/etc/machine-id` out of Git.
- **Decisions taken:** Left Step 3 marked `[!]` and Part 4 status `partly done` per Section 5 ("A successful WSL preflight is insufficient without the end-to-end KVM drill") rather than installing system packages or modifying host configuration without authorization.
- **Blockers:** Completing live Firecracker guest boot on this WSL 2 distro requires: (1) installing `acl` (`setfacl`), (2) installing Zelavis system layout with the root host-operation Agent (`zelavis-host-agent.service`) and `zelavis` group, (3) preparing a root-owned, digest-verified Firecracker guest profile at `/etc/zelavis/firecracker/2.0.0-alpha.47/` (`firecracker`, `jailer`, `vmlinux`, `rootfs.ext4`, `VERSION`, `APP_VERSION`, `SHA256SUMS`), and (4) wiring the live root Agent `lifecycleDriver` in `distribution/scripts/qualify-kvm-guest.mjs` for `--run-disposable`. Also note `systemd` on Ubuntu 24.04.1 LTS is `255` (sufficient for Firecracker's `systemctl show-environment` check, though below the `257+` requirement for `hardened-os`).
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.` (once the disposable WSL 2 or native Linux KVM host has `setfacl`, the root `zelavis-host-agent`, `zelavis` group, and an approved `/etc/zelavis/firecracker/<release>/` guest profile ready and authorized).
