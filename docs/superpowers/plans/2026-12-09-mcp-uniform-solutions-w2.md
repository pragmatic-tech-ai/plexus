# Uniform TODL-Solution MCP Actions — Wave 2 (reach: open / create / close) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent reach solutions it did not open by hand — `open_solution` (by local path or `dev-environment://` ref, replacing the active solution), `create_solution` (local project-create or remote env create-or-replace), and `close_solution` (close the active solution, releasing a held dev session) — each consequential action gated by a reusable heavy-confirmation card.

**Architecture:** Two tool shapes on the existing MCP round-trip. (1) **Card tools** (`open_solution`, `create_solution`) mirror the existing `propose_model_patch`/`create_project` path: a `PlexusMcpServer` handler mints an id, emits a tagged `AgentEvent` and blocks with NO timeout; `agent.ts` forwards over IPC; `ChatSessionsService` (its single `onEvent` listener) routes the event through `ChatSession.apply` to a per-tool handler that builds a **shared `ConfirmActionCard`** in the transcript; the user's Accept/Reject runs the action and replies, unblocking the tool. (2) **No-card tool** (`close_solution`) mirrors W1's `FilesService`: a root-eager renderer `ServiceBase` subscribes to `onEvent`, performs the action immediately, and replies. Opens/creates call DOWN into `plexus-core` (`ProjectCommandsService`, `OpenFromEnvironmentFlow`) and `window.api.envSolutions`; no `todl`/`todl-runtime` engine change.

**Tech Stack:** TypeScript, Electron (main + renderer + preload IPC), `@modelcontextprotocol/sdk`, zod, `@pragmatic-tech-ai/{todl,plexus-core,pragmatic-protocol}`, Mural (`MuralBase`/`RelayCommand`/`.mu` `DataTemplate`); Vitest.

**Spec:** `docs/superpowers/specs/2026-12-09-mcp-solution-services-design.md` (W2 = "reach"; tool catalog `open_solution`/`create_solution`/`close_solution`; two-tier gating, heavy card modeled on `ModelPatchCard`).

## Global Constraints

- **OOP only** — every function is a class method/static; NO module-level free functions or module state.
- **Allman braces**; **PascalCase** for all interfaces and public methods. (Block-bodied arrow functions stay INLINE — do not move their `{` to a new line.)
- **No inline string literals** — every tool name, `AgentEventKind`, `AgentChannel` value, IPC channel value, and every user-facing card string (title/detail/consequence/result labels) is a hoisted `private static readonly` constant / enum member. Tool-name + qualified constants live beside the existing ones in `apps/plexus/src/shared/agent-api.ts` (`CREATE_PROJECT_TOOL_NAME` is at agent-api.ts:135); per-tool API types may get their own `shared/*-api.ts` mirroring `shared/model-patch-api.ts`, or live in `agent-api.ts` — match whichever the W1 tools used.
- **Layering** — app/plexus-core may call DOWN into engine/relay seams only; upward notification stays signal-only. **No `todl`/`todl-runtime` change in W2** (`OpenSolution`/`CloseSolution`/`CloseProject`/`ProjectLifecycle.CreateProject`/relay `CreateSolution` all already exist). Renderer MCP handlers live under `apps/plexus/src/renderer`; the non-interactive open/create logic they call lives in `packages/plexus-core/src/renderer/.../solution-explorer/services`.
- **View models extend `MuralBase`** only when they need the dependency-property system — the confirmation card binds to a `.mu` template via DPs, so it extends `MuralBase` (like `ModelPatchCard`), NOT `Observable`.
- **SolutionRef** = a member/project path string (local path, or `dev-environment://<env>/<name>` per `DevEnvironmentLocation`). `open_solution`'s `ref` targets a solution to open; `close_solution`'s optional `ref` is a GUARD that must match the active solution.
- **Single-active-solution** — `open_solution` REPLACES `IManager.ActiveSolution` (the engine fires its own dirty-discard `ConfirmAsk`); `close_solution` closes it. There is no concurrent multi-solution state.
- **Heavy gating, no "always"** — `open_solution` and `create_solution` surface a per-call `ConfirmActionCard` (Accept/Reject); they are added to `agent.ts` `allowedTools` so the card — not the `approve_tool` hook — is their confirmation. `close_solution` is ungated (design gate "—") and also allow-listed. NO persistent allow-always for any of them.
- **Tests** — Vitest; place at `.../tests/*.test.ts`. Main-process tool tests mirror `apps/plexus/src/main/agent/tests/plexus-mcp-server-*.test.ts`; root-service tests mirror `apps/plexus/src/renderer/src/services/workspace/tests/solutions-info-service.test.ts`; card/handler tests mirror existing agent-chat tests; the open integration test mirrors `apps/plexus/src/renderer/src/tests/open-from-env.integration.test.ts`; plexus-core flow tests mirror `packages/plexus-core/src/renderer/modules/solution-explorer/services/tests/open-from-environment-flow.test.ts`. Run from `apps/plexus`: `npx vitest run <path>` (renderer/main). plexus-core tests run from `packages/plexus-core`: `npx vitest run <path>`.

