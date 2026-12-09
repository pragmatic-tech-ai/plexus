# New empty solution in a connected dev environment — design

Date: 2026-12-09
Status: draft (awaiting approval)
Repo: Plexus (`apps/plexus` + `packages/plexus-core`)

## Intent and why

From Plexus, while connected to a Development environment, the user wants to create a
brand-new **empty** solution that lives **in that environment** and have it **open
immediately, live, in the editor** over a held develop session — ready to author into,
with changes going to the environment (not a local-only project that is uploaded later).

Today this is not possible as a single action. The server-side capability exists
(`CreateSolution` on the develop relay), but the only caller is the separate "Upload to
dev environment…" flow, which requires a solution already saved to a local folder and
**rejects an empty file tree** on purpose. So a user connected to a dev environment has
no way to start fresh *in* that environment.

## Goals

- A user-facing command — "**New solution in dev environment…**" — available wherever
  "Open from dev environment" is available (same enablement conditions).
- The command: pick a connected Development environment, enter a new solution name,
  create an **empty** solution there, then open it **live** over the held develop session,
  exactly as opening an existing env solution does today.
- A name that already exists in the chosen environment is **refused** with a clear
  message (no silent overwrite), because `CreateSolution` is create-or-replace.
- On any failure, roll back cleanly to the prior active solution with no half-open
  session (reuse the existing flow's rollback/watcher guarantees).

## Non-goals

- Changing the "Upload to dev environment…" flow or relaxing its empty-tree guard
  (that was Approach B; deferred — "let's do A and take it from there").
- Any change to the environment server, the relay protocol, or `SelectAuthoring`'s
  contract (that was Approach C; rejected as too broad).
- Templates / seeded content. "Empty" means empty: whatever `CreateSolution` produces
  with no subsequent writes.
- Local-only "New project" behaviour (unchanged).

## Anti-goals (what would make this a failure even if it "works")

- A new command that **clobbers** an existing environment solution of the same name.
- Leaving a bound/held develop session open after a failed create (session leak), or a
  half-open state where the engine shows a solution that was never created.
- Duplicating the open-live machinery instead of reusing `OpenFromEnvironmentFlow`,
  causing the two paths to drift.

## Constraints

- **Layering (CLAUDE.md "the engine never calls up").** The create seam is *declared*
  in the lower UI-framework layer (`plexus-core` dev-session surface) and *implemented*
  by the desktop host (`apps/plexus` main) — the same inversion already used for
  `SelectAuthoring`/`ListSolutions`. No upper-layer type crosses downward.
- **Workspace coding conventions** apply to all new/edited code: OOP (no free
  functions/module state; behaviour on classes), Allman braces, no inline string
  literals (hoist user-facing text and reused keys to `private static readonly`
  PascalCase constants), PascalCase public methods/interfaces, view-models extend
  `Observable` not `MuralBase`. Generated `*.mu.js` keep their generator style.
- **`CreateSolution` is create-or-REPLACE** (last-writer-wins; server clears and
  re-seeds the root). Collision must be caught *before* calling it.
- The held develop session must be **bound to the environment** (`session.Open(env)`)
  before `CreateSolution` / `SelectAuthoring` are valid.

## Approaches considered

**A (chosen). Extend the held dev session with `CreateSolution`; add a "New solution in
dev environment…" command that reuses the live-open flow.**
Add `CreateSolution` to the dev-session surface (preload bridge → IPC → main
`DevelopSession`, which already has `client.CreateSolution`). A new command picks an
environment + a new name, then on one held session runs
`Open(env)` → `CreateSolution(name)` → `SelectAuthoring(name)` →
`OpenSolution(dev-environment://env/name)`, reusing `OpenFromEnvironmentFlow`'s
registry/rollback/watcher. *Chosen: lives where solutions already open live, one
connection does create+open, proven rollback path, clean layering.*

**B. Create via `UploadService` with an empty tree, then open live.** Relax the
empty-tree guard, create through the upload relay, then run the normal open flow.
*Rejected for now: two separate relay connections (create on one, open on another), an
"upload" that uploads nothing reads oddly, and the empty guard is deliberate. Deferred
per the user — may revisit the guard separately.*

**C. Combined "create-and-select" on the relay/engine.** Make `SelectAuthoring`
create-if-missing (or add `CreateAndSelect`) in the protocol + environment server.
*Rejected: changes server/protocol semantics cross-repo and alters `SelectAuthoring`
for every caller — disproportionate.*

## The how (decided parts)

Wiring confirmed by reading the code:

1. **Dev-session seam — add `CreateSolution`.** The dev-session channels are **hand-listed
   in six places** (the `RelayedRequest` union only generates the *type* contract via mapped
   types — it does NOT auto-wire any call site; every site is written by hand). All six must
   be edited:
   - `packages/plexus-core/src/renderer/modules/dev-session/dev-session-surface.ts` (~line 6):
     add `'CreateSolution'` to the `RelayedRequest` union. It is a normal `PragmaticClient`
     request/reply:
     `CreateSolution(params: SolutionCreateParamsDto): Promise<SolutionCreateResultDto>`,
     where `SolutionCreateParamsDto = { Name: string }` and `SolutionCreateResultDto =
     { Name: string; Created: boolean }` (note: **no `Id` returned**). Keep it mapped — do
     NOT special-case it like `SelectAuthoring`. **Decided (see §Seam signature):** the seam
     method keeps the client's `(params: { Name })` shape; the *flow* wraps the name.
   - `packages/plexus-core/src/renderer/modules/dev-session/ipc-dev-session.ts` (~line 190):
     add a hand-written `public async CreateSolution(params)` delegating to
     `this.bridge.CreateSolution(params)` (TS will not synthesise it from the union; a missing
     body fails typecheck with "class incorrectly implements interface").
   - `apps/plexus/src/main/account/develop-session.ts` (`DevelopSession`, ~line 224): add a
     hand-written `CreateSolution(params)` routed through `this.serializer.Run(...)` so it is
     ordered with other session calls.
   - `apps/plexus/src/shared/dev-session-api.ts` (~line 48): add
     `CreateSolution = 'dev-session:create-solution'` to the `DevSessionChannel` enum.
   - `apps/plexus/src/main/dev-session/dev-session-ipc.ts` (~line 57): add an
     `ipc.handle(DevSessionChannel.CreateSolution, …)` **with an `Obj`-style argument
     validator for the `{ Name }` payload** (every arg is validated here).
   - `apps/plexus/src/preload/index.ts` (~line 243): add
     `CreateSolution: (...args) => RelayBridge.Call(DevSessionChannel.CreateSolution, ...args)`
     to the `devSession` bridge literal.

   ### Seam signature (resolves the §1/§2 contradiction)
   The seam stays the client shape `CreateSolution(params: { Name: string })` (mapped, not
   special-cased). `IOpenFromEnvSession.CreateSolution(name: string)` is the ergonomic flow
   seam; its implementation wraps `{ Name: name }`. So the flow calls
   `session.CreateSolution(name)` and the dev-session surface receives `{ Name }`.

2. **Flow — extend `OpenFromEnvironmentFlow`.**
   - Add `CreateSolution(name: string)` to its `IOpenFromEnvSession` interface (impl wraps
     `{ Name: name }`).
   - The shared "open live" tail is **already** `OpenByRef(target, solutionName)`
     (`open-from-environment-flow.ts:105-146`) — it does NOT assume a pre-existing solution
     (`ReplaceCurrentDevSolution` operates on the *currently active* solution being replaced;
     the watcher and `registry.ExpectOpen` key off the `dev-environment://` location, which is
     identical for a new solution). `OpenByRef` is **public and already reused** by
     `OpenSolutionByRef` (`project-commands-service.ts:160`, the MCP path), so DO NOT change
     its signature. Instead thread an **optional create step**: add an optional
     `create?: boolean` (or a small `OpenByRef`/`CreateByRef` pair) so the new path inserts
     `session.CreateSolution(name)` between `session.Open(env)` (line 119) and
     `session.SelectAuthoring(name)` (line 120), leaving the existing caller untouched.
   - `RunNew()` (parallel to `Run()`) drives the new picker, then calls that create+open path.
     Share the re-entry guard and active-solution watcher with `Run()`.
   - **`name === id` assumption (inherited).** `SelectAuthoring` takes a `SolutionId`, but the
     existing open path passes the solution **name** as the id, and `CreateSolution`'s result
     carries no `Id`. So `RunNew` likewise passes the name as the id — same assumption the
     open path already relies on. Stated here so it is a known, not a surprise.

3. **Create-succeeds-then-open-fails (orphan handling).** `CreateSolution` is create-or-
   replace, so once it returns, an **empty solution exists in the environment**. If a later
   step (`SelectAuthoring`/`OpenSolution`) fails, `Abort` restores the prior local solution
   and closes the session, but the empty solution **remains in the environment** — it is not a
   corrupt orphan, it is a real (empty) solution the user can open with "Open from dev
   environment". **DECIDED (user, 2026-12-09): leave it** and word the failure as a hoisted
   message: "'<name>' was created in <env> but could not be opened — use Open from dev
   environment to open it." No `DeleteSolution` seam is built.

4. **Collision check (advisory).** Before `Open`/`CreateSolution`, list the environment's
   solutions (`EnvSolutionLister.ListSolutions(env)`) and, if the name is taken, refuse with a
   hoisted message (`AlreadyExistsMessage`) without binding a session. **Caveat:** the lister
   runs on the *separate env-solutions relay*, create/open on the *held dev session* — two
   connections, so there is a TOCTOU window and (since `CreateSolution` is create-or-replace)
   the check is **advisory, not a hard guarantee** against clobbering. Acceptable: it stops the
   common accidental-overwrite case; it is not a lock.

5. **Command + enablement.**
   - `ProjectCommandsService`: add `_newInEnvironmentCommand` getter ("New solution in dev
     environment…"), CanExecute = the existing `CanOpenFromEnvironment()` guard, invoking
     `OpenFromEnvironmentFlowInstance().RunNew()`. Label hoisted to a `private static readonly`.
   - Bind it in markup next to the existing command: the "Open from dev environment" command is
     wired in `apps/plexus/src/renderer/src/window/plexus-window.resources.mu` (~line 71,
     `$service(ProjectCommandsService).OpenFromEnvironmentCommand`) and re-exposed on
     `solution-explorer-service.ts` (~line 154). Add a parallel getter + `.mu` entry, and the
     `SolutionExplorerService` re-expose if that surface is also wanted.

6. **Picker + name prompt (new code — no existing picker fits).** No existing picker selects an
   env and prompts a *new* name: `OpenFromEnvDialog` forces an **existing** solution
   (`IsReady()` requires `selectedSolution !== undefined`; `ChoiceFor` returns undefined
   without one), and `TargetDialog` is abstract. **Plan:** a concrete `TargetDialog` subclass
   for env selection only (implementing `Title`/`Kind`/`SignInSentence`/`NoEnvironmentsSentence`/
   `TargetsFor`/`ChoiceFor`), then the real `IPromptService.PromptText(label, initial)` seam
   (as `solution-commands-service.ts:119` uses) for the new name. `RunNew` composes env-pick +
   name-prompt itself rather than overloading `TargetChoice.SolutionName`. View-models extend
   `Observable`, per workspace convention.

## What's left to the builder

- **Name validation:** there is **no reusable client-side solution-name validator**
  (name validity lives in the engine rename path as `RenameError.Invalid` and in the env
  server as `GraphErrorCode.NameInvalid = -32042`, neither exposed as a predicate). Plan:
  trim + non-empty on the client, then let `CreateSolution` fail and map the relay
  sentence. Do not expect a `ValidateSolutionName` helper.
- **Picker subclass details:** the concrete `TargetDialog` subclass fields and exact
  prompt wording — compose to match existing dialog conventions.
- **Tests:** unit-test `RunNew` (success; name-collision refusal; **create succeeds but
  open fails → prior solution restored, session closed, failure worded per the orphan
  decision**), the `DevelopSession.CreateSolution` delegation/serialization, and the
  command's enablement. Follow the existing `open-from-environment-flow` /
  `upload-service` test styles.

## Calls made during review (builder-check resolutions)

- Seam signature: `CreateSolution(params: { Name })` kept mapped (not special-cased); the
  flow seam `IOpenFromEnvSession.CreateSolution(name)` wraps it. (Resolves the §1/§2
  contradiction.)
- Wiring is hand-listed across **six** named files (not auto-derived from the union); all
  enumerated in §1.
- Reuse via an **optional create step** on the existing public `OpenByRef`, not a signature
  break (it has a second caller, the MCP path).
- Collision check is **advisory** (two connections, create-or-replace), stated as such.
- `name === id` for `SelectAuthoring` is an inherited assumption, stated.
- Picker: a **new** concrete `TargetDialog` subclass + `PromptText` is required; no existing
  picker fits.

## Resolved decision (was the user's to make)

- **Orphan handling** (§3 of "The how"): on create-succeeds-then-open-fails → **leave** the
  empty solution in the environment and word the error to say so. No `DeleteSolution` seam.
  (Decided 2026-12-09.)

## Verification

- `npm run typecheck` and `npm run test` green in `apps/plexus` and `packages/plexus-core`.
- Manual (dev app, connected to the `pragmatic-001` dev environment): run "New solution in
  dev environment…", enter a fresh name → empty solution opens live and appears in the
  environment's solution list; retrying the same name → refused; a made-up/broken env →
  clean error, prior solution still active.
