# Create a project into a dev-environment solution — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make creating a project into the active solution work identically for local and dev-environment-origin solutions, and fix the related engine bug where an existing remote solution's nested members mis-route to local storage.

**Architecture:** The develop session is solution-scoped (`SelectAuthoring` + flat `{Path}` relative to the solution root). A member's storage is therefore the **solution storage scoped by the member's relative subpath**, not a storage rebuilt from an absolute URI. Introduce a `ScopedStorage` view in `todl-runtime`; use it for relative (titled-solution) member storage in the engine; add a "create into the active solution" path; make the Plexus New Project form + MCP flow origin-aware.

**Tech Stack:** TypeScript; todl engine (`D:\architecture-agent\todl`, 0.66.6) tested with `node:test`/`tsx`; Plexus (`packages/plexus-core`, `apps/plexus`) tested with vitest. todl is consumed by Plexus as a published package (`"*"`); a packed local build is installed for integration.

**Spec:** `docs/superpowers/specs/2026-12-10-create-project-remote-origin-design.md` (approved 2026-12-10). Refinement vs §5 of the spec: the fix needs **no `RemoteFileStorage` change** — `ScopedStorage` does the member-relative prefixing over the (verbatim-forwarding, solution-scoped) remote solution storage; `RemoteFileStorage.Root` stays a display label per the `IStorage` contract.

## Global Constraints

- **CLAUDE.md (all code):** OOP (no module-level free functions / state; behavior on classes). Allman braces. No inline string literals — hoist reused/user-facing strings to `private static readonly` PascalCase constants. Interfaces and public methods PascalCase. View-models extend `Observable` unless they need `MuralBase`'s dependency properties (`NewProjectDialogModel` already extends `MuralBase` — keep it). Strict layering: `todl-runtime → todl → mural/plexus-core → apps`; a lower layer never imports/knows a higher one; engine communicates up only via signals.
- **`IStorage` contract (todl-runtime/src/storage/storage.ts):** all paths are project-relative POSIX, `''` addresses the root; `Root` is opaque/display-only and **never parsed or joined**. The fix must honor this — the current engine bug is precisely that it joins `Root` strings.
- **Single active solution:** the agent edits only the one `ActiveSolution` (engine `IManager` exposes exactly one). "Create into the solution" means into the active titled solution.
- **Three repos, co-released.** `todl-runtime` (D:\architecture-agent\todl-runtime, Task 1) → `todl` (D:\architecture-agent\todl, Tasks 2–3) → Plexus (Tasks 4–8), all on branch `create-project-remote-origin`. `todl` consumes `todl-runtime` via a node_modules **junction** to its `dist` (rebuild todl-runtime dist and todl sees it — no pack needed between them). Plexus consumes **real copies** of both, so Task 4 packs + installs both. A real version bump + publish of todl-runtime/todl is an ops step outside this plan.
- **Do not weaken existing local behavior.** `ScopedStorage` over a local solution storage must be byte-for-byte behavior-preserving (same `Root`, same read targets, same `ResolveOsPath`, same `Watch`).

## Review Focus

