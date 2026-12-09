# Uniform TODL-Solution MCP Actions — Wave 1 (orient + edit) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the agent origin-agnostic MCP tools to orient within and read/edit the currently-open TODL solution — `diagnostics`, `files`, `model`, `solutions` — plus confirmation that `propose_model_patch` already works on a non-local solution.

**Architecture:** New tools ride the existing Plexus MCP round-trip: a `PlexusMcpServer` handler mints an id, emits a tagged `AgentEvent`, and blocks on a `pending*` resolver; `agent.ts` forwards over IPC; a renderer service handles it against the single active solution's seams (`ActiveSolutionMembers`, `ISolutionServices.Language`/`Storage`, `ArchitectureModelService`) and replies, unblocking the tool. Reads reply directly (no card); `files` writes gate through the server's existing `requestApproval`. `diagnostics` reuses the existing `RefreshProject`/`GetProblems` events; `files`/`model`/`solutions` add new event kinds + renderer services.

**Tech Stack:** TypeScript, Electron (main + renderer + preload IPC), `@modelcontextprotocol/sdk`, zod, `@pragmatic-tech-ai/{todl,plexus-core}`, `todl-runtime` `IStorage`; Vitest.

**Spec:** `docs/superpowers/specs/2026-12-09-mcp-solution-services-design.md`

## Global Constraints

- **OOP only** — every function is a class method/static; NO module-level free functions or module state. (`refresh-targets.ts` and `chat-sessions-service.ts` contain `export function`s — mirror behavior, NOT the free-function form.)
- **Allman braces**; **PascalCase** for all interfaces and public methods.
- **No inline string literals** — every tool name, mode token, `AgentEventKind`, and `AgentChannel` value is a hoisted constant/enum. Tool-name constants live in `apps/plexus/src/shared/agent-api.ts` (the `_NAME`/`_QUALIFIED` block, agent-api.ts:110-130).
- **Layering** — app/plexus-core may call DOWN into engine/relay seams only; upward notification stays signal-only. No engine/todl change in W1.
- **SolutionRef** = a member/project path string (local path or `dev-environment://…`), identifying a member and its owning solution — identical to the existing `propose_model_patch` `projectPath`.
- **Single-active-solution** — all four tools act on `IManager.ActiveSolution`; `ref` is a GUARD that must resolve within the active solution, else return a clean error telling the agent to open it (W2 adds opening).
- **Tests** — Vitest; place at `.../tests/*.test.ts` so `vitest.config.ts` include globs catch them. Main-process tool tests mirror `apps/plexus/src/main/agent/tests/plexus-mcp-server.test.ts`; renderer-service tests mirror `apps/plexus/src/renderer/src/services/workspace/tests/workspace-refresh-service.test.ts`. Run: `cd apps/plexus && npx vitest run <path>`.

## Wiring checklist (identical for every NEW round-trip tool — Tasks 2, 4, 5)

A new renderer-handled tool touches these seams; each task's steps instantiate this list for its own names:
1. `agent-api.ts`: add `AgentEventKind.<X>`, the `<X>Request`/`<X>Result` interfaces, the `<X>Event` interface + union arm, an `AgentChannel.<X>Result` channel, and `IAgentApi.<x>Result(result): Promise<void>`. Add tool `_NAME`/`_QUALIFIED` constants and the mode `enum`.
2. `plexus-mcp-server.ts`: add `private readonly pending<X> = new Map<string, (r: <X>Result) => void>()`; `public resolve<X>(result)`; `private request<X>(sessionId, …): Promise<<X>Result>` (mint id, no-sink early error, `set BEFORE emit`, `timeoutMs` guard for reads); register the tool in `buildServer`; drain `pending<X>` in `close()`.
3. `agent.ts`: add `ipcMain.handle(AgentChannel.<X>Result, (_e, r) => mcpServer.resolve<X>(r))`; add `<X>_QUALIFIED` to the `allowedTools` array (agent.ts:74-75).
4. `apps/plexus/src/preload/index.ts`: add `<x>Result: (r) => ipcRenderer.invoke(AgentChannel.<X>Result, r)` to the `agent` bridge object.
5. Renderer service: subscribe via `window.api.agent.onEvent`, match `event.Kind`, handle, reply via `window.api.agent.<x>Result(...)`. Register its `ServiceKey` where `WorkspaceRefreshService` is registered (root-eager workspace services).

