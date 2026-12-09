# Uniform TODL-Solution MCP Actions — Waves 3+4 (build/validate depth + promote/deploy) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the agent's TODL lifecycle ownership — `build_solution` (build the active solution's artifacts, per-member), origin-aware `diagnostics.refresh` (so remote problems actually surface), `runtime` (read a deployed environment's graphs + run Cypher), and the three consequential promote/deploy one-shots `contribute_graph` / `deploy_application` / `run_test`, each gated by the W2 `ConfirmActionCard`.

**Architecture:** Two tool shapes already proven in W2. No-card tools (`build_solution`, `runtime`) mirror W1/W2's root-service round-trip (server emits a tagged `AgentEvent` with a `timeoutMs` guard; a renderer `ServiceBase` handles it and replies). Card tools (`contribute_graph`, `deploy_application`, `run_test`) mirror W2's `create_solution`/`open_solution`: the server blocks with NO timeout, `ChatSessionsService`→`ChatSession.apply`→a per-tool handler builds the shared `ConfirmActionCard`, and on Accept performs the action and replies. The three promote/deploy tools are relay one-shots keyed by a target environment (resolved via the existing `EnvironmentTargetResolver`), building the active solution's content locally first (`SolutionPackageBuilder` for contribute; a shared non-interactive BuildRemote for deploy/run) then calling the EXISTING `window.api.{graphContribute,environmentPublish,runTest}` bridges. `runtime` reads via the existing `EnvironmentContentsService` (`RelayAction.Inspect`). No `todl`/`todl-runtime` engine change.

**Tech Stack:** TypeScript, Electron (main + renderer + preload IPC), `@modelcontextprotocol/sdk`, zod, `@pragmatic-tech-ai/{todl,plexus-core,pragmatic-protocol}`, Mural; Vitest.

**Spec:** `docs/superpowers/specs/2026-12-09-mcp-solution-services-design.md` (W3 = build/validate depth; W4 = promote/deploy + optional `runtime`; two-tier gating; heavy card = the W2 `ConfirmActionCard`).

## Global Constraints

- **OOP only** — no module-level free functions or module state.
- **Allman braces**; block-bodied arrow functions stay INLINE; object literals inline. **PascalCase** for all interfaces and public methods.
- **No inline string literals** — every tool name/qualified, `AgentEventKind`, `AgentChannel`/IPC channel value, and every user-facing card string hoisted to a `private static readonly` constant / enum member. Tool-name constants live beside the existing ones in `apps/plexus/src/shared/agent-api.ts`.
- **Layering** — `todl-runtime → todl → mural/plexus-core → apps`; lower never imports higher. plexus-core additions import nothing from `apps/plexus`. Renderer MCP handlers live under `apps/plexus/src/renderer`; non-interactive build logic they call lives in `packages/plexus-core/.../solution-explorer/services`. **No `todl`/`todl-runtime` change.**
- **Reuse, do not rebuild:** the `ConfirmActionCard` (+ its `ConfirmActionDecision`), the card round-trip wiring (`ChatSession.apply` special-case + `ChatSessionsService.handle*` + an `XHandler` mirroring `OpenSolutionHandler`/`CreateSolutionHandler`), the no-card round-trip (mirror `SolutionCloseService`/`SolutionsInfoService`), and the `EnvironmentTargetResolver` (apps) / `ProjectCommandsService.ResolveEnvironmentRef` (plexus-core) for env→`TargetRef` resolution are ALL already in the tree from W1/W2. Mirror them; do not re-implement.
- **Heavy gating, no "always":** `contribute_graph`, `deploy_application`, `run_test` each surface a per-call `ConfirmActionCard` (the spec anti-goal is a promote/deploy/run that fires without a per-call confirmation) and are added to `agent.ts` `allowedTools`. `build_solution` and `runtime` are ungated reads/actions, also allow-listed. NO persistent allow-always anywhere.
- **No credentials in tool output** — results carry only `TargetRef` (Name + a `TargetSource` enum), status/diagnostics, counts, and (for run_test) the served `AppUrl`. No token/session/URL-with-secret ever enters a tool result.
- **Card-never-hangs invariant (from W2):** the `ConfirmActionCard` `onDecision` is invoked with `void` and stays pending until `ShowResult`. Every handler path (Reject, Accept-success, Accept-backend-error, Accept-thrown) MUST reply (awaited inside the try), call `ShowResult`/`ShowRejected`, AND `reducer.releasePending(id)`. Mirror `OpenSolutionHandler` exactly.
- **Tests** — Vitest; `.../tests/*.test.ts`. Main tool tests mirror `apps/plexus/src/main/agent/tests/plexus-mcp-server-*.test.ts`; no-card renderer-service tests mirror `solution-close-service.test.ts`; card handler tests mirror `open-solution-handler.test.ts`; plexus-core extraction tests mirror `project-commands-service.test.ts`. apps tests run from `apps/plexus` (`npx vitest run <path>`); plexus-core tests from `packages/plexus-core`. If a task changes `packages/plexus-core` source, rebuild its dist (`npm run build` in `packages/plexus-core`) before the full apps suite (the apps suite imports plexus-core via the package alias → dist).

