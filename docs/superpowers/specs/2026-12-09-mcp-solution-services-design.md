# Plexus MCP actions ↔ uniform TODL-solution access — design

Status: **FINAL — ready for approval / planning.** Approach 3 (full lifecycle
parity); tool catalog agreed; builder-check done; single-active model confirmed by
the user 2026-12-09.

## Intent / why

Give the agent one uniform set of MCP actions that manipulate
**solutions / projects / files / references** identically whether the thing was
opened from the local filesystem or from a dev environment, and that span the
whole TODL development lifecycle — orient, read, edit, validate, build, test,
promote, deploy. Today's seven actions are hardwired to the local-file world: the
agent cannot see a remote solution's files, cannot read the model semantically,
gets no build/test feedback, and cannot deploy. The source of a solution must
become an implementation detail behind a common seam.

## Goals

- A single **SolutionRef** identity for live-authoring actions: a member/project
  path (local or `dev-environment://…`) resolving to its solution; relay one-shots
  key off environment + solution identity. (See Two action classes.)
- Actions work the same regardless of origin, riding the existing
  `ISolutionServices` + `IStorage` + `ILanguageService` seam.
- The agent can: discover environments/solutions, open/create/close a solution,
  read the model semantically, read/write files, patch the model, validate,
  build, run tests, promote (`contribute_graph`), and deploy.
- A tool surface sized for good agent tool-selection: ~5 consolidated multi-mode
  tools + ~8 discrete tools + the 3 existing cross-cutting tools (≈16 identities,
  not 22 flat).

## Non-goals

- No changes to the relay wire protocol, the engine's solution model, or
  sign-in/auth. Actions reuse `AccountService` sessions/tokens as-is.
- No UI redesign. Confirmation surfaces reuse the existing card patterns.
- Not replacing the agent's native local file tools; the uniform `files` tool is
  what makes **remote** files reachable and local+remote uniform.

## Anti-goals (failure even if it "works")

- A deploy/promote/run that fires without an explicit per-call confirmation.
- Any environment credential crossing into agent-visible tool output.
- A flat, mode-flagged surface where a consequential verb (deploy) hides behind a
  mode and the model picks it by accident.

## Constraints (workspace conventions — see CLAUDE.md)

- **Layering:** `todl-runtime → todl → mural/plexus-core → apps`. Lower never
  calls up. All new logic is app/plexus-core calling *down* into engine/relay
  seams — allowed. Upward notification stays signal-only (already how renderer
  services observe the engine).
- **OOP, no free functions / module state.** New behaviour lands as classes/
  methods (the MCP server is already a class).
- **Allman braces; PascalCase** for interfaces and public methods.
- **No inline string literals.** Every new tool name, mode token, and
  `AgentEventKind` is a hoisted constant (tool names already live in
  `shared/agent-api.ts` / `model-patch-api.ts`; extend there).
- View models extend `Observable`.

## Current state (groundwork)

### Existing MCP actions
Hosted by `apps/plexus/src/main/agent/plexus-mcp-server.ts`, server key `plexus`,
seen as `mcp__plexus__<name>`; constants in `shared/agent-api.ts`.

| Action | What it does | Origin |
|---|---|---|
| `ask_user_question` | choice card; returns labels | n/a |
| `refresh_project` | disk rescan + revalidate (`SolutionWorkspaceService.RefreshFolders`) | local-only |
| `create_project` | New Project form → `ProjectCommandsService.CreateProject` → `ProjectLifecycle.create` | local-only |
| `get_problems` | read `DiagnosticsService.All` | likely origin-agnostic (verify) |
| `get_skill_context` | typed inputs + model bindings | n/a |
| `propose_model_patch` | TODL patch → `ArchModelGateway` → `ArchModel` → `save()` via `Storage.WriteText`; Accept/Reject | **already origin-agnostic** |
| `approve_tool` | permission hook; per-project allow-list | n/a |

### What already unifies vs diverges
**Unified (editing seam):** `ISolutionServices` = `{ Manager, Language, Build,
Storage }`, selected per active solution by `OriginSelectedSolutionServices`
(local `IntegratedSolutionServices` vs `RemoteSolutionServices`). Files →
`IStorage` (`LocalFileStorage` vs `RemoteFileStorage`, routed by
`StorageService.CreateStorage` on the `dev-environment://` scheme). Model+ref
mutation is identical both ways (ArchModel patch → `.todl` text → `storage`).

**Divergent (env-only, no local analogue):** open+identity
(`OpenFromEnvironmentFlow`: `TargetRef` → relay connect → held `DevelopSession` →
`SelectAuthoring` → `OpenSolution("dev-environment://…")`); the
connection/session lifecycle (`AccountService`, `RelayConnector`,
`DevelopSession`, `MaxInFlight=31`); solution-selection RPCs (`ListSolutions`,
`CreateSolution`, `SelectAuthoring`, `ActiveSolution`); promote/deploy one-shots
(`ContributeGraph`, `DeployApplication`, `LoadRunTest`).