## Review Focus

- **Unresolvable `ref`** (closed/unknown/typo path): every targeted tool returns `{ error }`, never throws/crashes. → Tasks 2, 4, 5.
- **`model` against a non-architecture project** (library/metamodel): clean "not an architecture model" error, mirroring `propose_model_patch`. → Task 4.
- **`files` path traversal / absolute path** escaping the project root: rejected with an error (storage paths are project-relative POSIX). → Task 2.
- **Nothing open** (no active solution) for `active`/`open`/`model`/`files`: empty-but-valid result or clean error, not a crash. → Tasks 2, 4, 5.
- **Signed-out account** for `solutions.environments`/`list`: `AccountError(SignedOut)` surfaced as a clean message. → Task 5b.

---

### Task 1: `diagnostics` tool (consolidate `refresh` + `problems`)

Consolidates the two existing local diagnostics tools under one tool with a `mode`, dispatching to the EXISTING `requestRefresh`/`requestProblems` (no renderer change). Keeps old qualified names as aliases for one release.

**Files:**
- Modify: `apps/plexus/src/shared/agent-api.ts` (add constants + `DiagnosticsMode`)
- Modify: `apps/plexus/src/main/agent/plexus-mcp-server.ts` (register `diagnostics` in `buildServer`)
- Modify: `apps/plexus/src/main/agent.ts:74-75` (allow-list `DIAGNOSTICS_TOOL_QUALIFIED`)
- Test: `apps/plexus/src/main/agent/tests/plexus-mcp-server-diagnostics.test.ts`

**Interfaces:**
- Produces: `DIAGNOSTICS_TOOL_NAME = 'diagnostics'`, `DIAGNOSTICS_TOOL_QUALIFIED`; `enum DiagnosticsMode { Refresh='refresh', Problems='problems' }`.
- Consumes: existing `PlexusMcpServer.requestRefresh(sessionId, path?)` and `requestProblems(sessionId, path?, severity?)`; existing `RefreshProjectResult`/`GetProblemsResult`.

- [ ] **Step 1: Write the failing test**
```ts
test('diagnostics mode=refresh emits a RefreshProject event; mode=problems emits GetProblems', async () => {
    const server = new PlexusMcpServer()
    const events: AgentEvent[] = []
    server.setSink((t) => events.push(t.Event))
    const p1 = server.requestDiagnostics('', DiagnosticsMode.Refresh, '/p/a')
    expect(events.at(-1)!.Kind).toBe(AgentEventKind.RefreshProject)
    const p2 = server.requestDiagnostics('', DiagnosticsMode.Problems, '/p/a', ProblemSeverity.Error)
    expect(events.at(-1)!.Kind).toBe(AgentEventKind.GetProblems)
    server.resolveRefresh({ id: (events[0] as RefreshProjectEvent).Request.id, projects: [] })
    server.resolveProblems({ id: (events[1] as GetProblemsEvent).Request.id, problems: [], errorCount: 0, warningCount: 0, total: 0, truncated: false })
    await Promise.all([p1, p2])
})
```
- [ ] **Step 2: Run test to verify it fails** — `npx vitest run src/main/agent/tests/plexus-mcp-server-diagnostics.test.ts` → FAIL (`requestDiagnostics` undefined).
- [ ] **Step 3: Implement** `public requestDiagnostics(sessionId: string, mode: DiagnosticsMode, path?: string, severity?: ProblemSeverity): Promise<RefreshProjectResult | GetProblemsResult>` in `plexus-mcp-server.ts` — delegates to `requestRefresh`/`requestProblems` by `mode`. Register tool `DIAGNOSTICS_TOOL_NAME` in `buildServer` with `inputSchema: { mode: z.nativeEnum(DiagnosticsMode), path: z.string().optional(), severity: z.nativeEnum(ProblemSeverity).optional() }`. Add the constants + enum to `agent-api.ts`. Add `DIAGNOSTICS_TOOL_QUALIFIED` to `allowedTools`.
- [ ] **Step 4: Run test to verify it passes.**
- [ ] **Step 5: Commit** — `feat(agent): diagnostics MCP tool consolidating refresh+problems`

