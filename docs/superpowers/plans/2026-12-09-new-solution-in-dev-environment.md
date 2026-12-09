# New empty solution in a connected dev environment — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "New solution in dev environment…" command that creates an empty solution in the connected dev environment and opens it live over the held develop session.

**Architecture:** Extend the held dev-session seam with `CreateSolution` (plexus-core surface → preload/IPC → main `DevelopSession`, which already has `client.CreateSolution`). Reuse `OpenFromEnvironmentFlow` by adding an optional "create first" step to its existing public `OpenByRef`, and a `RunNew()` that picks an environment + a new name (new env-only picker + `PromptText`), does an advisory collision check, then creates+opens.

**Tech Stack:** TypeScript, Electron (electron-vite), mural UI framework (`.mu`), vitest. Repo: Plexus (`apps/plexus` + `packages/plexus-core`).

**Spec:** `docs/superpowers/specs/2026-12-09-new-solution-in-dev-environment-design.md`

## Global Constraints

- **Layering (CLAUDE.md):** the `CreateSolution` seam is declared in plexus-core (dev-session surface) and implemented in apps/plexus main — same inversion as `SelectAuthoring`/`ListSolutions`. No upper-layer type crosses downward.
- **Coding conventions:** OOP (no free functions / module-level state); Allman braces (opening brace on its own line for every block); **no inline string literals** — hoist user-facing text and reused keys to `private static readonly` PascalCase constants; PascalCase public methods/interfaces; view-models extend `Observable`. Generated `*.mu.js` keep generator style.
- **`CreateSolution` is create-or-REPLACE.** Collision must be checked *before* calling it; the check is advisory (different connection), not a lock.
- **Seam signature:** dev-session seam keeps the client shape `CreateSolution(params: SolutionCreateParamsDto)` where `SolutionCreateParamsDto = { Name: string }`, returning `SolutionCreateResultDto = { Name: string; Created: boolean }` (no `Id`). The flow seam `IOpenFromEnvSession.CreateSolution(name: string)` wraps `{ Name: name }`.
- **Orphan decision:** on create-succeeds-then-open-fails, LEAVE the empty solution in the environment and surface the hoisted message "'<name>' was created in <env> but could not be opened — use Open from dev environment to open it." No `DeleteSolution` seam.
- **`name === id` for `SelectAuthoring`:** the existing open path passes the solution name as the SolutionId; `CreateSolution` returns no Id, so the new path passes the name too. Inherited assumption.

## Review Focus

- **Name collision (env already has that solution):** refused before any create; prior solution untouched. → Task 4 test.
- **Create succeeds but open fails:** empty solution left in env; the specific "created but could not be opened" message shown; prior local solution restored, session closed. → Task 2 test.
- **Environment not running/unreachable at create time:** clean error surfaced, no half-open session, prior solution intact. → Task 2 test.
- **Empty/whitespace name:** rejected client-side before any relay call. → Task 4 test.
- **Name prompt cancelled (`PromptText` → undefined):** no-op; nothing created, no session bound. → Task 4 test.

---

### Task 1: `CreateSolution` on the held dev-session seam

**Files:**
- Modify: `packages/plexus-core/src/renderer/modules/dev-session/dev-session-surface.ts` (add `'CreateSolution'` to the `RelayedRequest` union, ~line 6)
- Modify: `packages/plexus-core/src/renderer/modules/dev-session/ipc-dev-session.ts` (hand-written `CreateSolution` method, mirror `ListSolutions`)
- Modify: `apps/plexus/src/main/account/develop-session.ts` (hand-written `CreateSolution` via `this.serializer.Run`, mirror `ListSolutions`)
- Modify: `apps/plexus/src/shared/dev-session-api.ts` (`DevSessionChannel.CreateSolution = 'dev-session:create-solution'`)
- Modify: `apps/plexus/src/main/dev-session/dev-session-ipc.ts` (`ipc.handle(DevSessionChannel.CreateSolution, …)` with `DevSessionIpc.Obj` validator for `{ Name }`)
- Modify: `apps/plexus/src/preload/index.ts` (`CreateSolution` in the `devSession` bridge literal)
- Test: `apps/plexus/src/main/account/tests/develop-session.test.ts` (extend if present; else create)