- **Create into an untitled/ambient solution (no `Save` location).** Expected: a clear error outcome, never a corrupting write to a bogus root. Covered by Task 3 test `createProject into an untitled solution returns an error, writes nothing`.
- **A member/project name containing a path separator or `.`/`..`.** Expected: rejected (same guard as the engine's existing name validation), no traversal. Covered by Task 3 test `createProject rejects a name with a path separator`.
- **Duplicate member name (project already exists under the solution).** Expected: `FolderHasManifest`-style refusal, no overwrite. Covered by Task 3 test `createProject into the active solution refuses a name whose folder already has a manifest`.
- **Local arbitrary-folder create still works (regression).** The existing local New Project browse-to-any-folder path is unchanged. Covered by Task 3 test `createProject with an explicit absolute location keeps the existing local behavior` + Task 2 running the full todl suite.
- **Scoped local member storage keeps local-only capabilities.** `ResolveOsPath`/`Watch`/`Stat` still work on a titled local solution's member storage. Covered by Task 1 capability-forwarding tests + Task 2 test `a local titled solution's member storage still resolves an OS path`.

---

## Task 1: `ScopedStorage` view (todl-runtime)

**Repo:** `D:\architecture-agent\todl-runtime` (branch `create-project-remote-origin`). `IStorage`, the capability guards, and `FakeStorage` all live here — NOT in `todl`. `todl` consumes this package via a node_modules **junction** to this repo's `dist`, so after this task the todl-runtime dist must be rebuilt (Step 5) for `todl` (Task 2) to see `ScopedStorage`.

**Files:**
- Create: `todl-runtime/src/storage/scoped-storage.ts`
- Modify: `todl-runtime/src/index.ts` (add `export { ScopedStorage } from './storage/scoped-storage.js';` beside the existing `export { FakeStorage } from './storage/fake-storage.js';`). There is no `src/storage/index.ts` barrel — the package barrel is `src/index.ts`.
- Test: `todl-runtime/src/storage/tests/scoped-storage.test.ts`

**Interfaces:**
- Produces: `class ScopedStorage implements IStorage` with `static Of(inner: IStorage, prefix: string): IStorage` (returns `inner` unchanged when `prefix` is `''` or `'.'`; otherwise a new `ScopedStorage`). Every verb forwards to `inner` with the prefix prepended POSIX-style (`path === '' → prefix`; else `prefix + '/' + path`). `get Root()` returns `` `${inner.Root}/${prefix}` ``. Forwards optional capabilities when `inner` has them: `IWatchableStorage.Watch(prefixed, …)`, `ILocalFileAccess.ResolveOsPath(prefixed)`/`OpenExternal(prefixed)`, `IStatStorage.Stat(prefixed)` — using the existing `isWatchableStorage`/`isLocalFileAccess`/`isStatStorage` guards so a wrapped backend without them stays without them.
- Consumes: `IStorage` and the capability interfaces/guards from `./storage.js`.

- [ ] **Step 1: Write the failing tests** in `scoped-storage.test.ts` (`node:test` + `node:assert/strict`, over `FakeStorage`):
  - `Of returns the inner storage unchanged for an empty or '.' prefix`.
  - `each verb prepends the prefix` — seed a `FakeStorage`, wrap with `ScopedStorage.Of(fake, 'app')`, assert `WriteText('model.todl', x)` then the inner `fake` has key `app/model.todl`, and `ReadText('model.todl')` reads it back; `Exists`, `Delete`, `List('')` (lists under `app`), `CreateDirectory('')` (creates `app`), `Rename('a','b')` → inner `app/a`→`app/b`.
  - `Root is inner.Root joined with the prefix`.
  - `nested scoping composes` — `Of(Of(fake,'a'),'b').ReadText('f') → fake key 'a/b/f'`.
  - capability tests with a stub implementing `ILocalFileAccess`+`IWatchableStorage`+`IStatStorage`: `ResolveOsPath('f')` → inner called with `app/f`; `Watch('')` → inner watched at `app`; `Stat('f')` → `app/f`; and a plain `IStorage` stub stays non-watchable (`isWatchableStorage(scoped) === false`).
- [ ] **Step 2: Run tests to verify they fail** (from `D:/architecture-agent/todl-runtime`: `npx tsx --conditions=development --test src/storage/tests/scoped-storage.test.ts`). Expected: FAIL (module/class absent).
- [ ] **Step 3: Implement `ScopedStorage`** per the Interfaces block. Hoist the separator and the `'.'`/`''` sentinels to `private static readonly` constants.
- [ ] **Step 4: Run tests to verify they pass.** Expected: PASS.
- [ ] **Step 5: Build the package** (`npm run build` in `todl-runtime`) so `dist` carries `ScopedStorage` and `todl`'s junction picks it up. Expected: clean `tsc`.
- [ ] **Step 6: Commit** (`feat(storage): ScopedStorage — a prefix-scoped IStorage view`).

## Task 2: Engine uses `ScopedStorage` for relative member storage (todl)

**Files:**
- Modify: `todl/src/solution-services/solution-manager/engine/solution-manager-service.ts` (`OpenSolution` member factory; `memberStorageFor`).
- Test: `todl/src/solution-services/solution-manager/engine/tests/remote-member-routing.probe.test.ts` (the existing probe — **invert** its assertions to the fixed behavior) and additions in `open-project.test.ts`.

**Repo:** `D:\architecture-agent\todl`. Imports `ScopedStorage` from `@pragmatic-tech-ai/todl-runtime` (available via the junction once Task 1 Step 5 rebuilt todl-runtime dist).

**Interfaces:**
- Consumes: `ScopedStorage` from `@pragmatic-tech-ai/todl-runtime` (Task 1).
- Behavior change: for a **titled** solution, a member's storage is `ScopedStorage.Of(solution.Storage!, memberRelativePath)` — no `joinPosix(location, rel)`, no `CreateStorage` of a joined string. The **absolute/loose** branch (untitled solution, or a member path that `isAbsolute`) still uses `this.storages.CreateStorage(memberPath)` unchanged. `joinPosix` is retained only for any remaining non-member use (audit; if unused after this task, remove it and note so).

- [ ] **Step 1: Rewrite the probe test as a regression test.** In `remote-member-routing.probe.test.ts`, keep the faithful routing registry (shared remote server map for `dev-environment://`, per-location local store otherwise) and assert the **fixed** behavior:
  - Test A: after `OpenSolution('dev-environment://dev/orders')` with manifest member `app`, the member's storage reads hit the **server** map — `member.Storage.ReadText('model.todl')` returns the seeded server value; the member's `Storage.Root` is `orders/app`; and the registry's recorded locations contain **no** `dev-environment:/…` (collapsed) entry.
  - Test B deferred to Task 3 (create). Leave a `test.todo`/skip marker or move it; do not assert create here.
- [ ] **Step 2: Run to verify it fails** against current engine. Expected: FAIL (member currently reads local/empty).
- [ ] **Step 3: Implement.** In `OpenSolution`, change the member factory to `(rel) => ScopedStorage.Of(session.Storage!, rel)` (the just-built `Solution`'s storage). In `memberStorageFor`, change the relative branch to `return ScopedStorage.Of(solution.Storage!, memberPath)` (keep the `root === undefined || isAbsolute` branch returning `this.storages.CreateStorage(memberPath)`).
- [ ] **Step 4: Add a local-parity test** in `open-project.test.ts`: `a local titled solution's member storage still resolves an OS path` — build the service with a storage registry whose local storages implement `ILocalFileAccess`; `NewSolution('/work/sol')`, seed+`OpenProject('/work/sol/api')`, assert `isLocalFileAccess(member.Storage) === true` and `ResolveOsPath('model.todl')` ends with `/work/sol/api/model.todl`; and that `member.Storage.Root === '/work/sol/api'` (unchanged from before).
- [ ] **Step 5: Run the full todl suite** (repo test command). Expected: all green, including existing solution-manager tests (behavior-preserving for local).
- [ ] **Step 6: Commit** (`fix(engine): resolve titled-solution member storage via ScopedStorage (fixes remote member mis-routing)`).

## Task 3: Create a project into the active solution (todl)

**Files:**
- Modify: `todl/src/solution-services/solution-manager/engine/project-lifecycle.ts` (`CreateProjectSpec` + `CreateProject`).
- Possibly modify: `solution-manager-service.ts` if a `Save()`/active-solution hook is needed from the lifecycle (follow existing seams — `ProjectLifecycle` already holds `manager: IManager`).
- Test: `todl/.../tests/project-lifecycle.test.ts` and the create section of `remote-member-routing.probe.test.ts`.

**Interfaces:**
- `CreateProjectSpec.location` becomes **optional**. When `location` is provided → existing behavior (create at that absolute folder). When **omitted** → create a new member named `spec.name` **into the active titled solution**: `memberStorage = ScopedStorage.Of(solution.Storage!, name)`; refuse if no active solution or it is untitled (`!HasLocation`) with a new `CreateError.NoActiveSolution`; refuse if `memberStorage.Exists(PROJECT_MANIFEST_FILENAME)` (`FolderHasManifest`); `memberStorage.CreateDirectory('')`; `factory.createProject(memberStorage, name, bindings?)`; add the member with the **relative** path `name` and open it via the same `memberStorageFor` path (so it resolves through `ScopedStorage`); then persist the solution manifest (`Save`) so the member survives reopen; `Track`; return `{ created: true, member, folder: <solution-relative or display>, name, type }`. Name validation (empty / `[\\/]` / `.` / `..`) reuses the existing guard.
- Produces (for Plexus): `ProjectCommandsService.CreateProject` calls this with `location` omitted when targeting the active solution.

- [ ] **Step 1: Write failing tests** in `project-lifecycle.test.ts` (reuse that file's harness):
  - `createProject into the active titled solution creates a member under it and persists` — `NewSolution('/work/sol')`, `Save()`; `CreateProject({ type:'architecture', name:'newproj', bindings:{} })` (no location); assert outcome `created`, `ActiveSolution.Members` gained a member with `Ref.path === 'newproj'`, the factory wrote the manifest under `newproj/` in the solution store (not the root), and a `Save` persisted it (member present after a reopen or manifest reflects it).
  - `createProject into an untitled solution returns an error, writes nothing` — ambient/untitled active solution → `created:false`, error `NoActiveSolution`, store untouched.
  - `createProject rejects a name with a path separator`.
  - `createProject into the active solution refuses a name whose folder already has a manifest`.
  - `createProject with an explicit absolute location keeps the existing local behavior` (the current tests still pass; add one asserting the absolute path still routes as before).
- [ ] **Step 2: Add the remote-model create test** back in `remote-member-routing.probe.test.ts` (Test B, fixed): open the remote solution, `ProjectLifecycle.CreateProject({ type, name:'newproj', bindings:{} })` (no location), assert the new files landed under `newproj/` in the **server** map (keys `newproj/project.plexus`, `newproj/model.todl`), the member `Ref.path === 'newproj'`, and its storage reads hit the server under `newproj/`.
- [ ] **Step 3: Run to verify failure.** Expected: FAIL (location currently required; corruption today).
- [ ] **Step 4: Implement** the optional-`location` create path per Interfaces. Hoist any new messages/keys to constants; add `CreateError.NoActiveSolution`.
- [ ] **Step 5: Run the full todl suite.** Expected: green.
- [ ] **Step 6: Commit** (`feat(engine): create a project into the active solution (origin-agnostic)`).

## Task 4: Pack todl and install into Plexus (integration prerequisite)

**Files:** none in source; a build/install step. Plexus consumes **real copies** (not junctions) of both `@pragmatic-tech-ai/todl-runtime` (0.7.1) and `@pragmatic-tech-ai/todl` (0.66.6), so BOTH patched packages must be installed. (Listed separately because Tasks 5–7 depend on it.)

- [ ] **Step 1:** Build + pack both, in dependency order:
  - `todl-runtime`: `npm run build` then `npm pack` → `pragmatic-tech-ai-todl-runtime-0.7.1.tgz`.
  - `todl`: `npm run build` then `npm pack` → `pragmatic-tech-ai-todl-0.66.6.tgz`. (todl already sees the patched todl-runtime via its junction.)
- [ ] **Step 2:** In `D:\architecture-agent\Plexus`: `npm install <todl-runtime tgz> <todl tgz>` (installs both patched builds over the floated `"*"`). Then `npm run build --workspace=packages/plexus-core` to refresh dist.
- [ ] **Step 3:** Run `npm test --workspace=packages/plexus-core` and `--workspace=apps/plexus` to confirm a green baseline on the patched engine BEFORE the Plexus changes. Record any pre-existing failures. (If `npm install` re-floats `"*"` and drops the tarballs, prefer `npm install --save-exact <tgz>` or a temporary `file:` override; confirm the installed copy's behavior before proceeding.)

## Task 5: Origin-aware create in `ProjectCommandsService` (plexus-core)

**Files:**
- Modify: `packages/plexus-core/src/renderer/modules/solution-explorer/services/project-commands-service.ts` (`CreateProject`, `ValidateNewProject`).
- Test: `packages/plexus-core/src/renderer/modules/solution-explorer/services/tests/project-commands-service.test.ts`.

**Interfaces:**
- Consumes: `SolutionOriginRegistry` (plexus-core) to tell whether the active solution is remote-origin; `SolutionManagerService.ActiveSolution`; the engine `ProjectLifecycle.CreateProject` with optional `location` (Task 3).
- `CreateProject(data: NewProjectResult)`: when the active solution is **remote-origin** (origin registered for it), call the engine create with `location` **omitted** (into the active solution), ignoring any local `data.location`. When local, keep passing `data.location`. Add constants for any new messages.
- `ValidateNewProject(result)`: build the existence-check storage via the active solution's scheme-routed storage instead of forcing `StorageService.DefaultBackendId`. For the into-solution (remote) case, validate `ScopedStorage.Of(solution.Storage, result.name).Exists(PROJECT_MANIFEST_FILENAME)`; for local, the existing `CreateStorage(joinedFolder)` check (via the default/scheme-routed registry, not a hardcoded backend id).

- [ ] **Step 1: Write failing tests:** `CreateProject into a remote-origin active solution calls the engine with no location` (spy the lifecycle); `CreateProject local still passes the chosen location`; `ValidateNewProject uses the active solution's remote storage for a remote solution` (no `DefaultBackendId`); `ValidateNewProject flags an existing remote member name`.
- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement.** Resolve origin via `SolutionOriginRegistry.Key`; branch create + validation. Keep the single-home message constants.
- [ ] **Step 4: Run plexus-core suite.** Expected: green.
- [ ] **Step 5: Commit** (`feat(solution-explorer): origin-aware project create + validation`).

## Task 6: Origin-aware New Project form (plexus-core)

**Files:**
- Modify: `packages/plexus-core/src/renderer/projects/new-project-dialog-model.ts`.
- Modify as needed: the form template/resources that bind `Location`/`BrowseCommand` (`new-project` DataTemplate — find via `NewProjectDialogModel` bindings; e.g. in `apps/plexus/.../agent-chat.resources.mu` and any plexus-core project dialog resource).
- Test: `packages/plexus-core/src/renderer/projects/tests/new-project-dialog-model.test.ts` (create if absent; mirror existing VM tests).

**Interfaces:**
- `NewProjectDialogModel` gains a notion of a **fixed solution target** (constructor flag/param, e.g. `targetsActiveSolution: boolean` with the solution display name) supplied by `ProjectCommandsService.NewProjectFormFor` when the active solution is remote-origin. When set: the `Location`/Browse affordance is hidden/disabled (no `FileSystemService.OpenFolder`), `CanConfirm` no longer requires `Location`, and the produced `NewProjectResult.location` is empty/omitted (the engine creates into the active solution). When unset: today's local behavior (browse + Location required) is unchanged. Keep `MuralBase` (dependency properties in use).
- Consumes: `ProjectCommandsService.NewProjectFormFor` passes the flag based on origin.

- [ ] **Step 1: Write failing tests:** `a solution-targeted form does not require a location to confirm`; `a solution-targeted form produces a result with no local location`; `browse is unavailable when targeting a solution`; and a guard that `a normal (local) form still requires a location` (regression).
- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement** the flag + recompute/confirm/branch; hoist new labels to constants; update `NewProjectFormFor` to pass it. Adjust the form template to hide the Location row when solution-targeted.
- [ ] **Step 4: Run plexus-core suite** (+ rebuild dist for any `.mu` change). Expected: green.
- [ ] **Step 5: Commit** (`feat(projects): New Project form targets the active remote solution`).

## Task 7: MCP create_project flow carries origin (apps/plexus)

**Files:**
- Modify: `apps/plexus/src/renderer/src/modules/agent-chat/services/chat-sessions-service.ts` (`handleCreateProject`) and/or `apps/plexus/src/main/agent/plexus-mcp-server.ts` (the `create_project` tool schema/handler) so a remote active solution creates into it.
- Modify as needed: `apps/plexus/src/shared/agent-api.ts` (`CreateProjectPrefill` — `location` optional/ignored for remote).
- Test: `apps/plexus/.../tests/chat-sessions-service.test.ts` and `apps/plexus/src/main/agent/tests/plexus-mcp-server.test.ts`.

**Interfaces:**
- Consumes: Task 5/6 (`NewProjectFormFor` + `CreateProject` already branch on origin). The apps change is to ensure the card/form is built origin-aware and the tool does not demand a local `location` for a remote solution. The `create_project` tool `location` input stays optional; its description notes it is ignored when the active solution is from a dev environment (the project is created in that solution).

- [ ] **Step 1: Write failing tests:** `handleCreateProject builds a solution-targeted form when the active solution is remote`; MCP server test `create_project for a remote active solution returns the created member without a local location`.
- [ ] **Step 2: Run to verify failure.**
- [ ] **Step 3: Implement** the origin plumbing; update the tool description constant (single-home string).
- [ ] **Step 4: Run apps/plexus suite** (rebuild plexus-core dist first if its source changed). Expected: green.
- [ ] **Step 5: Commit** (`feat(agent): create_project targets the active dev-environment solution`).

## Task 8: Full-suite verification + end state

- [ ] **Step 1:** Rebuild `packages/plexus-core` dist; run `npm test --workspace=packages/plexus-core` and `--workspace=apps/plexus`; run the full todl suite. All green.
- [ ] **Step 2:** Confirm the inverted probe/regression tests (Task 2/3) assert the fixed behavior and pass.
- [ ] **Step 3:** Note in the final report that a real todl **version bump + publish** and the floated-`"*"` reinstall is the ops step to land this beyond the local packed install (Task 4).