---

### Task 2: `files` tool (read/list/write/move/delete, origin-agnostic via `IStorage`)

Read/list reply directly; write/move/delete gate via the server's existing `requestApproval` then perform the storage op in the renderer. A new `FilesService` resolves the member by `ref` and uses its `IStorage`.

**Files:**
- Modify: `agent-api.ts` (per Wiring checklist, names below)
- Modify: `plexus-mcp-server.ts`, `agent.ts`, `apps/plexus/src/preload/index.ts`
- Create: `apps/plexus/src/renderer/src/services/workspace/files-service.ts`
- Modify: `apps/plexus/src/renderer/src/services/solution/active-solution-members.ts` (add `ResolveByPath`)
- Test: `apps/plexus/src/main/agent/tests/plexus-mcp-server-files.test.ts`, `apps/plexus/src/renderer/src/services/workspace/tests/files-service.test.ts`

**Interfaces:**
- Produces: `FILES_TOOL_NAME='files'`; `enum FilesMode { Read='read', List='list', Write='write', Move='move', Delete='delete' }`; `interface FilesRequest { id: string; mode: FilesMode; ref: string; path: string; content?: string; to?: string }`; `interface FilesResult { id: string; text?: string; entries?: { name: string; isDirectory: boolean }[]; ok?: boolean; error?: string }`; `AgentEventKind.Files`; `AgentChannel.FilesResult`; `IAgentApi.filesResult`. On `ActiveSolutionMembers`: `public ResolveByPath(path: string): IResolvedProject | undefined`.
- Consumes: `IStorage` (`ReadText`/`List`/`WriteText`/`Rename`/`Delete`); `PlexusMcpServer.requestApproval(sessionId, toolName, input)`.