## Wiring checklist A — NO-CARD round-trip tool (Task 2, `close_solution`; identical to W1's `files`)

1. `agent-api.ts`: add `AgentEventKind.<X>`, `<X>Request`/`<X>Result` interfaces, `<X>Event` + union arm, `AgentChannel.<X>Result`, `IAgentApi.<x>Result(result): Promise<void>`; tool `_NAME`/`_QUALIFIED` constants.
2. `plexus-mcp-server.ts`: `private readonly pending<X> = new Map<string, (r: <X>Result) => void>()`; `public resolve<X>(result)`; `private request<X>(sessionId, …): Promise<<X>Result>` (mint id, no-sink early error, `set` BEFORE `emit`, `timeoutMs` guard — a direct action, so it times out like `files`); register in `buildServer`; drain in `close()`.
3. `agent.ts`: `ipcMain.handle(AgentChannel.<X>Result, (_e, r) => mcpServer.resolve<X>(r))`; add `<X>_QUALIFIED` to `allowedTools` (agent.ts:74-75).
4. `apps/plexus/src/preload/index.ts`: add `<x>Result` to the `agent` bridge object.
5. Renderer service: a root-eager `ServiceBase` subscribing via `this.agent.onEvent`, matching `event.Kind`, replying via `window.api.agent.<x>Result(...)`. Register in BOTH `apps/plexus/src/renderer/src/app.mu` (service list, by `SolutionsInfoService` ~:519) and `apps/plexus/src/renderer/src/main.js` (eager `app.Services.get(<Svc>.Key)` ~:161).

## Wiring checklist B — CARD round-trip tool (Tasks 4, 6; mirrors `propose_model_patch`/`create_project`)