## Wiring checklist A — NO-CARD round-trip tool (Tasks 1, 3; = W2's `close_solution` shape)
agent-api.ts (`AgentEventKind.<X>`, `<X>Request`/`<X>Result`, event + union arm, `AgentChannel.<X>Result`, `IAgentApi.<x>Result`, tool constants) · plexus-mcp-server.ts (`pending<X>` map, `resolve<X>`, `request<X>` with `timeoutMs` guard + no-sink error, `buildServer` registration, `close()` drain) · agent.ts (IPC handle + allowedTools) · preload bridge · a root-eager `ServiceBase` registered in BOTH `app.mu` and `main.js`.

## Wiring checklist B — CARD round-trip tool (Tasks 4, 6, 7; = W2's `create_solution`/`open_solution` shape)
agent-api.ts (as A, result carries the outcome/decision; `AgentChannel.<X>Result`) · plexus-mcp-server.ts (`request<X>` with NO timeout; no-sink → cancelled; `close()` drains cancelled) · agent.ts (IPC + allowedTools) · preload bridge · `ChatSession.apply` special-case → `ChatSessionCallbacks.<x>` → `ChatSessionsService.handle<X>` building a `ConfirmActionCard` via an `XHandler` class mirroring `OpenSolutionHandler` (reply awaited-in-try on every path + `ShowResult`/`ShowRejected` + `releasePending`).