- [ ] **Step 1 (renderer): Write failing test** `files-service.test.ts` — mirror `workspace-refresh-service.test.ts` harness (fake `window.api.agent`, a `FakeStorage`-backed member in a `FakeSolutionManager`):
```ts
test('Files mode=read returns the file text via the resolved member storage', async () => {
    const h = harness() // member rooted at '/p/a' with a.todl='hi'
    new FilesService(h.provider)
    h.push({ Kind: AgentEventKind.Files, Request: { id: 'f1', mode: FilesMode.Read, ref: '/p/a', path: 'a.todl' } })
    await settle()
    expect(h.files[0]).toEqual({ id: 'f1', text: 'hi' })
})
test('Files mode=list on an unresolvable ref replies with an error, no throw', async () => {
    const h = harness()
    new FilesService(h.provider)
    h.push({ Kind: AgentEventKind.Files, Request: { id: 'f2', mode: FilesMode.List, ref: '/nope', path: '' } })
    await settle()
    expect(h.files[0]!.error).toMatch(/not open|no solution|unresolved/i)
})
test('Files mode=write rejects a path escaping the project root', async () => { /* ref '/p/a', path '../x' → error */ })
```
- [ ] **Step 2: Run → FAIL** (`FilesService` undefined).
- [ ] **Step 3 (renderer): Implement** `FilesService` with `public static readonly Key`, constructor subscribing to `onEvent` for `AgentEventKind.Files`, and `private async handle(req: FilesRequest): Promise<void>`. Resolve via `ActiveSolutionMembers.From(provider).ResolveByPath(req.ref)`; reject a `req.path` that is absolute or contains a `..` segment; dispatch by `mode` to `Storage.ReadText`/`List`/`WriteText(path,content)`/`Rename(path,to)`/`Delete(path)`; reply `window.api.agent.filesResult(...)`; wrap in try/catch → `{ id, error }`. Add `ResolveByPath` to `ActiveSolutionMembers` (first `Resolved()` whose `Folder` equals or contains the path).
- [ ] **Step 4: Run → PASS.**
- [ ] **Step 5 (server): Write failing test** `plexus-mcp-server-files.test.ts`:
```ts
test('requestFiles read emits a Files event and resolves with the posted result', async () => { /* mirror requestProblems test */ })
test('requestFiles write asks approval first; denial yields an error result without emitting Files', async () => {
    const server = new PlexusMcpServer(); const events: AgentEvent[] = []; server.setSink((t)=>events.push(t.Event))
    const p = server.requestFiles('', { mode: FilesMode.Write, ref: '/p/a', path: 'a.todl', content: 'x' } as any)
    const appr = events.find(e => e.Kind === AgentEventKind.ToolApproval) as ToolApprovalEvent
    expect(appr).toBeDefined()
    server.resolveApproval({ id: appr.Request.id, decision: ToolApprovalDecision.Deny })
    expect((await p).error).toMatch(/denied/i)
    expect(events.some(e => e.Kind === AgentEventKind.Files)).toBe(false)
})
```
- [ ] **Step 6: Run → FAIL.**
- [ ] **Step 7 (server): Implement** `requestFiles(sessionId, req): Promise<FilesResult>` — for mutating modes (`Write`/`Move`/`Delete`) `await this.requestApproval(sessionId, FILES_TOOL_QUALIFIED, req)` first; on `deny` return `{ id, error }` without emitting; otherwise emit `AgentEventKind.Files` and await the resolver (guarded by `timeoutMs`). Add pending map, `resolveFiles`, `buildServer` registration (`inputSchema` from `FilesRequest` minus `id`), `close()` drain. Wire `agent.ts` IPC + allow-list + preload per checklist.
- [ ] **Step 8: Run → PASS.**
- [ ] **Step 9: Commit** — `feat(agent): files MCP tool over IStorage (read/list + gated write/move/delete)`

---

### Task 3: register `FilesService` + end-to-end protocol test

**Files:**
- Modify: wherever `WorkspaceRefreshService.Key` is registered (renderer bootstrap composition root).
- Test: extend `plexus-mcp-server-files.test.ts` with a real-client `callTool({ name: FILES_TOOL_NAME, arguments: { mode:'read', ref, path } })` round-trip (no-sink path returns the documented error), mirroring the ask_user_question protocol test (`plexus-mcp-server.test.ts:128-152`).

- [ ] **Step 1:** Write the protocol-level test (FAIL). **Step 2:** register the service. **Step 3:** run → PASS. **Step 4: Commit** — `feat(agent): register FilesService in the renderer root`.

---

### Task 4: `model` tool (read: entities/entity/references/definition via `Repository`)

Entity-id based, backed entirely by the architecture model's `Repository` + `ArchModel` (NO LSP position mapping — `references` uses `Repository.referrers`/`refs`; `definition` uses `ArchModel.homeOf`). Architecture projects only, mirroring `propose_model_patch`.

**Files:**
- Modify: `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts` (per checklist)
- Create: `apps/plexus/src/renderer/src/modules/architecture-projects/services/model-query-service.ts`
- Test: `apps/plexus/.../architecture-projects/services/tests/model-query-service.test.ts`, `plexus-mcp-server-model-query.test.ts`