1. `agent-api.ts`: add `AgentEventKind.<X>`, `<X>Request` (the event payload the card previews), `<X>Result` (the decision/outcome the tool returns), `<X>Event` + union arm, and `IAgentApi.<x>Result(result): Promise<void>`. Tool `_NAME`/`_QUALIFIED` constants. (Follow whatever channel convention the W1/existing tools used — `propose_model_patch` has its own `ModelPatchChannel`; the W1 tools reuse `AgentChannel.*Result`. Match one, don't invent a third style needlessly.)
2. `plexus-mcp-server.ts`: `pending<X>` map; `public resolve<X>(result)`; `private request<X>(sessionId, …): Promise<<X>Result>` that emits the event and blocks with **NO timeout** (a human reviews the card — mirror `requestModelPatch`/`requestCreateProject`, NOT `requestFiles`); on no sink, resolve to a cancelled/rejected result so the round-trip still completes; register in `buildServer`; drain in `close()` resolving each pending with a cancelled/rejected result.
3. `agent.ts`: `ipcMain.handle(... result channel ...)`; add `<X>_QUALIFIED` to `allowedTools`.
4. `preload/index.ts`: add the result bridge method.
5. `agent-chat` renderer: special-case `AgentEventKind.<X>` in `ChatSession.apply` (chat-session.ts ~:253) → `this.callbacks.<x>(this.sessionId, event.Request, this.reducer)`; add `<x>` to `ChatSessionCallbacks`; implement the callback in `ChatSessionsService.callbacks()` (~:176) → a `handle<X>(sessionId, req, reducer)` that builds a `ConfirmActionCard` (Task 1), wires Accept→perform-action→`agent.<x>Result(...)`+`reducer.releasePending(id)` and Reject→`agent.<x>Result({cancelled})`+`releasePending`, and `reducer.addPendingCard(id, card)`.

## Review Focus

- **`open_solution` on an unresolvable / offline / signed-out ref** → clean `{ opened:false, error }`, no throw; the active solution is UNCHANGED and any partially-held dev session is released (the flow's `Abort`/watcher). → Tasks 5, 6.
- **`open_solution` while the current solution is dirty** → the engine's `canReplace()` discard `ConfirmAsk` still fires; it is NOT bypassed or auto-discarded. → Tasks 5, 6.
- **`create_solution` remote is create-or-REPLACE (last-writer-wins)** → the confirm card's consequence text explicitly warns it overwrites an existing solution of that name. → Task 4.
- **Reject on any heavy card** → the tool returns `{ created:false/opened:false, cancelled:true }`, NO action runs, the card shows rejected, the pending card is released. → Tasks 4, 6.
- **`close_solution` with nothing open, or a `ref` that does not match the active solution** → clean error/no-op, not a crash; a dirty active solution still triggers the engine discard prompt on close. → Task 2.
- **A failed remote `create_solution`/`open_solution` must not leak a relay connection** → the one-shot closes its client in `finally`; the open flow releases the held `DevelopSession`. → Tasks 3, 5, 6.

---

### Task 1: `ConfirmActionCard` — reusable heavy-confirmation card

The single confirmation card component the spec calls for ("heavy-confirmation card component, model on `ModelPatchCard`"), reused by `open_solution`, `create_solution`, and (W4) `run_test`/`contribute_graph`/`deploy_application`. A `MuralBase` VM + one `DataTemplate`. Unit-testable standalone (no tool wired yet).

**Files:**
- Create: `apps/plexus/src/renderer/src/modules/agent-chat/services/confirm-action-card.ts`
- Modify: `apps/plexus/src/renderer/src/modules/agent-chat/agent-chat.resources.mu` (import + `DataTemplate [ DataType = ConfirmActionCard ]`, copy the `ModelPatchCard` template at ~:346-373)
- Test: `apps/plexus/src/renderer/src/modules/agent-chat/services/tests/confirm-action-card.test.ts`

**Interfaces:**
- Produces: `export class ConfirmActionCard extends MuralBase`, constructed `(args: { id: string; title: string; detail?: string; consequence?: string }, onDecision: (decision: ConfirmActionDecision) => void | Promise<void>)`. Registered DPs (via `MuralBase.RegisterProperty`, mirror `ModelPatchCard` lines 12-23): `Title`, `Detail`, `Consequence`, `IsPending`, `IsDone`, `IsRejected`, `ResultText`, and `AcceptCommand`/`RejectCommand` (`RelayCommand`). A `private settled` guard makes accept/reject idempotent. Public `ShowResult(text: string): void` (flip `IsPending→IsDone`, set `ResultText`) and `ShowRejected(): void` for the handler to call after the action.
- Consumes: `enum ConfirmActionDecision { Accept = 'accept', Reject = 'reject' }` (hoist — new, in the card's api or `agent-api.ts`); `MuralBase`, `RelayCommand` from the mural framework (same imports `ModelPatchCard` uses).

- [ ] **Step 1: Write the failing test** `confirm-action-card.test.ts`:
```ts
test('AcceptCommand invokes onDecision(Accept) once and leaves the card pending until ShowResult', () => {
    const calls: ConfirmActionDecision[] = []
    const card = new ConfirmActionCard({ id: 'c1', title: 'T', detail: 'D', consequence: 'C' }, (d) => { calls.push(d) })
    ;(card.get_property_value(ConfirmActionCard.AcceptCommandKey) as ICommand).execute(undefined)
    expect(calls).toEqual([ConfirmActionDecision.Accept])
    expect(card.get_property_value(ConfirmActionCard.IsPendingKey)).toBe(true)
    card.ShowResult('done'); expect(card.get_property_value(ConfirmActionCard.IsDoneKey)).toBe(true)
})
test('RejectCommand invokes onDecision(Reject), flips IsRejected, and is idempotent', () => { /* execute Reject twice → one call, IsRejected true */ })
```
(Read `model-patch-card.ts` first for the exact `RegisterProperty`/`set_property_value`/`RelayCommand` idiom and the `*Key` static DP handles; match it.)
- [ ] **Step 2: Run → FAIL** (`ConfirmActionCard` undefined). `cd apps/plexus && npx vitest run src/renderer/src/modules/agent-chat/services/tests/confirm-action-card.test.ts`.
- [ ] **Step 3: Implement** `ConfirmActionCard` mirroring `ModelPatchCard` (DP registration, `accept()`/`reject()` with the `settled` guard, commands wired in the ctor). Add the `DataTemplate` to `agent-chat.resources.mu`: bind `$Title`, `$Detail`, `$Consequence` (consequence styled as a warning), an Accept/Reject button row visible on `$IsPending` (reuse `@CompactButton`), a `$ResultText` row on `$IsDone`, a "Rejected" label on `$IsRejected` — copy the `ModelPatchCard` template structure.
- [ ] **Step 4: Run → PASS.**
- [ ] **Step 5: Commit** — `feat(agent): reusable ConfirmActionCard for heavy MCP confirmations`

---

### Task 2: `close_solution` tool (no card)

Closes the active solution via `SolutionManagerService.CloseSolution()`. If opened from an environment, the existing `OpenFromEnvironmentFlow` active-solution watcher auto-releases the held `DevelopSession` when the dev solution drops — no explicit session close needed. Optional `ref` is a guard that must match the active solution. Member-drop (`CloseProject`) is out of W2 scope (see self-review).

**Files:**
- Modify: `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts` (Wiring checklist A)
- Create: `apps/plexus/src/renderer/src/services/workspace/solution-close-service.ts`
- Modify: `apps/plexus/src/renderer/src/app.mu` (register), `apps/plexus/src/renderer/src/main.js` (eager get)
- Test: `apps/plexus/src/main/agent/tests/plexus-mcp-server-close-solution.test.ts`, `apps/plexus/src/renderer/src/services/workspace/tests/solution-close-service.test.ts`

**Interfaces:**
- Produces: `CLOSE_SOLUTION_TOOL_NAME='close_solution'`, `CLOSE_SOLUTION_TOOL_QUALIFIED`; `interface CloseSolutionRequest { id: string; ref?: string }`; `interface CloseSolutionResult { id: string; closed: boolean; error?: string }`; `AgentEventKind.CloseSolution`; `AgentChannel.CloseSolutionResult`; `IAgentApi.closeSolutionResult`. Class `SolutionCloseService extends ServiceBase` with `public static readonly Key`.
- Consumes: `SolutionManagerService.Key` (`.ActiveSolution`, `.CloseSolution()`), `SolutionOriginRegistry.Key` (optional, for origin reporting), `ActiveSolutionMembers` (to validate a `ref` against the active solution); `window.api.agent.closeSolutionResult`.

- [ ] **Step 1 (renderer): Write failing tests** `solution-close-service.test.ts` (mirror `solutions-info-service.test.ts` harness):
```ts
test('CloseSolution closes the active solution and replies closed:true', async () => { /* FakeManager with an active solution → handle → manager.CloseSolution called, reply {id, closed:true} */ })
test('CloseSolution with nothing open replies closed:false with a clean message (no throw)', async () => { /* ActiveSolution undefined */ })
test('CloseSolution with a ref not matching the active solution replies an error', async () => { /* ref '/other' */ })
```
- [ ] **Step 2: Run → FAIL.**
- [ ] **Step 3 (renderer): Implement** `SolutionCloseService` — ctor subscribes `this.agent.onEvent` for `AgentEventKind.CloseSolution`; `private async handle(req)`: if no `ActiveSolution` → reply `{ id, closed:false, error }`; if `req.ref` given and does not resolve within the active solution (via `ActiveSolutionMembers.From(provider).ResolveByPath`) → reply error; else `await manager.CloseSolution()` and reply `{ id, closed:true }`; try/catch → `{ id, closed:false, error }`. Register in `app.mu` + `main.js`.
- [ ] **Step 4: Run → PASS.**
- [ ] **Step 5 (server): Write failing test** `plexus-mcp-server-close-solution.test.ts` — `requestCloseSolution` emits a `CloseSolution` event and resolves with the posted result (mirror the W1 `requestFiles` read test).
- [ ] **Step 6: Run → FAIL.**
- [ ] **Step 7 (server): Implement** `requestCloseSolution(sessionId, req): Promise<CloseSolutionResult>` + pending map + `resolveCloseSolution` + `buildServer` registration (`inputSchema: { ref: z.string().optional() }`) + `close()` drain; wire `agent.ts` IPC + allow-list + preload (Wiring checklist A).
- [ ] **Step 8: Run → PASS.**
- [ ] **Step 9: Commit** — `feat(agent): close_solution MCP tool (closes the active solution)`

---

### Task 3: remote `CreateSolution` env one-shot (main-side bridge)

Adds a `CreateSolution` one-shot to the `env-solutions` main service, mirroring the existing `ListSolutions`, so Task 4's remote path has a renderer-visible bridge. The relay client method `CreateSolution({ Name })` already exists and is **create-or-replace** (last-writer-wins; see `upload-service.ts`). No MCP tool here — bridge only.

**Files:**
- Modify: `apps/plexus/src/shared/env-solutions-api.ts` (channel + API + bridge)
- Modify: `apps/plexus/src/main/env-solutions/env-solutions-service.ts` (add `CreateSolution`)
- Modify: `apps/plexus/src/main/env-solutions/env-solutions-ipc.ts` (bind the channel)
- Modify: `apps/plexus/src/preload/index.ts` (`envSolutions.CreateSolution`)
- Test: `apps/plexus/src/main/env-solutions/tests/env-solutions-service.test.ts` (extend if present, else create; mirror the `ListSolutions` test shape with a fake `RelayClient`)

**Interfaces:**
- Produces: `EnvSolutionsChannel.CreateSolution = 'env-solutions:create-solution'`; `IEnvSolutionsApi.CreateSolution(target: TargetRef, name: string): Promise<SolutionCreateResultDto>`; `IEnvSolutionsBridge.CreateSolution(target: TargetRef, name: string): Promise<RelayReply<SolutionCreateResultDto>>`. (`SolutionCreateResultDto = { Name: string; Created: boolean }` from `@pragmatic-tech-ai/pragmatic-protocol` wire-dtos.)
- Consumes: `this.relay.Connect(target, RelayAction.Develop)` → `RelayConnector.Call({ Environment, Client }, async () => (await client.CreateSolution({ Name: name })))`, `finally { Close(client) }` (mirror `EnvSolutionsService.ListSolutions`, env-solutions-service.ts:14-27); `RelayWire.Capture` in IPC; `RelayBridge.Call` in preload.

- [ ] **Step 1: Write the failing test** — a fake `IRelayConnector` yielding a fake `RelayClient` whose `CreateSolution({Name})` records the name and returns `{ Name, Created:true }`; assert `EnvSolutionsService.CreateSolution(target, 'orders')` connects with `RelayAction.Develop`, calls the client once, returns `{ Name:'orders', Created:true }`, and closes the client.
- [ ] **Step 2: Run → FAIL** (`CreateSolution` undefined). `cd apps/plexus && npx vitest run src/main/env-solutions/tests/env-solutions-service.test.ts`.
- [ ] **Step 3: Implement** `CreateSolution` on the service (copy `ListSolutions`, call `client.CreateSolution({ Name: name })`); add the channel + both interface members in `env-solutions-api.ts`; bind the channel in `env-solutions-ipc.ts` via `RelayWire.Capture(async () => service.CreateSolution(Target(target), name))`; add `CreateSolution: (target, name) => RelayBridge.Call(EnvSolutionsChannel.CreateSolution, target, name)` to the preload `envSolutions` bridge. (Main registration in `main/index.ts:234` is unchanged — same `EnvSolutionsService` instance.)
- [ ] **Step 4: Run → PASS.**
- [ ] **Step 5: Commit** — `feat(env-solutions): CreateSolution relay one-shot (create-or-replace)`

---

### Task 4: `create_solution` tool (card; local + remote)

Card tool. If `environment` is supplied → remote create-or-replace via `window.api.envSolutions.CreateSolution` (Task 3), confirm card warns it overwrites. Else local → `ProjectCommandsService.CreateProject` (the `ProjectLifecycle.create` path that `create_project` uses today), confirm card summarizes the spec. Keeps `create_project` registered as a back-compat alias for this release (per spec).

**Files:**
- Modify: `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts` (Wiring checklist B)
- Modify: `apps/plexus/src/renderer/src/modules/agent-chat/services/chat-session.ts` (special-case the event), `.../chat-sessions-service.ts` (add callback + `handleCreateSolution`)
- Test: `apps/plexus/src/main/agent/tests/plexus-mcp-server-create-solution.test.ts`, and an agent-chat handler test `apps/plexus/src/renderer/src/modules/agent-chat/services/tests/create-solution-handler.test.ts` (mirror any existing create_project card test; if none exists, test `handleCreateSolution` by invoking the card commands against fake `ProjectCommandsService` / fake `window.api.envSolutions` + a fake reducer)

**Interfaces:**
- Produces: `CREATE_SOLUTION_TOOL_NAME='create_solution'`, `CREATE_SOLUTION_TOOL_QUALIFIED`; `interface CreateSolutionRequest { id: string; name: string; type?: string; location?: string; environment?: string; source?: string; metaModels?: { id: string; version: string }[]; libraries?: { id: string; version: string }[] }`; `interface CreateSolutionResult { id: string; created: boolean; cancelled?: boolean; folder?: string; name?: string; error?: string }`; `AgentEventKind.CreateSolution`; result channel + `IAgentApi.createSolutionResult`; a `createSolution` member on `ChatSessionCallbacks`.
- Consumes: `ConfirmActionCard` (Task 1); `ProjectCommandsService.Key` → `CreateProject(data: NewProjectResult): Promise<CreateOutcome>` (local); `window.api.envSolutions.CreateSolution(target, name)` + `RelayWire.Unwrap` (remote); `window.api.account.Targets()` + `AccountWire.Unwrap` to resolve a `TargetRef { Name, Source }` from `environment`+`source` (reuse the resolution `SolutionsInfoService` already does for its `list` mode); the `TranscriptReducer` as `PendingCardHost`.

- [ ] **Step 1: Write the failing handler test** `create-solution-handler.test.ts`:
```ts
test('local create: Accept calls ProjectCommandsService.CreateProject with the spec and replies created', async () => { /* req without environment; execute AcceptCommand; expect commands.CreateProject called with {name,type,location,metaModels,libraries}; agent.createSolutionResult({id, created:true, ...}) */ })
test('remote create: Accept calls envSolutions.CreateSolution(target,name) and replies created', async () => { /* req.environment='dev'; expect the bridge called; reply created:true */ })
test('Reject replies {created:false, cancelled:true} and runs no create', async () => { /* execute RejectCommand; neither backend called */ })
```
- [ ] **Step 2: Run → FAIL.**
- [ ] **Step 3: Implement** `handleCreateSolution(sessionId, req, reducer)` in `ChatSessionsService` (mirror `handleCreateProject`, chat-sessions-service.ts:539-560, and `handleModelPatch`): build a `ConfirmActionCard` with a hoisted title/detail/consequence (remote: consequence = overwrite warning); `onDecision` → on `Reject` reply `{ id, created:false, cancelled:true }` + `releasePending`; on `Accept` perform local (`CreateProject`) or remote (`envSolutions.CreateSolution`) by `req.environment`, `ShowResult`, reply `{ id, ...outcome }`, `releasePending` (wrap in try/catch → reply error). Add the `createSolution` callback + the `ChatSession.apply` special-case for `AgentEventKind.CreateSolution`.
- [ ] **Step 4: Run → PASS.**
- [ ] **Step 5 (server): Write failing test** `plexus-mcp-server-create-solution.test.ts` — `requestCreateSolution` emits `CreateSolution`, blocks with no timeout, resolves on `resolveCreateSolution`; no sink → resolves `{ created:false, cancelled:true }` (mirror `requestCreateProject`).
- [ ] **Step 6: FAIL. Step 7: Implement** `requestCreateSolution` + pending/resolve/register (`inputSchema` from `CreateSolutionRequest` minus `id`) + `close()` drain (resolve cancelled) + `agent.ts`/preload/allow-list (Wiring checklist B). **Step 8: PASS.**
- [ ] **Step 9: Commit** — `feat(agent): create_solution MCP tool (local project + remote env, confirm card)`

---

### Task 5: non-interactive open by ref (plexus-core)

Adds the headless open path the MCP tool drives, in `plexus-core` where the flow lives. Extracts `OpenFromEnvironmentFlow`'s post-picker body into a public `OpenByRef`, and adds a `ProjectCommandsService.OpenSolutionByRef(ref)` that routes local vs `dev-environment://`. No engine change. No MCP wiring here (Task 6).

**Files:**
- Modify: `packages/plexus-core/src/renderer/modules/solution-explorer/services/open-from-environment-flow.ts` (extract `OpenByRef`)
- Modify: `packages/plexus-core/src/renderer/modules/solution-explorer/services/project-commands-service.ts` (add `OpenSolutionByRef`)
- Test: `packages/plexus-core/src/renderer/modules/solution-explorer/services/tests/open-from-environment-flow.test.ts` (extend: `OpenByRef` ordering), and `.../tests/project-commands-service.test.ts` (new or extend: local vs remote routing)

**Interfaces:**
- Produces: `OpenFromEnvironmentFlow.OpenByRef(env: TargetRef, name: string): Promise<void>` — the current `RunOnce` body from "snapshot baseline" through the success/abort tail (lines ~97-123), reusing `registry.ExpectOpen`/`Register`/`CancelExpected`, `Abort(baseline)`, and the session-release watcher. `RunOnce` calls `OpenByRef(env, name)` after the picker (behavior unchanged). `ProjectCommandsService.OpenSolutionByRef(ref: string): Promise<OpenSolutionOutcome>` where `interface OpenSolutionOutcome { opened: boolean; error?: string }`.
- Consumes: `DevEnvironmentLocation.Is(ref)` / `.Build(env,name)`; `SolutionManagerService.OpenSolution(folder)` (local); the lazily-built `OpenFromEnvironmentFlow` (the same instance `OpenFromEnvironment()` builds, project-commands-service.ts:113-124); `window.api.account.Targets()` (or the account service already injected) to resolve the `TargetSource` for a `dev-environment://` ref's environment name (a locator carries env+name but no source — reuse the same default-source resolution `SolutionsInfoService` uses).

- [ ] **Step 1: Write failing tests** — in the flow test, drive `OpenByRef({Name:'prod',Source},'billing')` directly and assert the collaborator `Log` ordering (`open:prod`, `select:billing`, `opensolution:dev-environment://prod/billing`) and that a thrown `session.Open` triggers `Abort` + session close with the active solution unchanged. In the commands test, assert `OpenSolutionByRef('/local/path')` calls `manager.OpenSolution('/local/path')` and `OpenSolutionByRef('dev-environment://prod/billing')` resolves a `TargetRef` and calls the flow's `OpenByRef`.
- [ ] **Step 2: Run → FAIL.** `cd packages/plexus-core && npx vitest run <paths>`.
- [ ] **Step 3: Implement** — extract `OpenByRef` from `RunOnce` (leave `RunOnce` calling it post-picker so existing tests stay green); add `OpenSolutionByRef` to `ProjectCommandsService` (parse ref → local `manager.OpenSolution(ref)`, or dev-environment → derive `TargetRef` + name via `DevEnvironmentLocation` + source resolution, then `flow.OpenByRef(ref, name)`; return `{ opened: active changed, error? }`). Wrap in try/catch → `{ opened:false, error }`.
- [ ] **Step 4: Run → PASS** (and the pre-existing flow tests still pass).
- [ ] **Step 5: Commit** — `feat(plexus-core): non-interactive OpenByRef / OpenSolutionByRef`

---

### Task 6: `open_solution` MCP tool (card) + integration test

Card tool. On Accept, calls `ProjectCommandsService.OpenSolutionByRef(ref)` (Task 5). Replaces the active solution; the engine's dirty-discard prompt fires for free. An integration test mirrors `open-from-env.integration.test.ts`, driving the open by ref through the handler.

**Files:**
- Modify: `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts` (Wiring checklist B)
- Modify: `apps/plexus/src/renderer/src/modules/agent-chat/services/chat-session.ts`, `.../chat-sessions-service.ts` (callback + `handleOpenSolution`)
- Test: `apps/plexus/src/main/agent/tests/plexus-mcp-server-open-solution.test.ts`, an agent-chat handler test, and `apps/plexus/src/renderer/src/tests/open-solution.integration.test.ts` (mirror `open-from-env.integration.test.ts`)

**Interfaces:**
- Produces: `OPEN_SOLUTION_TOOL_NAME='open_solution'`, `OPEN_SOLUTION_TOOL_QUALIFIED`; `interface OpenSolutionRequest { id: string; ref: string }`; `interface OpenSolutionResult { id: string; opened: boolean; cancelled?: boolean; error?: string }`; `AgentEventKind.OpenSolution`; result channel + `IAgentApi.openSolutionResult`; an `openSolution` member on `ChatSessionCallbacks`.
- Consumes: `ConfirmActionCard` (Task 1); `ProjectCommandsService.OpenSolutionByRef` (Task 5); the `TranscriptReducer` as `PendingCardHost`.

- [ ] **Step 1: Write the failing handler test** — `handleOpenSolution`: Accept calls `ProjectCommandsService.OpenSolutionByRef(req.ref)` and replies `{ id, opened:true }`; a backend `{ opened:false, error }` is relayed as the result; Reject replies `{ opened:false, cancelled:true }` and calls no open.
- [ ] **Step 2: FAIL. Step 3: Implement** `handleOpenSolution` (mirror `handleCreateSolution`): `ConfirmActionCard` with hoisted title `Open solution` + detail = the ref + consequence = "Closes the current solution; unsaved changes will prompt to discard." On Accept → `OpenSolutionByRef`, `ShowResult`, reply; Reject → cancelled. Add the callback + `ChatSession.apply` special-case. **Step 4: PASS.**
- [ ] **Step 5 (server): Write failing test** `plexus-mcp-server-open-solution.test.ts` — `requestOpenSolution` emits `OpenSolution`, no timeout, resolves on `resolveOpenSolution`; no sink → `{ opened:false, cancelled:true }`.
- [ ] **Step 6: FAIL. Step 7: Implement** `requestOpenSolution` + pending/resolve/register (`inputSchema: { ref: z.string() }`) + `close()` drain + `agent.ts`/preload/allow-list. **Step 8: PASS.**
- [ ] **Step 9: Write the integration test** `open-solution.integration.test.ts` — mirror `open-from-env.integration.test.ts`'s `Rig`/`FakeEnvBridge`/`FakeManager`, but drive the open through `ProjectCommandsService.OpenSolutionByRef(Fixture.Location)` (no picker); assert the env `Log` is `['open:dev','select:orders']`, the active solution switched to a `RemoteFileStorage`-backed solution, and `SolutionServices.Current` is `RemoteSolutionServices`; add a local-ref case asserting `manager.OpenSolution(folder)` with no session bind.
- [ ] **Step 10: Run → PASS.**
- [ ] **Step 11: Commit** — `feat(agent): open_solution MCP tool (open by ref, confirm card) + integration test`

---

## Self-review notes
- **Spec coverage (W2 "reach"):** `open_solution`=T5+T6; `create_solution`=T3+T4; `close_solution`=T2; the heavy-confirmation card the spec defers to the builder=T1 (reused by T4/T6 and later W4). `solutions` discovery modes were already delivered in W1.
- **Decisions locked so the implementer needn't guess:** one reusable `ConfirmActionCard` (not bespoke cards per tool) per the spec's singular "component"; confirm-and-act happen in the card handler (as `create_project` already does), not a separate confirm primitive; `open_solution` reuses `OpenFromEnvironmentFlow` via an extracted `OpenByRef` rather than a canned picker; the engine's own `canReplace()` discard prompt is honored, not reimplemented; remote `CreateSolution` is create-or-replace and the card must say so; card tools block with NO server-side timeout (human reviews), no-card `close_solution` keeps the `timeoutMs` guard.
- **Explicitly deferred (not W2):** member-drop `close_solution` via `CloseProject` (W2 closes the whole active solution); `build_solution`/`diagnostics.refresh` remote (W3); `run_test`/`contribute_graph`/`deploy_application`/`runtime` (W4) — all of which will reuse `ConfirmActionCard` from T1. The W1 carry-forward (files stale-mutation-after-timeout; `ModelUnavailable` string dedupe; prelude-namespace export) is not in W2 scope.
- **Layering:** no `todl`/`todl-runtime` change; plexus-core gains two public methods (T5); apps-renderer handlers call down into plexus-core + `window.api`. Each task ends with an independently testable deliverable and its own commit.