**Interfaces:**
- Produces: `DevSessionRequests['CreateSolution']` and `IDevSessionBridge.CreateSolution` of shape `(params: { Name: string }) => Promise<{ Name: string; Created: boolean }>`; `DevelopSession.CreateSolution` and `IpcDevSession.CreateSolution` of the same shape. (`IDevSessionBridge extends DevSessionReplies`, so the preload literal is type-forced to add it.)

- [ ] **Step 1: Write the failing test** — `DevelopSession.CreateSolution` delegates to `client.CreateSolution` through the serializer.

```ts
it('CreateSolution routes { Name } through the client serializer', async () =>
{
    const client = FakeClient() // records CreateSolution calls, returns { Name, Created: true }
    const session = new DevelopSession(client)
    const result = await session.CreateSolution({ Name: 'alpha' })
    expect(client.calls).toContainEqual(['CreateSolution', { Name: 'alpha' }])
    expect(result).toEqual({ Name: 'alpha', Created: true })
})
```

- [ ] **Step 2: Run test to verify it fails** — `npm test -w @pragmatic-tech-ai/plexus -- develop-session` → FAIL (`CreateSolution` not a function / union missing).

- [ ] **Step 3: Implement across the six files** — add the union member, the two hand-written delegating methods (mirror `ListSolutions`), the channel enum member, the IPC handler (`host.Session.CreateSolution(DevSessionIpc.Obj(params))`), and the preload bridge entry. No new free functions; Allman braces.

- [ ] **Step 4: Run tests** — the new test PASSES; `npm run typecheck -w @pragmatic-tech-ai/plexus` and `-w @pragmatic-tech-ai/plexus-core` green (the type-forced bridge/interface members compile).

- [ ] **Step 5: Commit** — `feat(dev-session): add CreateSolution to the held develop session seam`.

---

### Task 2: Flow create-then-open primitive (`OpenByRef` optional create)

**Files:**
- Modify: `packages/plexus-core/src/renderer/modules/solution-explorer/services/open-from-environment-flow.ts` (add `CreateSolution(name)` to `IOpenFromEnvSession`; add optional `create` to `OpenByRef`; add orphan message constant)
- Test: `packages/plexus-core/src/renderer/modules/solution-explorer/services/tests/open-from-environment-flow.test.ts`

**Interfaces:**
- Consumes: `IOpenFromEnvSession` now includes `CreateSolution(name: string): Promise<unknown>`.
- Produces: `OpenFromEnvironmentFlow.OpenByRef(env: TargetRef, name: string, create?: boolean): Promise<void>` — when `create` is true, calls `session.CreateSolution(name)` between `session.Open(env)` and `session.SelectAuthoring(name)`; if a step AFTER a successful create fails, surfaces the hoisted `CreatedButNotOpened(name, env)` message (not the raw error) and rolls back via the existing `Abort`. Existing 2-arg callers unchanged.

- [ ] **Step 1: Write the failing tests**

```ts
it('OpenByRef with create inserts CreateSolution before SelectAuthoring', async () =>
{
    const session = FakeSession() // records ordered calls
    const flow = Flow({ session })
    await flow.OpenByRef(env, 'alpha', true)
    expect(session.order).toEqual(['Open', 'CreateSolution:alpha', 'SelectAuthoring:alpha'])
})

it('create succeeds then open fails: shows the created-but-not-opened message and rolls back', async () =>
{
    const session = FakeSession({ failAt: 'SelectAuthoring' })
    const manager = FakeManager({ baseline })
    const flow = Flow({ session, manager })
    await flow.OpenByRef(env, 'alpha', true)
    expect(surfaced).toContain("'alpha' was created") // the hoisted CreatedButNotOpened sentence
    expect(manager.ActiveSolution).toBe(baseline) // rolled back
    expect(session.closed).toBe(true)
})

it('create itself fails: surfaces the raw error, nothing left bound', async () =>
{
    const session = FakeSession({ failAt: 'CreateSolution' })
    const flow = Flow({ session, manager: FakeManager({ baseline }) })
    await flow.OpenByRef(env, 'alpha', true)
    expect(manager.ActiveSolution).toBe(baseline)
    expect(session.closed).toBe(true)
})
```