**Interfaces:**
- Produces: `MODEL_TOOL_NAME='model'`; `enum ModelQueryMode { Entities='entities', Entity='entity', References='references', Definition='definition' }`; `interface ModelQueryRequest { id: string; mode: ModelQueryMode; ref: string; entityId?: string }`; `interface ModelEntitySummary { id: string; concept: string; home?: string }`; `interface ModelEntityDetail extends ModelEntitySummary { fields: Record<string, unknown>; refs: Record<string, string[]> }`; `interface ModelQueryResult { id: string; entities?: ModelEntitySummary[]; entity?: ModelEntityDetail; references?: { incoming: string[]; outgoing: Record<string, string[]> }; definition?: { id: string; home?: string }; truncated?: boolean; error?: string }`; `AgentEventKind.ModelQuery`; channel + bridge.
- Consumes: `ArchitectureModelService.modelFor(handle)` → `ArchModel` (`entities()`, `repository()`, `homeOf(id)`); `Repository` (`resolve`, `entity`, `instancesOf`, `referrers(id,member?)`, `refs(id,member)`, `effectiveFields`, `effectiveRelationships`, `schemaOf`); `ActiveSolutionMembers.ResolveByPath` (Task 2). Cap `entities` at `MAX_MODEL_ENTITIES = 500` with `truncated`.

- [ ] **Step 1 (renderer): Write failing tests** `model-query-service.test.ts` (fake arch model/provider):
```ts
test('ModelQuery mode=entities lists own instances with concept + home', async () => { /* expect summaries */ })
test('ModelQuery mode=entity returns fields + refs for entityId', async () => { /* expect detail */ })
test('ModelQuery mode=references returns incoming referrers + outgoing refs', async () => { /* Repository.referrers/refs */ })
test('ModelQuery on a non-architecture ref replies with a clean "not an architecture model" error', async () => { /* no throw */ })
```
- [ ] **Step 2: Run → FAIL.**
- [ ] **Step 3 (renderer): Implement** `ModelQueryService` (`static Key`, `onEvent` for `AgentEventKind.ModelQuery`, `private async handle(req)`): resolve member via `ResolveByPath`; if not an architecture project (no `ArchModel` from `ArchitectureModelService.modelFor`) reply `{ id, error }`; else dispatch by `mode` over the `ArchModel`/`Repository`; reply `modelQueryResult`; try/catch → error.
- [ ] **Step 4: Run → PASS.**
- [ ] **Step 5 (server): Write failing test** `plexus-mcp-server-model-query.test.ts` (mirror requestProblems). **Step 6:** FAIL. **Step 7:** implement `requestModelQuery` + pending/resolve/register/close + checklist wiring. **Step 8:** PASS.
- [ ] **Step 9: Commit** — `feat(agent): model MCP tool (entities/entity/references/definition)`

---

### Task 5a: `solutions` tool — in-solution reads (active/open/describe/metamodel)

**Files:**
- Modify: `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts`
- Create: `apps/plexus/src/renderer/src/services/workspace/solutions-info-service.ts`
- Test: `apps/plexus/src/renderer/src/services/workspace/tests/solutions-info-service.test.ts`, `plexus-mcp-server-solutions.test.ts`

**Interfaces:**
- Produces: `SOLUTIONS_TOOL_NAME='solutions'`; `enum SolutionsMode { Environments='environments', List='list', Open='open', Active='active', Describe='describe', Metamodel='metamodel' }`; `interface SolutionsRequest { id: string; mode: SolutionsMode; ref?: string; environment?: string; source?: string }`; `interface OpenSolutionSummary { name: string; folder: string; origin: 'local' | 'dev-environment' }`; `interface SolutionDescribe { name: string; origin: string; members: { name: string; folder: string }[]; metaModels?: string[]; libraries?: string[]; buildState?: string }`; `interface MetamodelConcept { id: string; fields: { name: string; type: string; cardinality: string }[]; relationships: { name: string; targets: string[]; cardinality: string }[] }`; `interface SolutionsResult { id: string; environments?: string[]; solutions?: string[]; open?: OpenSolutionSummary[]; active?: OpenSolutionSummary | null; describe?: SolutionDescribe; metamodel?: MetamodelConcept[]; error?: string }`; `AgentEventKind.Solutions`; channel + bridge.
- Consumes: `ActiveSolutionMembers` (`Resolved`, `ResolveByPath`); origin via `dev-environment://` prefix on `Folder`; `Repository.nodesOfMetaKind(MetaKind.Concept)` + `effectiveSchema(concept)` for metamodel (from the resolved `ArchModel.repository()`).