## Review Focus
- **A promote/deploy/run firing without the per-call card** (anti-goal): each of the three MUST show a `ConfirmActionCard`; Reject → `{ …:false, cancelled:true }`, NO relay call made. → Tasks 4, 6, 7.
- **`deploy_application`/`run_test` build-dir gate:** the extracted BuildRemote must produce a valid `build-remote` directory; the existing `EnvironmentDeployService.RequireBuildDir` gate must still reject a non-build-remote path (don't bypass it). → Tasks 5, 6, 7.
- **Remote problems actually surface:** after `diagnostics refresh` on a remote active solution, a remote-published diagnostic appears in `DiagnosticsService.All` (today it's cached on `RemoteLanguageService` but never fed in). → Task 2.
- **`build_solution` on a solution with a failing member:** that member reports `ok:false` + its diagnostics and the aggregate is `ok:false`, but the build NEVER throws/crashes and the other members still build; a member with no build system is `'skipped'`, not an error. → Task 1.
- **`runtime query` with a bad/empty Cypher, or a runtime env that doesn't serve a mode:** clean `{ error }`, not a crash; a large result is bounded (first page + a `truncated`/`nextCursor` signal, not an unbounded auto-pager). → Task 3.
- **Signed-out / offline / no-active-solution** for any tool: clean error, no relay-connection leak (one-shots close in `finally`). → Tasks 1, 3, 4, 6, 7.

---

### Task 1: `build_solution` tool (no card) — build the active solution's artifacts

Builds EVERY member of the active solution and reports a per-member outcome. **Owner decision (2026-12-09): artifact build** — per-member `IBuildService.Build` across the solution with a default flavor, NOT a compile/validate-state report. **Run on the most capable model** (it must resolve the member→build-system/flavor enumeration — see the STOP condition below).

**Files:** Modify `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts` (Wiring checklist A); Create `apps/plexus/src/renderer/src/services/workspace/build-solution-service.ts`; register in `app.mu` + `main.js`. Test: `plexus-mcp-server-build-solution.test.ts`, `build-solution-service.test.ts`.

**Interfaces:**
- Produces: `BUILD_SOLUTION_TOOL_NAME='build_solution'`+qualified; `interface BuildSolutionRequest { id: string; flavor?: string }` (optional flavor override; default per member otherwise); `interface BuildMemberOutcome { name: string; ok: boolean; status: string; outputPath?: string; artifacts?: string[]; problems: { message: string; severity: string }[] }`; `interface BuildSolutionResult { id: string; ok: boolean; members: BuildMemberOutcome[]; error?: string }`; `AgentEventKind.BuildSolution`; `AgentChannel.BuildSolutionResult`; `IAgentApi.buildSolutionResult`. `class BuildSolutionService extends ServiceBase` with `static Key`.
- Consumes: `SolutionManagerService.Key.ActiveSolution` (+ its `Members`; guard: no active solution → clean error); `ISolutionServices.Build` (`IBuildService.Build(project: IStorage, buildSystemId: string, flavorId?: string, progress?, options?) → ProjectBuildOutput { Result: BuildResult { Ok, Status, Diagnostics, Artifacts, OutputPath } }`) — origin-agnostic (the SAME local `BuildService` for local + remote members); the member→build-system/flavor enumeration API that `BuildContributor` uses to populate its Build menu (to resolve each member's `buildSystemId` + a default `flavorId`, or honor `req.flavor`); `EnsureMemberGenerated(member)` before building (as `BuildContributor.runBuild` does); `BuildContributor`'s `build-remote`-style output-root convention for the `OutputRootOverride` option; `BuildService.FormatErrors` for diagnostic text; `window.api.agent.buildSolutionResult`.

**Ruling (owner-chosen mechanism):** loop the active solution's members; for each, `EnsureMemberGenerated`, then `Build(member.Storage, buildSystemId, flavorId, reporter?, { OutputRootOverride })`, mapping `ProjectBuildOutput.Result` → a `BuildMemberOutcome` (`ok`/`status`/`outputPath`/`artifacts`/`problems` from `Diagnostics`). Aggregate `ok = members.every(m => m.ok)`. CATCH per-member build failures (a non-`Ok` result AND a thrown build error) into that member's outcome (`ok:false` + diagnostics) — NEVER throw to the agent; one failing member must not stop the others. A member with no build system / no resolvable default flavor → status `'skipped'` with a note (not `ok:false`). **STOP condition:** if the member→build-system/flavor enumeration API cannot be found, or no sensible default flavor exists, report `NEEDS_CONTEXT` (how `BuildContributor` builds its Build menu is where to look) rather than hard-coding a flavor id.

- [ ] **Step 1 (renderer): failing tests** `build-solution-service.test.ts`: (a) a solution with two buildable members replies `{ ok:true, members:[{name,ok:true,status,outputPath/artifacts},…] }`, with `Build` called per member with its resolved system/flavor and `EnsureMemberGenerated` called first; (b) a member whose `Build` returns `Result.Ok:false` → that member `ok:false` + its diagnostics, aggregate `ok:false`, NO throw, the other member still built; (c) a member whose `Build` THROWS is caught into `{ ok:false, … }` and the other members still build; (d) no active solution → clean `{ ok:false, error }`; (e) `req.flavor` overrides the default flavor at the `Build` call.
- [ ] **Step 2: FAIL.**
- [ ] **Step 3 (renderer): implement** `BuildSolutionService` (ctor subscribes `onEvent` for `AgentEventKind.BuildSolution`; `handle`: guard active solution; enumerate `Members`; per member resolve build system + flavor (honor `req.flavor`), `EnsureMemberGenerated`, `Build(...)`, map result + catch per member; reply the aggregate; outer try/catch → `{ ok:false, error }`). Register in `app.mu` + `main.js`.
- [ ] **Step 4: PASS.**
- [ ] **Step 5 (server): test + implement** `requestBuildSolution` (+ pending/resolve/register with `timeoutMs`/close-drain) mirroring `requestCloseSolution`; a whole-solution build can be slow — set a generous `timeoutMs` for this request; wire `agent.ts`/preload/allow-list. **Step 6–8:** FAIL→impl→PASS.
- [ ] **Step 9: Commit** — `feat(agent): build_solution MCP tool (per-member artifact build + outcomes)`

---

### Task 2: origin-aware `diagnostics.refresh` + surface remote diagnostics

Make refresh origin-aware and close the real gap that remote `DiagnosticsPublished` is cached on `RemoteLanguageService` but never reaches `DiagnosticsService` (so remote problems don't show in `diagnostics`/`model`/`solutions` today).

**Files:** Modify `packages/plexus-core/.../solution-explorer/services/solution-workspace-service.ts` (`RefreshFolders` origin-aware) and the plexus-core seam that owns remote diagnostics delivery (feed `RemoteLanguageService.DiagnosticsPublished` → `DiagnosticsService`); possibly `apps/plexus/src/renderer/src/services/workspace/workspace-refresh-service.ts` (the refresh handler). Test: plexus-core `solution-workspace-service` test + a test that a pushed remote diagnostic reaches `DiagnosticsService.All`.

**Interfaces:**
- Consumes: `SolutionOriginRegistry.Key` (member registered → remote, else local); `RemoteLanguageService` `DiagnosticsPublished` signal + `CachedDiagnostics(uri)` + `SyncBuildState()`; `IDevSessionPushes.OnGraphChanged`/`OnDiagnostics`; `DiagnosticsService` (the problems store the W1 tool reads).

- [ ] **Step 1: failing tests** — (a) `RefreshFolders` on a REMOTE member does NOT call the local `RefreshBases`/`ResyncProject` path (which only touch the local base resolver) and instead calls `SyncBuildState()` / awaits the next push; (b) a remote diagnostic pushed via `OnDiagnostics`/`DiagnosticsPublished` is present in `DiagnosticsService.All`.
- [ ] **Step 2: FAIL.**
- [ ] **Step 3: implement** the origin branch in `RefreshFolders` (via `SolutionOriginRegistry`) and the `DiagnosticsPublished → DiagnosticsService` feed (a small plexus-core subscriber that adopts cached remote diagnostics into the store, origin-agnostically alongside how local diagnostics land). Keep local behavior byte-identical.
- [ ] **Step 4: PASS.** Rebuild plexus-core dist; confirm the apps `diagnostics` tool path still green.
- [ ] **Step 5: Commit** — `feat(diagnostics): origin-aware refresh + surface remote published diagnostics`

---

### Task 3: `runtime` tool (no card) — graphs / loaded / query against a deployed environment

Reads a deployed environment's runtime graph via the existing `EnvironmentContentsService` (`RelayAction.Inspect`, connect-and-close). Adds the one missing read (`loaded`).

**Files:** Modify `apps/plexus/src/main/environments/environment-contents-service.ts` (+ `environment-contents-ipc.ts`, `apps/plexus/src/shared/environment-contents-api.ts`, preload `environments` bridge) to add a `LoadedGraph` read; Modify `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts` (Wiring checklist A); Create `apps/plexus/src/renderer/src/services/workspace/runtime-service.ts`; register in `app.mu` + `main.js`. Test: `plexus-mcp-server-runtime.test.ts`, `runtime-service.test.ts`, and an `environment-contents-service` test for `LoadedGraph`.

**Interfaces:**
- Produces: `RUNTIME_TOOL_NAME='runtime'`+qualified; `enum RuntimeMode { Graphs='graphs', Loaded='loaded', Query='query' }`; `interface RuntimeRequest { id: string; mode: RuntimeMode; environment: string; source?: string; cypher?: string }`; `interface RuntimeResult { id: string; graphs?: { name: string; packageCount: number }[]; loaded?: { name: string; packages: { id: string; version: string }[] } | null; rows?: { columns: string[]; items: unknown[][]; truncated: boolean; nextCursor?: string }; error?: string }`; `AgentEventKind.Runtime`; channel + bridge. New: `EnvironmentContentsService.LoadedGraph(target): Promise<GraphLoadedDto | null>` (one-liner `this.With(target, c => c.GetLoadedGraph())`), `EnvironmentsChannel.LoadedGraph`, `environments.LoadedGraph` bridge.
- Consumes: `window.api.environments` (`Contents`, `Cypher`, new `LoadedGraph`) via a renderer seam like `EnvironmentsContentsSource`; `EnvironmentTargetResolver` for env→`TargetRef`. `query` returns the FIRST page only (`items`, `columns`, `truncated`, `nextCursor`) — no unbounded auto-pager.

- [ ] **Step 1: failing tests** — `graphs` returns the env's graph list (from `Contents().Graphs`); `loaded` returns the loaded graph (or null); `query` runs a Cypher and returns one page `{columns, items, truncated}`; a bad cypher / signed-out env replies `{ error }` (no throw).
- [ ] **Step 2: FAIL.**
- [ ] **Step 3: implement** the `LoadedGraph` read (service+channel+bridge) and `RuntimeService` (resolve target; dispatch by mode; map results to the result shapes; try/catch → error). Register in `app.mu` + `main.js`.
- [ ] **Step 4: PASS.**
- [ ] **Step 5 (server): test + implement** `requestRuntime` + pending/resolve/register (`timeoutMs`) + wiring (Checklist A). **Step 6–8:** FAIL→impl→PASS.
- [ ] **Step 9: Commit** — `feat(agent): runtime MCP tool (graphs/loaded/query over a deployed environment)`

---

### Task 4: `contribute_graph` tool (card)

Card tool. On Accept: resolve the target environment, build the active solution's packages via `SolutionPackageBuilder.Build()`, and call `window.api.graphContribute.Contribute(target, graphName, activeSolutionName, packages)`.

**Files:** Modify `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts`, `chat-session.ts`, `chat-sessions-service.ts` (Wiring checklist B); Create `apps/plexus/src/renderer/src/modules/agent-chat/services/contribute-graph-handler.ts`. Test: `plexus-mcp-server-contribute-graph.test.ts`, `contribute-graph-handler.test.ts`.

**Interfaces:**
- Produces: `CONTRIBUTE_GRAPH_TOOL_NAME='contribute_graph'`+qualified; `interface ContributeGraphRequest { id: string; graphName: string; environment: string; source?: string }`; `interface ContributeGraphResult { id: string; contributed: boolean; cancelled?: boolean; graphName?: string; packageCount?: number; error?: string }`; `AgentEventKind.ContributeGraph`; channel + `IAgentApi.contributeGraphResult`; `contributeGraph` callback.
- Consumes: `ConfirmActionCard` (W2); `EnvironmentTargetResolver` (env→`TargetRef`); `SolutionPackageBuilder` (plexus-core) built from `SolutionServices` → `Build()` → packages + active solution name; `window.api.graphContribute.Contribute(...)` + `RelayWire.Unwrap` → `GraphContributeResult { GraphName, PackageCount }`. Card consequence states it contributes the solution's packages to graph `<graphName>` on `<environment>`.

- [ ] **Step 1: failing handler test** — Accept builds packages + calls `graphContribute.Contribute(target, graphName, solutionName, packages)` and replies `{ contributed:true, graphName, packageCount }`; Reject → `{ contributed:false, cancelled:true }`, no contribute; a thrown build/relay error → `{ contributed:false, error }`, card released.
- [ ] **Step 2: FAIL. Step 3: implement** `handleContributeGraph` + `ContributeGraphHandler` (mirror `OpenSolutionHandler`); guard no-active-solution. **Step 4: PASS.**
- [ ] **Step 5 (server): test + implement** `requestContributeGraph` (no timeout; no-sink cancelled; close-drain) + Checklist B wiring. **Step 6–8:** FAIL→impl→PASS.
- [ ] **Step 9: Commit** — `feat(agent): contribute_graph MCP tool (confirm card)`

---

### Task 5: non-interactive BuildRemote (plexus-core) — shared by deploy + run

Extract the "build the remote flavor of a project (member) into a `build-remote` directory, returning its path" logic that `PublishToEnvironmentContributor` and `RunTestContributor` perform, into a reusable NON-interactive method (mirror Task-5-of-W2's `OpenByRef` extraction). No MCP wiring here. **Run on the most capable model** (refactor of shared build logic).

**Files:** Modify `packages/plexus-core/.../solution-explorer/services/publish-to-environment-contributor.ts` / `run-test-contributor.ts` (extract their `BuildRemote` body) into a shared method/home (e.g. a `BuildRemoteFor(member|ref): Promise<BuildRemoteOutcome>` on `ProjectCommandsService` or a small dedicated service both contributors + the MCP handlers call). Test: plexus-core test asserting the extracted method builds the remote flavor and returns the `build-remote` path, and that the existing contributor behavior is unchanged.

**Interfaces:**
- Produces: `BuildRemoteFor(ref: string): Promise<BuildRemoteOutcome>` where `interface BuildRemoteOutcome { outputDir?: string; error?: string }` — resolves the member by ref within the active solution, builds its remote flavor (the same `IBuildService.Build` call the contributors make, with the same `build-remote` output root so `EnvironmentDeployService.RequireBuildDir` accepts it), returns the output path. Both contributors refactored to call it (behavior preserved).
- Consumes: the contributors' existing build path (`IBuildService`, the remote flavor id, the `build-remote` output-root convention). Do NOT change the `RequireBuildDir` contract.

- [ ] **Step 1: failing tests** — `BuildRemoteFor('<member-ref>')` builds the remote flavor and returns a path under `build-remote`; a build failure → `{ error }`; the existing publish/run contributor tests still pass (behavior preserved).
- [ ] **Step 2: FAIL** (`cd packages/plexus-core && npx vitest run`). **Step 3: implement** the extraction; refactor both contributors to delegate. **Step 4: PASS** (incl. pre-existing contributor tests). Rebuild plexus-core dist.
- [ ] **Step 5: Commit** — `feat(plexus-core): non-interactive BuildRemoteFor shared by publish/run`

---

### Task 6: `deploy_application` tool (card)

Card tool. On Accept: resolve the target environment, `BuildRemoteFor(ref)` (Task 5), then `window.api.environmentPublish.Deploy(target, outputDir)`.

**Files:** Modify `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts`, `chat-session.ts`, `chat-sessions-service.ts` (Checklist B); Create `.../agent-chat/services/deploy-application-handler.ts`. Test: `plexus-mcp-server-deploy-application.test.ts`, `deploy-application-handler.test.ts`.

**Interfaces:**
- Produces: `DEPLOY_APPLICATION_TOOL_NAME='deploy_application'`+qualified; `interface DeployApplicationRequest { id: string; ref: string; environment: string; source?: string }`; `interface DeployApplicationResult { id: string; deployed: boolean; cancelled?: boolean; status?: string; appName?: string; appVersion?: string; reason?: string; error?: string }`; `AgentEventKind.DeployApplication`; channel + `IAgentApi.deployApplicationResult`; callback.
- Consumes: `ConfirmActionCard`; `EnvironmentTargetResolver`; `ProjectCommandsService.BuildRemoteFor` (Task 5); `window.api.environmentPublish.Deploy(target, outputDir)` + `RelayWire.Unwrap` → `EnvironmentPublishResult { Status, Reason?, AppName, AppVersion }`. Card consequence states it deploys a running application `<ref>` to environment `<environment>`.

- [ ] **Step 1: failing handler test** — Accept builds-remote + calls `environmentPublish.Deploy(target, outputDir)` and replies the mapped status/appName/appVersion; Reject → cancelled, no build, no deploy; a build/deploy error → `{ deployed:false, error }`, card released. **Step 2: FAIL. Step 3: implement** `handleDeployApplication` + handler (mirror `OpenSolutionHandler`; on a `BuildRemoteFor` `{error}` reply without deploying). **Step 4: PASS.**
- [ ] **Step 5 (server): test + implement** `requestDeployApplication` (no timeout) + Checklist B wiring. **Step 6–8:** FAIL→impl→PASS.
- [ ] **Step 9: Commit** — `feat(agent): deploy_application MCP tool (confirm card)`

---

### Task 7: `run_test` tool (card)

Card tool. On Accept: resolve the target environment, `BuildRemoteFor(ref)` (Task 5), then `window.api.runTest.Run(target, outputDir)`; return the served `AppUrl`.

**Files:** Modify `agent-api.ts`, `plexus-mcp-server.ts`, `agent.ts`, `preload/index.ts`, `chat-session.ts`, `chat-sessions-service.ts` (Checklist B); Create `.../agent-chat/services/run-test-handler.ts`. Test: `plexus-mcp-server-run-test.test.ts`, `run-test-handler.test.ts`.

**Interfaces:**
- Produces: `RUN_TEST_TOOL_NAME='run_test'`+qualified; `interface RunTestRequest { id: string; ref: string; environment: string; source?: string }`; `interface RunTestResult { id: string; ran: boolean; cancelled?: boolean; status?: string; appName?: string; appVersion?: string; appUrl?: string; reason?: string; error?: string }`; `AgentEventKind.RunTest`; channel + `IAgentApi.runTestResult`; callback.
- Consumes: `ConfirmActionCard`; `EnvironmentTargetResolver`; `ProjectCommandsService.BuildRemoteFor` (Task 5); `window.api.runTest.Run(target, outputDir)` + `RelayWire.Unwrap` → `RunTestResult { Status, Reason?, AppName, AppVersion, AppUrl }`. Card consequence states it builds and loads `<ref>` into environment `<environment>`'s runtime for testing.

- [ ] **Step 1: failing handler test** — Accept builds-remote + calls `runTest.Run(target, outputDir)` and replies status + `appUrl`; Reject → cancelled, no build, no run; a build/run error → `{ ran:false, error }`, card released. **Step 2: FAIL. Step 3: implement** `handleRunTest` + handler. **Step 4: PASS.**
- [ ] **Step 5 (server): test + implement** `requestRunTest` (no timeout) + Checklist B wiring. **Step 6–8:** FAIL→impl→PASS.
- [ ] **Step 9: Commit** — `feat(agent): run_test MCP tool (confirm card)`

---

## Self-review notes
- **Spec coverage:** W3 — `build_solution`=T1, origin-aware `diagnostics.refresh`=T2; W4 — `runtime`=T3, `contribute_graph`=T4, `deploy_application`=T6, `run_test`=T7, with T5 the shared non-interactive BuildRemote deploy/run depend on. After this the design's full tool catalog is implemented.
- **Decisions locked:** `build_solution` = **per-member artifact build** across the active solution (owner's 2026-12-09 choice) — `IBuildService.Build` per member with a default flavor (overridable via `req.flavor`), origin-agnostic, aggregating per-member outcomes; failing members reported, never thrown. `runtime.query` returns one page + `truncated`/`nextCursor` (no unbounded auto-pager). deploy/run share one extracted `BuildRemoteFor` and keep the existing `RequireBuildDir` gate. All three heavy tools reuse the W2 `ConfirmActionCard` and the awaited-reply handler shape. No engine change.
- **Dependencies:** T5 precedes T6/T7; T1–T4 independent; order T1→T7. Each task ends with an independently testable deliverable and its own commit.
- **Review Focus** items each have an owning task + test above.