### Key anchors
- MCP server + IPC: `apps/plexus/src/main/agent/{plexus-mcp-server,agent}.ts`.
- Local model mutation: `.../architecture-projects/services/{arch-model-gateway,architecture-model-service}.ts`, `arch-model.ts`; patch apply `model-patch-applier.ts`.
- Seam: `plexus-core .../solution-seams/{solution-services,origin-selected-solution-services,remote/*}.ts`; `.../storage/{local,remote}-file-storage.ts`, `storage-service.ts`.
- Env open/lifecycle: `.../solution-explorer/services/open-from-environment-flow.ts`; `apps/plexus/src/main/account/{account-service,relay-connector,develop-session}.ts`.
- Env one-shots: `apps/plexus/src/main/{env-solutions,graph-contribute,environment-publish,environment-run-test}/*` (+ their `*-ipc.ts`).
- Protocol: `@pragmatic-tech-ai/pragmatic-protocol` `dist/client/pragmatic-client.d.ts`, `dist/dto/wire-dtos.d.ts`, `dist/contracts/{solution,graph}-protocol.d.ts`.

## Approaches considered

1. **Operate on what's open (origin-blind).** Agent acts only on solutions a human
   opened; generalize addressing + validate; no connect/create/deploy. *Smallest;
   agent can't reach environments itself.*
2. **Open/create by identity.** + discover/open/create solutions by identity
   (local path or env). *Medium; exposes relay/session lifecycle to actions.*
3. **Full lifecycle parity (CHOSEN).** + build/test/promote/deploy. *Largest, but
   it is the stated intent: the agent should own the whole TODL lifecycle.*

**Chosen: 3.** The user's goal is agent ownership of the full lifecycle. 1 and 2
are strict subsets and define the early waves (below). 3 is additive on top.

## The design

### SolutionRef — the one identity
Every action that targets live-authoring state takes `ref` = a path identifying a
**member/project** (a local path or a `dev-environment://…` locator), which also
resolves its owning solution. This matches the existing `propose_model_patch`
`projectPath`. Resolution reuses `ArchModelGateway.resolve`/`ActiveSolutionMembers`.
Relay one-shots instead take an **environment + solution identity**
(`TargetRef` + solution name/id) and need no open solution.

### Two action classes (the engine is single-active-solution)
`IManager` holds ONE `ActiveSolution`; `OriginSelectedSolutionServices.Current`
resolves services from it, and `OpenSolution` REPLACES it. So:

- **Live-authoring actions** — `files`, `model`, `propose_model_patch`,
  `diagnostics`, `build_solution` — run against the single active solution via its
  live `ISolutionServices`/`IStorage`/`Language`. `ref` is a **guard**: it must
  resolve within the active solution, else the action errors telling the agent to
  `open_solution` first. There is no concurrent multi-solution editing.
- **Relay one-shots** — `solutions.{environments,list,create}`, `contribute_graph`,
  `deploy_application`, `run_test`, `runtime.*` — are stateless relay calls keyed by
  env + solution identity through main's services; unaffected by what is open.

### Routing pattern
Reuse the existing mechanism unchanged: a tool handler on `PlexusMcpServer` mints
an id, emits a tagged `AgentEvent` on the sink, blocks on a `pending*` resolver;
`agent.ts` forwards over IPC; a renderer service handles it and calls back a
`resolve*`. The renderer owns the active solution's `ISolutionServices`, storage, and
language service, and already reaches main's env services over existing IPC
(`env-solutions-ipc`, graph-contribute, deploy, run-test). So **all new tools use
the sink→renderer→resolve round-trip**, with the renderer dispatching live-authoring tools to the ACTIVE solution and
relay one-shots to main's services (env discover/create/contribute/deploy/run-test).

### Gating model — two tiers
- **Lightweight (allow-list):** `files` writes/moves/deletes route through the
  existing `approve_tool` hook — same per-project allow-list as a native `Write`.
  High-frequency, low-consequence-per-call. The `files` handler calls
  `requestApproval` itself (it is an MCP tool, not CLI-routed), reusing the same
  rule store/keys as a native `Write`.
- **Heavy (explicit per-call card, no "always"):** `open_solution`,
  `create_solution`, `run_test`, `contribute_graph`, `deploy_application` each
  surface a confirmation card modeled on `propose_model_patch`'s Accept/Reject —
  **no persistent allow-always** (a one-time approval must not green-light every
  future deploy). `propose_model_patch` keeps its existing preview card.

### Tool catalog

**Consolidated (multi-mode; reads ungated):**