- [ ] **Step 1 (renderer): Write failing tests** for `active`, `open`, `describe` (members + origin), `metamodel` (concepts with fields/relationships), and a `describe` on an unresolvable ref → error.
- [ ] **Step 2: FAIL.**
- [ ] **Step 3 (renderer): Implement** `SolutionsInfoService` handling `Active`/`Open`/`Describe`/`Metamodel` (the env modes land in Task 5b). `Open`/`Active` from `Resolved()` mapping each to `OpenSolutionSummary` (origin by `Folder.startsWith('dev-environment://')`). `Describe`/`Metamodel` resolve the member via `ResolveByPath`.
- [ ] **Step 4: PASS.**
- [ ] **Step 5 (server):** test + implement `requestSolutions` + pending/resolve/register/close + wiring (mode dispatch; env modes added in 5b). **Step 6–8** FAIL→impl→PASS.
- [ ] **Step 9: Commit** — `feat(agent): solutions MCP tool — active/open/describe/metamodel reads`

---

### Task 5b: `solutions` tool — environment discovery (environments/list)

**Files:**
- Modify: `apps/plexus/src/renderer/src/services/workspace/solutions-info-service.ts` (add `Environments`/`List`)
- Test: extend `solutions-info-service.test.ts`

**Interfaces:**
- Consumes: `window.api.account.Targets(): Promise<AccountReply<AccountTargets>>` (Develop set → names); `window.api.envSolutions.ListSolutions(target): Promise<RelayReply<string[]>>`; `TargetRef = { Name, Source }`. Both are relay/account replies carrying success|error — unwrap and on error reply `{ id, error }`.

- [ ] **Step 1: Write failing tests** — `environments` returns Develop target names; `list` for a given `environment`+`source` returns solution names; a signed-out `Targets()` reply yields a clean `{ error }` (not a throw).
- [ ] **Step 2: FAIL.**
- [ ] **Step 3: Implement** the two modes in `SolutionsInfoService`, unwrapping the account/relay reply envelopes; map `environment`+`source` → `TargetRef`.
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Commit** — `feat(agent): solutions MCP tool — environment + solution discovery`

---

### Task 6: confirm `propose_model_patch` is origin-agnostic

Prove (and lock with a test) that the existing patch path applies against a member whose `IStorage` is NOT local — no production change expected; if `ArchModelGateway.resolve` or the tool schema encodes a local assumption, remove it.

**Files:**
- Test: `apps/plexus/src/renderer/src/modules/architecture-projects/services/tests/model-patch-remote-origin.test.ts`

**Interfaces:**
- Consumes: `ModelPatchApplier.apply(projectPath, patch)`; a `FakeStorage` (non-local, no `ILocalFileAccess`) backing the member.

- [ ] **Step 1: Write the failing/guard test** — build an arch project whose member `Storage` is a plain `FakeStorage` (so `isLocalFileAccess` is false), apply a `createEntity`+`setField` patch via `ModelPatchApplier.apply`, assert `ApplyOutcome.Applied` and that the entity is readable afterward.
- [ ] **Step 2: Run** — Expected PASS (already origin-agnostic). If FAIL, fix the local assumption it exposes in `arch-model-gateway.ts`/`model-patch-applier.ts`, then PASS.
- [ ] **Step 3: Commit** — `test(agent): propose_model_patch applies on a non-local storage member`

---

## Self-review notes
- Spec coverage (W1 scope): diagnostics=T1; files read+gated writes=T2/T3; model reads=T4; solutions reads+discovery=T5a/T5b; patch-origin=T6. `runtime`/open/create/build/deploy are out of W1 by design (W2–W4).
- Decisions locked so the implementer needn't guess: entity-id model reads via `Repository` (no LSP positions); origin detected by `dev-environment://` folder prefix; `ref` is a guard (no opening in W1); file writes gate via `requestApproval`, reads reply directly; caps (`MAX_MODEL_ENTITIES=500`) mirror the existing `MAX_PROBLEMS` convention.
- Each task ends with an independently testable deliverable and its own commit.