- [ ] **Step 2: Run tests to verify they fail** — `npm test -w @pragmatic-tech-ai/plexus-core -- open-from-environment-flow` → FAIL.

- [ ] **Step 3: Implement** — add `CreateSolution(name)` to `IOpenFromEnvSession`; add `create = false` param to `OpenByRef`; track a local `created` flag; in the inner `try`, `if (create) { await this.session.CreateSolution(name); created = true }` right after `session.Open(env)`; in the `catch`, `await this.Surface(created ? new Error(OpenFromEnvironmentFlow.CreatedButNotOpened(name, env.Name)) : e)` after the existing `CancelExpected()`/`Abort(baseline)`. Add `private static readonly CreatedButNotOpenedTemplate` + a `private static CreatedButNotOpened(name, env)` builder (no inline literal). Allman braces.

- [ ] **Step 4: Run tests** — PASS; `npm run typecheck -w @pragmatic-tech-ai/plexus-core` green.

- [ ] **Step 5: Commit** — `feat(open-from-env): optional create step with orphan-safe failure message`.

---

### Task 3: New-solution env picker

**Files:**
- Create: `packages/plexus-core/src/renderer/modules/solution-explorer/services/new-solution-target-dialog.ts`
- Modify: `packages/plexus-core/src/renderer/modules/solution-explorer/services/target-dialogs.resources.mu` (add a `DataTemplate [ DataType = NewSolutionTargetDialog ]` mirroring `PublishTargetDialog`'s, and the import)
- Test: `packages/plexus-core/src/renderer/modules/solution-explorer/services/tests/new-solution-target-dialog.test.ts`

**Interfaces:**
- Produces: `class NewSolutionTargetDialog extends TargetDialog` (mirror `PublishTargetDialog`): `Kind = TargetKind.Develop`; `TargetsFor(targets) = targets.Develop ?? targets.Contribute`; `ChoiceFor(environment) = { Environment: environment.Name, Source: environment.Ref.Source }` (**no `SolutionName`**); `IsReady()` = `super.IsReady()` (env + signed in, no solution). Hoisted `Title`/`SignInSentence`/`NoEnvironmentsSentence` constants.

- [ ] **Step 1: Write the failing tests**

```ts
it('ChoiceFor returns an env-only choice (no SolutionName)', () =>
{
    const d = new NewSolutionTargetDialog(account, dialogs)
    const choice = d.ChoiceForTest(envChoice) // expose via a thin test seam or protected-access helper
    expect(choice).toEqual({ Environment: envChoice.Name, Source: envChoice.Ref.Source })
    expect('SolutionName' in choice!).toBe(false)
})

it('Kind is Develop and TargetsFor prefers Develop then Contribute', () =>
{
    const d = new NewSolutionTargetDialog(account, dialogs)
    expect(d.TargetsForTest({ Develop: [a], Contribute: [b] })).toEqual([a])
    expect(d.TargetsForTest({ Contribute: [b] })).toEqual([b])
})
```

- [ ] **Step 2: Run tests to verify they fail** — FAIL (class missing). Follow the `contribute-target-dialog.test.ts` style for exposing protected members in tests.

- [ ] **Step 3: Implement** — mirror `PublishTargetDialog` (env-only). Constructor `(account, dialogs)`. Add the `.mu` `DataTemplate` + import next to the others. View-model extends `Observable` via `TargetDialog`.

- [ ] **Step 4: Run tests** — PASS; `npm run compile:mu` (via `pretest`) and `npm run typecheck -w @pragmatic-tech-ai/plexus-core` green.

- [ ] **Step 5: Commit** — `feat(picker): add env-only NewSolutionTargetDialog`.

---

### Task 4: `RunNew`, command, and wiring (end-to-end)

**Files:**
- Modify: `packages/plexus-core/src/renderer/modules/solution-explorer/services/open-from-environment-flow.ts` (add `RunNew()`/`RunNewOnce()`; new constructor deps: new-picker factory, `IEnvSolutionLister`, `IPromptService`; hoisted `AlreadyExistsTemplate`, `NewNamePromptLabel`)
- Modify: `packages/plexus-core/src/renderer/modules/solution-explorer/services/project-commands-service.ts` (`NewInEnvironmentCommand` getter + `CanExecute = CanOpenFromEnvironment`; construct the flow with the new deps in `OpenFromEnvironmentFlowInstance`)
- Modify: `apps/plexus/src/renderer/src/window/plexus-window.resources.mu` (bind the new command next to `OpenFromEnvironmentCommand`, ~line 71)
- Modify (if that surface is wanted): `packages/plexus-core/src/renderer/modules/solution-explorer/services/solution-explorer-service.ts` (re-expose the command, ~line 154)
- Test: `packages/plexus-core/src/renderer/modules/solution-explorer/services/tests/open-from-environment-flow.test.ts` (RunNew cases)

**Interfaces:**
- Consumes: Task 2's `OpenByRef(env, name, true)`; Task 3's picker; `IEnvSolutionLister.ListSolutions(env)`; `IPromptService.PromptText(label, initial?)` via `SolutionManagerService.PromptServiceKey`.
- Produces: `OpenFromEnvironmentFlow.RunNew(): Promise<void>` (re-entry-guarded like `Run`); `ProjectCommandsService.NewInEnvironmentCommand: ICommand`.

- [ ] **Step 1: Write the failing tests**

```ts
it('RunNew refuses a name that already exists in the environment', async () =>
{
    const lister = FakeLister({ [env.Name]: ['alpha'] })
    const flow = Flow({ picker: PickEnvThenName(env, 'alpha'), lister, session })
    await flow.RunNew()
    expect(surfaced).toContain('already') // hoisted AlreadyExists sentence
    expect(session.order).toEqual([]) // never bound/created
})

it('RunNew with a fresh name creates then opens', async () =>
{
    const lister = FakeLister({ [env.Name]: [] })
    const flow = Flow({ picker: PickEnvThenName(env, 'beta'), lister, session, manager })
    await flow.RunNew()
    expect(session.order).toEqual(['Open', 'CreateSolution:beta', 'SelectAuthoring:beta'])
})

it('RunNew rejects an empty/whitespace name before any relay call', async () =>
{
    const flow = Flow({ picker: PickEnvThenName(env, '   '), lister, session })
    await flow.RunNew()
    expect(session.order).toEqual([])
})

it('RunNew is a no-op when the name prompt is cancelled', async () =>
{
    const flow = Flow({ picker: PickEnvThenCancel(env), lister, session })
    await flow.RunNew()
    expect(session.order).toEqual([])
})
```

Plus, for the command:

```ts
it('NewInEnvironmentCommand canExecute matches CanOpenFromEnvironment', () =>
{
    expect(serviceWithDevSeams.NewInEnvironmentCommand.CanExecute()).toBe(true)
    expect(serviceWithoutDevSeams.NewInEnvironmentCommand.CanExecute()).toBe(false)
})
```

- [ ] **Step 2: Run tests to verify they fail** — `npm test -w @pragmatic-tech-ai/plexus-core -- open-from-environment-flow project-commands-service` → FAIL.

- [ ] **Step 3: Implement** — `RunNew`/`RunNewOnce`: guard re-entry (mirror `Run`/`RunOnce`), `TargetPickerFlow.Choose(newPicker)` for the env, return if undefined; `PromptText(NewNamePromptLabel)` for the name, trim + reject empty/undefined (no-op); `ListSolutions(env)`, refuse via hoisted `AlreadyExists(name)` if present; else `await this.OpenByRef(env, name, true)`. Add constructor deps + wire them in `OpenFromEnvironmentFlowInstance`. Add the command getter + `.mu` binding + optional re-expose. Hoist all literals. Allman braces.

- [ ] **Step 4: Run tests** — PASS; `npm run typecheck` and `npm test` green in both packages; `npm run build -w @pragmatic-tech-ai/plexus` compiles the `.mu`.

- [ ] **Step 5: Commit** — `feat(solution-explorer): New solution in dev environment command`.

---

## Verification (whole feature)

- `npm run typecheck` and `npm run test` green in `apps/plexus` and `packages/plexus-core`.
- Manual (dev app, connected to the `pragmatic-001` dev environment): run "New solution in dev environment…", enter a fresh name → empty solution opens live and appears in that environment's solution list; same name again → refused; made-up/stopped env → clean error, prior solution still active.