| Tool | Modes | Backing |
|---|---|---|
| `solutions` | `environments`, `list`, `open`, `active`, `describe`, `metamodel` | `AccountService.Targets`, `ListSolutions` + local recents, `ActiveSolutionMembers`, `ActiveSolution`, solution/member + base bindings, meta-model concepts/fields/ref-kinds |
| `model` | `entity`, `entities`, `references`, `definition` | `ModelView` + its `Repository`, `ReferencesAt`, `DefinitionAt` via `ISolutionServices.Language` (NO cypher — the authoring model has none) |
| `diagnostics` | `refresh` (rescan+revalidate, origin-aware), `problems` (read current) | replaces `refresh_project`+`get_problems`; `SolutionWorkspaceService`/push + `DiagnosticsService.All` |
| `files` | `read`, `list`, `write`✱, `move`✱, `delete`✱ | the solution member's `IStorage` (local or remote); ✱ = allow-list gated |
| `runtime` | `graphs`, `loaded`, `query`(cypher) | `ListGraphs`, `GetLoadedGraph`, `CypherQuery` against an environment's DEPLOYED runtime graph (env-contents-service), NOT the authoring model; deferrable, last wave |

**Discrete (each its own tool):**

| Tool | Gate | Backing |
|---|---|---|
| `propose_model_patch` | preview card | kept; `ref` broadened to any origin |
| `open_solution` | heavy card (states "closes current solution") | REPLACES the active solution. Needs a NEW non-interactive, ref-driven entry into `OpenFromEnvironmentFlow` (today it pops an interactive target picker); honors the engine dirty-discard prompt. `select_authoring` folded in |
| `create_solution` | heavy card | local `ProjectLifecycle.create` or env `CreateSolution` |
| `close_solution` | — | drop member / close `DevelopSession` origin |
| `build_solution` | — | `ISolutionServices.Build`; report `buildState` |
| `run_test` | heavy card | `LoadRunTest` (`RunTestService`) |
| `contribute_graph` | heavy card | `ContributeGraph` (`GraphContributeService`) |
| `deploy_application` | heavy card | `DeployApplication` (`EnvironmentDeployService`) |

**Kept cross-cutting:** `ask_user_question`, `approve_tool`, `get_skill_context`.

Retired: `refresh_project` (→ `diagnostics.refresh`), `create_project`
(→ `create_solution`). `get_problems` → `diagnostics.problems`. Decide whether to
keep the old qualified names as back-compat aliases for one release
(**builder's call, lean: alias for one release, then remove**).

### Phasing (waves — delivers agent competence before the heavy end)
- **W1 — orient + edit (= approach 1 core):** SolutionRef; `solutions`(read
  modes), `model`(read modes), `diagnostics`, `files` read; broaden
  `propose_model_patch` + `files` writes to any origin. Agent becomes competent on
  already-open solutions, local or remote.
- **W2 — reach (= approach 2):** `open_solution`, `create_solution`,
  `close_solution`; `solutions` discovery modes fully wired.
- **W3 — build/validate depth:** `build_solution`; `diagnostics.refresh`
  origin-aware for remote (push-driven).
- **W4 — promote/deploy (= approach 3 tail):** `run_test`, `contribute_graph`,
  `deploy_application`, optional `runtime`.

## What's left to the builder

- Exact zod input schemas per tool/mode; the new `AgentEventKind`s and
  `resolve*`/`pending*` maps on `PlexusMcpServer`; renderer handler wiring per
  tool; any new IPC channels for env one-shots not already exposed to the renderer.
- The heavy-confirmation card component (model on `ModelPatchCard`) and its
  event/resolve plumbing.
- TDD per the repo norm (vitest; main + renderer; integration mirrors
  `open-from-env.integration.test.ts`). Each wave independently shippable.
- Whether `diagnostics.refresh` for remote is a no-op that waits on
  `OnGraphChanged` or an explicit revalidate (builder's call during W3).

## Decisions

Builder-check corrections folded in (my calls, 2026-12-09):
- `model` drops cypher (authoring model has none); cypher lives only in `runtime`
  against a deployed runtime graph.
- `ref` identifies a member/project (matches existing `projectPath`), not a bare
  solution.
- Single-active-solution reality → two action classes; live-authoring `ref` is a
  guard, `open_solution` is a destructive active-solution switch.
- `files` writes gate via a direct `requestApproval` call (native-`Write` allow-list).
- `diagnostics.problems` on remote: W1 verification item.

### Resolved — single-active editing (user-confirmed 2026-12-09)
The agent edits only the one active solution; editing a different one requires
`open_solution`, which REPLACES the current (confirmation card + dirty-discard).
Discover/create/promote/deploy/run-test one-shots are not so limited. Multi-active
editing is explicitly out of scope (would require a `todl` engine change).
