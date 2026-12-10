// One in-process HTTP MCP server hosting Plexus's agent-facing tools, pointed at
// by the `claude` CLI via --mcp-config. It exposes these tools under the single
// server key `plexus`:
//
//   • ask_user_question  — surfaces a choice card and BLOCKS until the user
//     answers (resolveAnswer), returning the answer as the tool result.
//   • refresh_project    — asks the renderer to re-scan + re-validate a project
//     and BLOCKS until it posts a summary (resolveRefresh), returned as output.
//   • create_project     — opens the New Project form and BLOCKS until the user
//     confirms/cancels (resolveCreate), returning the outcome.
//   • get_problems       — asks the renderer for the current diagnostics list and
//     BLOCKS until it posts them (resolveProblems), returned as output.
//
// Both tool calls land in Plexus main (same process as the event push), so there
// is no separate MCP subprocess or bridge: the call arrives here, an event rides
// the shared sink to the renderer, and the reply flows back over the still-open
// HTTP tool-call response. The model sees the tools as
// `mcp__plexus__ask_user_question` and `mcp__plexus__refresh_project`; allow-list
// both via --allowedTools to skip the headless permission prompt.
//
// (Formerly two separate servers — AskUserQuestionServer + PlexusWorkspaceServer
// — merged into one listener with two registered tools.)
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import {
    AgentEventKind,
    APPROVE_TOOL_NAME,
    ASK_TOOL_NAME,
    CREATE_PROJECT_TOOL_NAME,
    DIAGNOSTICS_TOOL_NAME,
    DiagnosticsMode,
    CLOSE_SOLUTION_TOOL_NAME,
    CREATE_SOLUTION_TOOL_NAME,
    OPEN_SOLUTION_TOOL_NAME,
    CONTRIBUTE_GRAPH_TOOL_NAME,
    DEPLOY_APPLICATION_TOOL_NAME,
    RUN_TEST_TOOL_NAME,
    BUILD_SOLUTION_TOOL_NAME,
    RUNTIME_TOOL_NAME,
    RuntimeMode,
    FILES_TOOL_NAME,
    FILES_TOOL_QUALIFIED,
    FilesMode,
    GET_PROBLEMS_TOOL_NAME,
    GET_SKILL_CONTEXT_TOOL_NAME,
    MCP_SERVER_KEY,
    MODEL_TOOL_NAME,
    SOLUTIONS_TOOL_NAME,
    SolutionsMode,
    type SolutionsRequest,
    type SolutionsResult,
    ModelQueryMode,
    ProblemSeverity,
    REFRESH_TOOL_NAME,
    ToolApprovalDecision,
    type AgentEvent,
    type ApprovalRule,
    type CreateProjectPrefill,
    type CreateProjectResult,
    type CloseSolutionRequest,
    type CloseSolutionResult,
    type CreateSolutionRequest,
    type CreateSolutionResult,
    type ContributeGraphRequest,
    type ContributeGraphResult,
    type DeployApplicationRequest,
    type DeployApplicationResult,
    type RunTestRequest,
    type RunTestResult,
    type OpenSolutionRequest,
    type OpenSolutionResult,
    type BuildSolutionRequest,
    type BuildSolutionResult,
    type RuntimeRequest,
    type RuntimeResult,
    type FilesRequest,
    type FilesResult,
    type GetProblemsResult,
    type ModelQueryRequest,
    type ModelQueryResult,
    type Question,
    type QuestionAnswer,
    type RefreshProjectResult,
    type TaggedAgentEvent,
    type ToolApprovalAnswer,
} from '../../shared/agent-api.js'
import {
    PROPOSE_MODEL_PATCH_TOOL_NAME, ModelPatchDecision,
    type ModelPatch, type ModelPatchAnswer,
} from '../../shared/model-patch-api.js'
import { ruleFor, matches, type RuleStore } from './tool-approval-rules.js'
import { SkillContextStore } from './skill-context-store.js'
import type { SkillContext } from '../../shared/skill-context-api.js'

// The verdict JSON the CLI's permission hook expects: allow (optionally with an
// echoed/edited input) or deny with a message. This is the sole resolver/return
// type for the approval path.
type Verdict = { behavior: 'allow'; updatedInput: unknown } | { behavior: 'deny'; message: string }

const optionSchema = z.object({ label: z.string(), description: z.string().optional() })
const questionSchema = z.object({
    question: z.string(),
    header: z.string(),
    multiSelect: z.boolean(),
    options: z.array(optionSchema),
})

export class PlexusMcpServer
{
    private httpServer: http.Server | undefined
    private url = ''
    private sink: ((tagged: TaggedAgentEvent) => void) | undefined
    // Pending tool calls awaiting a UI reply, keyed by the id we minted. Kept in
    // two typed maps — answer resolvers vs refresh resolvers — but the id space is
    // shared (`q…` vs `r…` prefixes keep them distinct).
    private readonly pendingAnswers = new Map<string, (answers: QuestionAnswer['answers']) => void>()
    private readonly pendingRefresh = new Map<string, (result: RefreshProjectResult) => void>()
    private readonly pendingCreate = new Map<string, (result: CreateProjectResult) => void>()
    private readonly pendingProblems = new Map<string, (result: GetProblemsResult) => void>()
    private readonly pendingFiles = new Map<string, (result: FilesResult) => void>()
    private readonly pendingModelQuery = new Map<string, (result: ModelQueryResult) => void>()
    private readonly pendingCreateSolution = new Map<string, (result: CreateSolutionResult) => void>()
    private readonly pendingOpenSolution = new Map<string, (result: OpenSolutionResult) => void>()
    private readonly pendingCloseSolution = new Map<string, (result: CloseSolutionResult) => void>()
    private readonly pendingBuildSolution = new Map<string, (result: BuildSolutionResult) => void>()
    private readonly pendingContributeGraph = new Map<string, (result: ContributeGraphResult) => void>()
    private readonly pendingDeployApplication = new Map<string, (result: DeployApplicationResult) => void>()
    private readonly pendingRunTest = new Map<string, (result: RunTestResult) => void>()
    private readonly pendingRuntime = new Map<string, (result: RuntimeResult) => void>()
    private readonly pendingSolutions = new Map<string, (result: SolutionsResult) => void>()
    // Pending tool-approval requests, keyed by minted id → a resolver that takes the
    // user's decision (or a timeout-supplied AllowOnce).
    private readonly pendingApprovals = new Map<string, (decision: ToolApprovalDecision) => void>()
    // Pending propose_model_patch calls, keyed by minted id → resolver for the user's
    // accept/reject decision (see model-patch-api).
    private readonly pendingModelPatches = new Map<string, (answer: ModelPatchAnswer) => void>()
    // Session-scoped allow-list (cleared on process exit). The persistent per-project
    // list lives in `ruleStore`; both are consulted on each request.
    private readonly sessionRules: ApprovalRule[] = []
    private ruleStore: RuleStore | undefined
    private projectKey = ''
    // Test aid: id of the most recent pending approval (lets a test resolve without
    // scraping the emitted event).
    public LastApprovalId = ''
    // One-time log of the CLI's raw permission-tool args (its wire schema is
    // undocumented — see Task 4 Step 6).
    private loggedApprovalArgs = false
    // Monotonic id source — no Date.now/Math.random (keeps behaviour deterministic
    // and dependency-free).
    private seq = 0
    private static readonly FilesNoWindow = 'No Plexus window is available to access files.'
    private static readonly FilesTimeout = 'Timed out waiting for the Plexus UI to complete the file operation.'
    private static readonly ModelNoWindow = 'No Plexus window is available to query the model.'
    private static readonly ModelTimeout = 'Timed out waiting for the Plexus UI to answer the model query.'
    private static readonly CloseSolutionNoWindow = 'No Plexus window is available to close the solution.'
    private static readonly CloseSolutionTimeout = 'Timed out waiting for the Plexus UI to close the solution.'
    private static readonly BuildSolutionNoWindow = 'No Plexus window is available to build the solution.'
    private static readonly BuildSolutionTimeout = 'Timed out waiting for the Plexus UI to build the solution.'
    private static readonly RuntimeNoWindow = 'No Plexus window is available to read the runtime environment.'
    private static readonly RuntimeTimeout = 'Timed out waiting for the Plexus UI to read the runtime environment.'
    private static readonly SolutionsNoWindow = 'No Plexus window is available to query solutions.'
    private static readonly SolutionsTimeout = 'Timed out waiting for the Plexus UI to answer the solutions query.'
    private static readonly CreateSolutionNoWindow = 'No Plexus window is available to create a solution.'
    private static readonly ContributeGraphNoWindow = 'No Plexus window is available to contribute a graph.'
    private static readonly DeployApplicationNoWindow = 'No Plexus window is available to deploy an application.'
    private static readonly RunTestNoWindow = 'No Plexus window is available to run a test.'
    private static readonly OpenSolutionNoWindow = 'No Plexus window is available to open a solution.'
    private static readonly ServerClosed = 'Server closed.'
    private static readonly CreateProjectDescription =
        'Open the New Project form in the chat so the user can create a project. Optionally '
        + 'prefill `name`, `type`, `location`, and — for a type that binds bases (a library binds '
        + '`metaModels`; an architecture binds `metaModels` plus `libraries`) — the base bindings by '
        + 'published id + version. The user reviews and confirms (or cancels). Returns the created '
        + 'project\'s folder and name, or a cancelled/error outcome. `location` is ignored when the '
        + 'active solution was opened from a dev environment — the project is created inside that solution.'
    private static readonly DenyBehavior = 'deny'

    // One transport per MCP session (the CLI initialises once, then reuses it).
    private readonly transports = new Map<string, StreamableHTTPServerTransport>()

    // Per-session skill-run context, read back by the get_skill_context tool. Fed
    // by the renderer over IPC right before a skill's first turn.
    private readonly skillContext = new SkillContextStore()

    // timeoutMs guards refresh_project against a dead/absent renderer so the tool
    // never hangs. ask_user_question has no timeout — the user may take their time.
    // buildTimeoutMs is a separate, generous guard for build_solution: a whole-solution
    // artifact build (every member) can be slow, so it gets far longer than the quick
    // read/refresh round-trips before giving up on the renderer.
    constructor(private readonly timeoutMs = 30000, private readonly buildTimeoutMs = 600000) {}

    // Renderer→server context handoff (via IPC in agent.ts). Set before the turn,
    // cleared on session close.
    public setSkillContext(sessionId: string, context: SkillContext): void { this.skillContext.set(sessionId, context) }
    public clearSkillContext(sessionId: string): void { this.skillContext.clear(sessionId) }
    public skillContextFor(sessionId: string): SkillContext { return this.skillContext.get(sessionId) }

    // The MCP endpoint URL to hand the CLI via --mcp-config (empty until listen()).
    public get Url(): string { return this.url }

    // Wire the event push so tool calls can surface UI. Set by the agent IPC layer
    // to the same sink that feeds AgentChannel.Event.
    public setSink(sink: (tagged: TaggedAgentEvent) => void): void { this.sink = sink }

    // Push one tool-driven event tagged with the conversation that triggered it.
    private emit(sessionId: string, event: AgentEvent): void { this.sink?.({ SessionId: sessionId, Event: event }) }

    // Deliver the user's answer to a blocked ask_user_question call; no-op if stale.
    public resolveAnswer(answer: QuestionAnswer): void
    {
        const done = this.pendingAnswers.get(answer.id)
        if (done === undefined) return
        this.pendingAnswers.delete(answer.id)
        done(answer.answers)
    }

    // Point the approval path at a persistent rule store scoped to a project (the
    // agent's working directory). Re-called on each session start/turn so per-project
    // scope stays correct.
    public setRuleStore(store: RuleStore, projectKey: string): void { this.ruleStore = store; this.projectKey = projectKey }

    // Deliver the user's verdict to a blocked approve_tool call; no-op if stale.
    // First-wins (idempotent): the renderer's answer and the safety timeout can't
    // both resolve the same request.
    public resolveApproval(answer: ToolApprovalAnswer): void
    {
        const done = this.pendingApprovals.get(answer.id)
        if (done === undefined) return
        this.pendingApprovals.delete(answer.id)
        done(answer.decision)
    }

    // The permission hook: decide whether `toolName`+`input` may run. A session or
    // persistent rule HIT allows immediately (no card). A MISS emits a ToolApproval
    // event and blocks until the user answers or a safety timer (< the CLI's 30s
    // MCP_TIMEOUT) auto-allows once. AllowAlways persists a rule (session + store).
    public requestApproval(sessionId: string, toolName: string, input: unknown): Promise<Verdict>
    {
        // Allow-list check (session first, then persistent) — no card on a hit.
        if (this.sessionRules.some((r) => matches(r, toolName, input))
            || (this.ruleStore?.matches(this.projectKey, toolName, input) ?? false))
        {
            return Promise.resolve({ behavior: 'allow', updatedInput: input })
        }
        const id = `a${(this.seq += 1)}`
        this.LastApprovalId = id
        const rule = ruleFor(toolName, input)
        const command = typeof (input as { command?: unknown })?.command === 'string'
            ? (input as { command: string }).command : undefined
        // No sink (probe/headless) → auto allow-once so the tool round-trip completes.
        if (this.sink === undefined) return Promise.resolve({ behavior: 'allow', updatedInput: input })
        return new Promise<Verdict>((resolve) =>
        {
            // Safety net: if the renderer never answers (window closed), allow-once
            // before the CLI's 30s MCP_TIMEOUT so it can't hang.
            const timer = setTimeout(() =>
            {
                if (this.pendingApprovals.delete(id)) resolve({ behavior: 'allow', updatedInput: input })
            }, 25000)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingApprovals.set(id, (decision) =>
            {
                clearTimeout(timer)
                if (decision === ToolApprovalDecision.Deny) { resolve({ behavior: 'deny', message: 'Denied by the user in Plexus.' }); return }
                if (decision === ToolApprovalDecision.AllowAlways)
                {
                    this.sessionRules.push(rule)
                    this.ruleStore?.add(this.projectKey, rule)
                }
                resolve({ behavior: 'allow', updatedInput: input })
            })
            this.emit(sessionId, { Kind: AgentEventKind.ToolApproval, Request: { id, toolName, command, prefix: rule.prefix } })
        })
    }

    // Deliver the renderer's summary to a blocked refresh_project call; no-op if stale.
    public resolveRefresh(result: RefreshProjectResult): void
    {
        const done = this.pendingRefresh.get(result.id)
        if (done === undefined) return
        this.pendingRefresh.delete(result.id)
        done(result)
    }

    // Emit a RefreshProject request and await the renderer's result. No sink (probe
    // / headless test) → resolve with an error so the round-trip still completes.
    public requestRefresh(sessionId: string, path?: string): Promise<RefreshProjectResult>
    {
        const id = `r${(this.seq += 1)}`
        if (this.sink === undefined)
        {
            return Promise.resolve({ id, projects: [], error: 'No Plexus window is available to refresh.' })
        }
        return new Promise((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingRefresh.delete(id))
                {
                    resolve({ id, projects: [], error: 'Timed out waiting for the Plexus UI to refresh.' })
                }
            }, this.timeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingRefresh.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.RefreshProject, Request: { id, path } })
        })
    }

    // Deliver the renderer's outcome to a blocked create_project call; no-op if stale.
    public resolveCreate(result: CreateProjectResult): void
    {
        const done = this.pendingCreate.get(result.id)
        if (done === undefined) return
        this.pendingCreate.delete(result.id)
        done(result)
    }

    // Emit a CreateProject request and await the renderer's outcome. No timeout —
    // a human fills the form. No sink (probe/headless) → resolve with an error so
    // the round-trip still completes.
    public requestCreateProject(sessionId: string, prefill?: CreateProjectPrefill): Promise<CreateProjectResult>
    {
        const id = `c${(this.seq += 1)}`
        if (this.sink === undefined)
            return Promise.resolve({ id, created: false, error: 'No Plexus window is available to create a project.' })
        return new Promise((resolve) =>
        {
            this.pendingCreate.set(id, resolve)
            this.emit(sessionId, { Kind: AgentEventKind.CreateProject, Request: { id, prefill } })
        })
    }

    // Deliver the renderer's problems list to a blocked get_problems call; no-op if stale.
    public resolveProblems(result: GetProblemsResult): void
    {
        const done = this.pendingProblems.get(result.id)
        if (done === undefined) return
        this.pendingProblems.delete(result.id)
        done(result)
    }

    // Deliver the renderer's storage outcome to a blocked files call; no-op if stale.
    public resolveFiles(result: FilesResult): void
    {
        const done = this.pendingFiles.get(result.id)
        if (done === undefined) return
        this.pendingFiles.delete(result.id)
        done(result)
    }

    // The `files` tool: read/list reply directly; write/move/delete are gated by
    // requestApproval FIRST (a denial returns an error without emitting a Files event).
    // Then emit a Files request and await the renderer's outcome, guarded by timeoutMs.
    public async requestFiles(sessionId: string, req: Omit<FilesRequest, 'id'>): Promise<FilesResult>
    {
        const id = `f${(this.seq += 1)}`
        if (this.sink === undefined) return { id, error: PlexusMcpServer.FilesNoWindow }
        if (req.mode === FilesMode.Write || req.mode === FilesMode.Move || req.mode === FilesMode.Delete)
        {
            const verdict = await this.requestApproval(sessionId, FILES_TOOL_QUALIFIED, req)
            if (verdict.behavior === PlexusMcpServer.DenyBehavior) return { id, error: verdict.message }
        }
        return new Promise<FilesResult>((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingFiles.delete(id)) resolve({ id, error: PlexusMcpServer.FilesTimeout })
            }, this.timeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingFiles.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.Files, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's model-query outcome to a blocked model call; no-op if stale.
    public resolveModelQuery(result: ModelQueryResult): void
    {
        const done = this.pendingModelQuery.get(result.id)
        if (done === undefined) return
        this.pendingModelQuery.delete(result.id)
        done(result)
    }

    // Deliver the renderer's solutions outcome to a blocked solutions call; no-op if stale.
    public resolveSolutions(result: SolutionsResult): void
    {
        const done = this.pendingSolutions.get(result.id)
        if (done === undefined) return
        this.pendingSolutions.delete(result.id)
        done(result)
    }

    // Deliver the renderer's close outcome to a blocked close_solution call; no-op if stale.
    public resolveCloseSolution(result: CloseSolutionResult): void
    {
        const done = this.pendingCloseSolution.get(result.id)
        if (done === undefined) return
        this.pendingCloseSolution.delete(result.id)
        done(result)
    }

    // The `close_solution` tool: a direct action, no card and no approval. Emit a CloseSolution
    // request and await the renderer's outcome, guarded by timeoutMs.
    public requestCloseSolution(sessionId: string, req: Omit<CloseSolutionRequest, 'id'>): Promise<CloseSolutionResult>
    {
        const id = `cs${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, closed: false, error: PlexusMcpServer.CloseSolutionNoWindow })
        return new Promise<CloseSolutionResult>((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingCloseSolution.delete(id)) resolve({ id, closed: false, error: PlexusMcpServer.CloseSolutionTimeout })
            }, this.timeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingCloseSolution.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.CloseSolution, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's build outcome to a blocked build_solution call; no-op if stale.
    public resolveBuildSolution(result: BuildSolutionResult): void
    {
        const done = this.pendingBuildSolution.get(result.id)
        if (done === undefined) return
        this.pendingBuildSolution.delete(result.id)
        done(result)
    }

    // The `build_solution` tool: a direct action, no card and no approval. Emit a BuildSolution
    // request and await the renderer's per-member outcome, guarded by the generous buildTimeoutMs
    // (a whole-solution build can be slow).
    public requestBuildSolution(sessionId: string, req: Omit<BuildSolutionRequest, 'id'>): Promise<BuildSolutionResult>
    {
        const id = `bs${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, ok: false, members: [], error: PlexusMcpServer.BuildSolutionNoWindow })
        return new Promise<BuildSolutionResult>((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingBuildSolution.delete(id)) resolve({ id, ok: false, members: [], error: PlexusMcpServer.BuildSolutionTimeout })
            }, this.buildTimeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingBuildSolution.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.BuildSolution, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's read outcome to a blocked runtime call; no-op if stale.
    public resolveRuntime(result: RuntimeResult): void
    {
        const done = this.pendingRuntime.get(result.id)
        if (done === undefined) return
        this.pendingRuntime.delete(result.id)
        done(result)
    }

    // The `runtime` tool: a read-only look at a deployed environment's graphs / loaded graph / one
    // Cypher page. No card and no approval — emit a Runtime request and await the renderer's reply,
    // guarded by timeoutMs so a dead renderer never hangs the tool.
    public requestRuntime(sessionId: string, req: Omit<RuntimeRequest, 'id'>): Promise<RuntimeResult>
    {
        const id = `rt${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, error: PlexusMcpServer.RuntimeNoWindow })
        return new Promise<RuntimeResult>((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingRuntime.delete(id)) resolve({ id, error: PlexusMcpServer.RuntimeTimeout })
            }, this.timeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingRuntime.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.Runtime, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's card outcome to a blocked create_solution call; no-op if stale.
    public resolveCreateSolution(result: CreateSolutionResult): void
    {
        const done = this.pendingCreateSolution.get(result.id)
        if (done === undefined) return
        this.pendingCreateSolution.delete(result.id)
        done(result)
    }

    // The `create_solution` tool: a card-gated action. Emit a CreateSolution request and await
    // the user's decision. No timeout — a human reviews the card. No sink → resolve cancelled
    // so the round-trip still completes.
    public requestCreateSolution(sessionId: string, req: Omit<CreateSolutionRequest, 'id'>): Promise<CreateSolutionResult>
    {
        const id = `cr${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, created: false, cancelled: true, error: PlexusMcpServer.CreateSolutionNoWindow })
        return new Promise<CreateSolutionResult>((resolve) =>
        {
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingCreateSolution.set(id, resolve)
            this.emit(sessionId, { Kind: AgentEventKind.CreateSolution, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's card outcome to a blocked open_solution call; no-op if stale.
    public resolveOpenSolution(result: OpenSolutionResult): void
    {
        const done = this.pendingOpenSolution.get(result.id)
        if (done === undefined) return
        this.pendingOpenSolution.delete(result.id)
        done(result)
    }

    // The `open_solution` tool: a card-gated action. Emit an OpenSolution request and await the
    // user's decision. No timeout — a human reviews the card. No sink → resolve cancelled.
    public requestOpenSolution(sessionId: string, req: Omit<OpenSolutionRequest, 'id'>): Promise<OpenSolutionResult>
    {
        const id = `os${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, opened: false, cancelled: true, error: PlexusMcpServer.OpenSolutionNoWindow })
        return new Promise<OpenSolutionResult>((resolve) =>
        {
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingOpenSolution.set(id, resolve)
            this.emit(sessionId, { Kind: AgentEventKind.OpenSolution, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's card outcome to a blocked contribute_graph call; no-op if stale.
    public resolveContributeGraph(result: ContributeGraphResult): void
    {
        const done = this.pendingContributeGraph.get(result.id)
        if (done === undefined) return
        this.pendingContributeGraph.delete(result.id)
        done(result)
    }

    // The `contribute_graph` tool: a card-gated action. Emit a ContributeGraph request and await the
    // user's decision. No timeout — a human reviews the card. No sink → resolve cancelled.
    public requestContributeGraph(sessionId: string, req: Omit<ContributeGraphRequest, 'id'>): Promise<ContributeGraphResult>
    {
        const id = `cg${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, contributed: false, cancelled: true, error: PlexusMcpServer.ContributeGraphNoWindow })
        return new Promise<ContributeGraphResult>((resolve) =>
        {
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingContributeGraph.set(id, resolve)
            this.emit(sessionId, { Kind: AgentEventKind.ContributeGraph, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's card outcome to a blocked deploy_application call; no-op if stale.
    public resolveDeployApplication(result: DeployApplicationResult): void
    {
        const done = this.pendingDeployApplication.get(result.id)
        if (done === undefined) return
        this.pendingDeployApplication.delete(result.id)
        done(result)
    }

    // The `deploy_application` tool: a card-gated action. Emit a DeployApplication request and await the
    // user's decision. No timeout — a human reviews the card. No sink → resolve cancelled.
    public requestDeployApplication(sessionId: string, req: Omit<DeployApplicationRequest, 'id'>): Promise<DeployApplicationResult>
    {
        const id = `da${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, deployed: false, cancelled: true, error: PlexusMcpServer.DeployApplicationNoWindow })
        return new Promise<DeployApplicationResult>((resolve) =>
        {
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingDeployApplication.set(id, resolve)
            this.emit(sessionId, { Kind: AgentEventKind.DeployApplication, Request: { ...req, id } })
        })
    }

    // Deliver the renderer's card outcome to a blocked run_test call; no-op if stale.
    public resolveRunTest(result: RunTestResult): void
    {
        const done = this.pendingRunTest.get(result.id)
        if (done === undefined) return
        this.pendingRunTest.delete(result.id)
        done(result)
    }

    // The `run_test` tool: a card-gated action. Emit a RunTest request and await the user's decision.
    // No timeout — a human reviews the card. No sink → resolve cancelled.
    public requestRunTest(sessionId: string, req: Omit<RunTestRequest, 'id'>): Promise<RunTestResult>
    {
        const id = `tr${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, ran: false, cancelled: true, error: PlexusMcpServer.RunTestNoWindow })
        return new Promise<RunTestResult>((resolve) =>
        {
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingRunTest.set(id, resolve)
            this.emit(sessionId, { Kind: AgentEventKind.RunTest, Request: { ...req, id } })
        })
    }

    // The read-only `solutions` tool: no approval. Emit a Solutions request and await the
    // renderer's answer, guarded by timeoutMs.
    public requestSolutions(sessionId: string, req: Omit<SolutionsRequest, 'id'>): Promise<SolutionsResult>
    {
        const id = `sl${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, error: PlexusMcpServer.SolutionsNoWindow })
        return new Promise<SolutionsResult>((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingSolutions.delete(id)) resolve({ id, error: PlexusMcpServer.SolutionsTimeout })
            }, this.timeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingSolutions.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.Solutions, Request: { ...req, id } })
        })
    }

    // The read-only `model` tool: no approval. Emit a ModelQuery request and await the
    // renderer's answer, guarded by timeoutMs.
    public requestModelQuery(sessionId: string, req: Omit<ModelQueryRequest, 'id'>): Promise<ModelQueryResult>
    {
        const id = `mq${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({ id, error: PlexusMcpServer.ModelNoWindow })
        return new Promise<ModelQueryResult>((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingModelQuery.delete(id)) resolve({ id, error: PlexusMcpServer.ModelTimeout })
            }, this.timeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingModelQuery.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.ModelQuery, Request: { ...req, id } })
        })
    }

    // Dispatch the `diagnostics` tool to the refresh or problems request by mode.
    public requestDiagnostics(
        sessionId: string, mode: DiagnosticsMode, path?: string, severity?: ProblemSeverity,
    ): Promise<RefreshProjectResult | GetProblemsResult>
    {
        return mode === DiagnosticsMode.Refresh
            ? this.requestRefresh(sessionId, path)
            : this.requestProblems(sessionId, path, severity)
    }

    // Emit a GetProblems request and await the renderer's list. Guarded by the
    // same timeout as refresh (reading diagnostics is fast). No sink (probe /
    // headless) → resolve with an error so the round-trip still completes.
    public requestProblems(sessionId: string, path?: string, severity?: ProblemSeverity): Promise<GetProblemsResult>
    {
        const id = `p${(this.seq += 1)}`
        const empty = (error: string): GetProblemsResult =>
            ({ id, problems: [], errorCount: 0, warningCount: 0, total: 0, truncated: false, error })
        if (this.sink === undefined)
        {
            return Promise.resolve(empty('No Plexus window is available to read problems.'))
        }
        return new Promise((resolve) =>
        {
            const timer = setTimeout(() =>
            {
                if (this.pendingProblems.delete(id))
                {
                    resolve(empty('Timed out waiting for the Plexus UI to report problems.'))
                }
            }, this.timeoutMs)
            // Register BEFORE emitting so a fast reply can't race pending.set.
            this.pendingProblems.set(id, (result) => { clearTimeout(timer); resolve(result) })
            this.emit(sessionId, { Kind: AgentEventKind.GetProblems, Request: { id, path, severity } })
        })
    }

    // Deliver the user's accept/reject to a blocked propose_model_patch call; no-op
    // if stale (already resolved / server closed).
    public resolveModelPatch(answer: ModelPatchAnswer): void
    {
        const done = this.pendingModelPatches.get(answer.id)
        if (done === undefined) return
        this.pendingModelPatches.delete(answer.id)
        done(answer)
    }

    // Emit a ProposedModelPatch request and await the user's decision. No sink
    // (probe / headless) → auto-reject so the tool round-trip completes.
    private requestModelPatch(sessionId: string, projectPath: string, patch: ModelPatch): Promise<ModelPatchDecision>
    {
        const id = `mp${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve(ModelPatchDecision.Reject)
        return new Promise<ModelPatchDecision>((resolve) =>
        {
            this.pendingModelPatches.set(id, (answer) => resolve(answer.decision))
            this.emit(sessionId, { Kind: AgentEventKind.ProposedModelPatch, Request: { id, projectPath, patch } })
        })
    }

    public async listen(host = '127.0.0.1'): Promise<void>
    {
        this.httpServer = http.createServer((req, res) => { void this.handle(req, res) })
        await new Promise<void>((resolve) => this.httpServer!.listen(0, host, resolve))
        const address = this.httpServer!.address()
        const port = typeof address === 'object' && address !== null ? address.port : 0
        this.url = `http://${host}:${port}/mcp`
    }

    public async close(): Promise<void>
    {
        // Unblock any in-flight tool call so the CLI doesn't hang on a dead session.
        for (const [id, done] of [...this.pendingAnswers]) { this.pendingAnswers.delete(id); done({}) }
        for (const [id, done] of [...this.pendingRefresh]) { this.pendingRefresh.delete(id); done({ id, projects: [], error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingCreate]) { this.pendingCreate.delete(id); done({ id, created: false, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingProblems]) { this.pendingProblems.delete(id); done({ id, problems: [], errorCount: 0, warningCount: 0, total: 0, truncated: false, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingFiles]) { this.pendingFiles.delete(id); done({ id, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingModelQuery]) { this.pendingModelQuery.delete(id); done({ id, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingCloseSolution]) { this.pendingCloseSolution.delete(id); done({ id, closed: false, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingBuildSolution]) { this.pendingBuildSolution.delete(id); done({ id, ok: false, members: [], error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingRuntime]) { this.pendingRuntime.delete(id); done({ id, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingCreateSolution]) { this.pendingCreateSolution.delete(id); done({ id, created: false, cancelled: true, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingOpenSolution]) { this.pendingOpenSolution.delete(id); done({ id, opened: false, cancelled: true, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingContributeGraph]) { this.pendingContributeGraph.delete(id); done({ id, contributed: false, cancelled: true, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingDeployApplication]) { this.pendingDeployApplication.delete(id); done({ id, deployed: false, cancelled: true, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingRunTest]) { this.pendingRunTest.delete(id); done({ id, ran: false, cancelled: true, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingSolutions]) { this.pendingSolutions.delete(id); done({ id, error: PlexusMcpServer.ServerClosed }) }
        for (const [id, done] of [...this.pendingApprovals]) { this.pendingApprovals.delete(id); done(ToolApprovalDecision.AllowOnce) }
        for (const [id, done] of [...this.pendingModelPatches]) { this.pendingModelPatches.delete(id); done({ id, decision: ModelPatchDecision.Reject }) }
        for (const transport of this.transports.values()) await transport.close()
        this.transports.clear()
        await new Promise<void>((resolve) => { if (this.httpServer) this.httpServer.close(() => resolve()); else resolve() })
    }

    // A fresh McpServer per session, registering BOTH tools against this instance's
    // handlers (all sessions share the same pending maps + sink).
    private buildServer(sessionId: string): McpServer
    {
        const server = new McpServer({ name: MCP_SERVER_KEY, version: '0.1.0' })

        server.registerTool(
            ASK_TOOL_NAME,
            {
                title: 'Ask the user a question',
                description:
                    'Ask the user to choose from options when a decision is genuinely theirs. '
                    + 'Provide 1–4 questions, each with a short header, its options, and whether '
                    + 'multiple may be selected. Returns the chosen labels per question.',
                inputSchema: { questions: z.array(questionSchema).min(1).max(4) },
            },
            async ({ questions }) =>
            {
                const answers = await this.ask(sessionId, questions as Question[])
                return { content: [{ type: 'text' as const, text: JSON.stringify(answers) }] }
            },
        )

        server.registerTool(
            REFRESH_TOOL_NAME,
            {
                title: 'Refresh a Plexus project after changing files',
                description:
                    'Call this ONLY after finishing work that created, modified, deleted, moved, or '
                    + 'renamed a file or folder inside a project directory, so Plexus re-scans the project '
                    + 'from disk and re-validates its models. Optionally pass `path` (a file or folder you '
                    + 'changed) to target just that project; omit it to refresh all open projects. Do NOT '
                    + 'call it for read-only or conversational turns that changed nothing on disk. Returns '
                    + 'per-project validation problem counts and a few sample messages.',
                inputSchema: { path: z.string().optional() },
            },
            async ({ path }) =>
            {
                const result = await this.requestRefresh(sessionId, path)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            CREATE_PROJECT_TOOL_NAME,
            {
                title: 'Create a new Plexus project',
                description: PlexusMcpServer.CreateProjectDescription,
                inputSchema: {
                    name: z.string().optional(),
                    type: z.string().optional(),
                    location: z.string().optional(),
                    metaModels: z.array(z.object({ id: z.string(), version: z.string() })).optional(),
                    libraries: z.array(z.object({ id: z.string(), version: z.string() })).optional(),
                },
            },
            async ({ name, type, location, metaModels, libraries }) =>
            {
                const result = await this.requestCreateProject(sessionId, { name, type, location, metaModels, libraries })
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            GET_PROBLEMS_TOOL_NAME,
            {
                title: 'List the current Plexus problems (validation diagnostics)',
                description:
                    'Read the current Problems list — the validation errors and warnings Plexus shows for '
                    + 'open projects — WITHOUT changing any files. Optionally pass `path` (a file or folder) to '
                    + 'scope to the project containing it; omit it for every open project. Optionally pass '
                    + '`severity` as a minimum threshold: "error" returns errors only, "warning" returns errors '
                    + 'and warnings, "info"/"hint" widen further. Returns error/warning counts, a total, and the '
                    + 'problems (project, file, severity, message, line/column), capped with a `truncated` flag. '
                    + 'Use this to inspect existing problems; call refresh_project first if you just changed files.',
                inputSchema: { path: z.string().optional(), severity: z.nativeEnum(ProblemSeverity).optional() },
            },
            async ({ path, severity }) =>
            {
                const result = await this.requestProblems(sessionId, path, severity)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            DIAGNOSTICS_TOOL_NAME,
            {
                title: 'Refresh the project or read its problems',
                description:
                    'Local project diagnostics in one tool. mode "refresh" re-reads files from disk and '
                    + 'revalidates (optionally scoped by `path`); mode "problems" reads the current '
                    + 'validation errors/warnings without changing files (optionally scoped by `path` and '
                    + 'filtered by minimum `severity`). Call refresh first if you just changed files.',
                inputSchema: {
                    mode: z.nativeEnum(DiagnosticsMode),
                    path: z.string().optional(),
                    severity: z.nativeEnum(ProblemSeverity).optional(),
                },
            },
            async ({ mode, path, severity }) =>
            {
                const result = await this.requestDiagnostics(sessionId, mode, path, severity)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            FILES_TOOL_NAME,
            {
                title: 'Read, list, write, move or delete project files',
                description:
                    'Origin-agnostic file access to the storage of a solution member (local or dev-environment). '
                    + '`ref` is the member path; `path` is project-relative (no absolute paths or ".."). '
                    + 'mode "read" returns file text; "list" returns directory entries (path "" = root); '
                    + '"write" writes `content`; "move" renames `path` to `to`; "delete" removes `path`. '
                    + 'write/move/delete ask the user for approval.',
                inputSchema: {
                    mode: z.nativeEnum(FilesMode),
                    ref: z.string(),
                    path: z.string(),
                    content: z.string().optional(),
                    to: z.string().optional(),
                },
            },
            async ({ mode, ref, path, content, to }) =>
            {
                const result = await this.requestFiles(sessionId, { mode, ref, path, content, to })
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            SOLUTIONS_TOOL_NAME,
            {
                title: 'Inspect open solutions',
                description:
                    'Read-only solution queries. mode "active" returns the active solution; "open" lists the open '
                    + 'solution members (name, folder, origin local|dev-environment); "describe" (needs `ref`, a member '
                    + 'path) returns its members, base bindings and build state (buildState reflects the shared solution graph, '
                    + 'solution-global, not a single member); "metamodel" (needs `ref`, an '
                    + 'architecture project path) lists the meta-model concepts with their fields and relationships. '
                    + 'Modes "environments" and "list" discover environments and their solutions.',
                inputSchema: {
                    mode: z.nativeEnum(SolutionsMode),
                    ref: z.string().optional(),
                    environment: z.string().optional(),
                    source: z.string().optional(),
                },
            },
            async ({ mode, ref, environment, source }) =>
            {
                const result = await this.requestSolutions(sessionId, { mode, ref, environment, source })
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            CLOSE_SOLUTION_TOOL_NAME,
            {
                title: 'Close the active solution',
                description:
                    'Closes the active solution (all its members). Optional `ref` is a guard: a member path that must '
                    + 'belong to the active solution, otherwise nothing is closed. A solution opened from a dev environment '
                    + 'releases its dev session automatically.',
                inputSchema: { ref: z.string().optional() },
            },
            async ({ ref }) =>
            {
                const result = await this.requestCloseSolution(sessionId, { ref })
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            BUILD_SOLUTION_TOOL_NAME,
            {
                title: 'Build the active solution',
                description:
                    'Builds every member of the active solution into its build artifacts and returns a per-member '
                    + 'outcome. Optional `flavor` overrides each member\'s default build flavor; omit it to build '
                    + 'each member\'s default. A member with no applicable build system is reported as "skipped". '
                    + 'Returns { ok, members:[{ name, ok, status, outputPath?, artifacts?, problems[] }] }; `ok` is '
                    + 'true only when every member built or was skipped. A whole-solution build can take a while.',
                inputSchema: { flavor: z.string().optional() },
            },
            async ({ flavor }) =>
            {
                const result = await this.requestBuildSolution(sessionId, { flavor })
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            RUNTIME_TOOL_NAME,
            {
                title: 'Read a deployed environment\'s runtime graph',
                description:
                    'Reads a deployed environment\'s graph (read-only). `environment` names it; optional `source` '
                    + 'picks its source. mode "graphs" lists its graphs ({ name, packageCount }); "loaded" returns '
                    + 'the currently loaded graph ({ name, packages } or null); "query" runs a read-only Cypher '
                    + '(`cypher`) and returns the FIRST page { columns, items, truncated, nextCursor? }. '
                    + 'A signed-out/offline environment or a bad query returns { error }.',
                inputSchema: {
                    mode: z.nativeEnum(RuntimeMode),
                    environment: z.string(),
                    source: z.string().optional(),
                    cypher: z.string().optional(),
                },
            },
            async ({ mode, environment, source, cypher }) =>
            {
                const result = await this.requestRuntime(sessionId, { mode, environment, source, cypher })
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            CREATE_SOLUTION_TOOL_NAME,
            {
                title: 'Create a solution',
                description:
                    'Creates a solution after the user confirms a card. Without `environment`: creates a local project '
                    + 'from `name`, `type`, `location` and optional base bindings (`metaModels`, `libraries`, by published '
                    + 'id + version). With `environment` (and optional `source`): creates the named solution in that '
                    + 'environment, REPLACING any existing solution of that name; there `type`, `location`, `metaModels` and '
                    + '`libraries` apply to LOCAL creates only and are ignored (the remote create takes a name only). '
                    + 'Returns the outcome, or a cancelled/error result.',
                inputSchema: {
                    name: z.string(),
                    type: z.string().optional(),
                    location: z.string().optional(),
                    environment: z.string().optional(),
                    source: z.string().optional(),
                    metaModels: z.array(z.object({ id: z.string(), version: z.string() })).optional(),
                    libraries: z.array(z.object({ id: z.string(), version: z.string() })).optional(),
                },
            },
            async (args) =>
            {
                const result = await this.requestCreateSolution(sessionId, args)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            OPEN_SOLUTION_TOOL_NAME,
            {
                title: 'Open a solution',
                description:
                    'Opens a solution by `ref` (a local solution folder, or a dev-environment solution ref as listed by the `solutions` tool) '
                    + 'after the user confirms a card. REPLACES the currently open solution; unsaved changes prompt to discard. '
                    + 'Returns the outcome, or a cancelled/error result.',
                inputSchema: { ref: z.string() },
            },
            async (args) =>
            {
                const result = await this.requestOpenSolution(sessionId, args)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            CONTRIBUTE_GRAPH_TOOL_NAME,
            {
                title: 'Contribute the solution to a graph',
                description:
                    'Contributes the active solution\'s packages to graph `graphName` on `environment` (optional `source`) '
                    + 'after the user confirms a card. Builds the solution first. '
                    + 'Returns { contributed, graphName, packageCount }, or a cancelled/error result.',
                inputSchema: { graphName: z.string(), environment: z.string(), source: z.string().optional() },
            },
            async (args) =>
            {
                const result = await this.requestContributeGraph(sessionId, args)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            DEPLOY_APPLICATION_TOOL_NAME,
            {
                title: 'Deploy an application to an environment',
                description:
                    'Deploys the running application `ref` (a project in the active solution) to `environment` (optional `source`) '
                    + 'after the user confirms a card. Builds the application first. '
                    + 'Returns { deployed, status, appName, appVersion, reason }, or a cancelled/error result.',
                inputSchema: { ref: z.string(), environment: z.string(), source: z.string().optional() },
            },
            async (args) =>
            {
                const result = await this.requestDeployApplication(sessionId, args)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            RUN_TEST_TOOL_NAME,
            {
                title: 'Run an application in an environment for testing',
                description:
                    'Builds the application `ref` (a project in the active solution) and loads it into `environment`\'s runtime '
                    + '(optional `source`) for testing, after the user confirms a card. '
                    + 'Returns { ran, status, appName, appVersion, appUrl, reason }, or a cancelled/error result.',
                inputSchema: { ref: z.string(), environment: z.string(), source: z.string().optional() },
            },
            async (args) =>
            {
                const result = await this.requestRunTest(sessionId, args)
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        server.registerTool(
            MODEL_TOOL_NAME,
            {
                title: 'Query the architecture model',
                description:
                    'Read-only queries over an architecture project model, by entity id (no file positions). '
                    + '`ref` is the project path. mode "entities" lists its own entities (id, concept, '
                    + 'home file; capped, with `truncated`); "entity" returns the fields and outgoing '
                    + 'references (needs `entityId`); "references" returns incoming referrers and outgoing refs '
                    + '(needs `entityId`); "definition" returns the entity home file (needs `entityId`).',
                inputSchema: {
                    mode: z.nativeEnum(ModelQueryMode),
                    ref: z.string(),
                    entityId: z.string().optional(),
                },
            },
            async ({ mode, ref, entityId }) =>
            {
                const result = await this.requestModelQuery(sessionId, { mode, ref, entityId })
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            },
        )

        // The permission hook — NOT called by the model directly; the CLI invokes it
        // (via --permission-prompt-tool) for tools not otherwise allowed. Its input
        // wire schema is undocumented, so parse tolerantly (tool_name|toolName,
        // input|tool_input) and log the raw args once to confirm the real shape.
        server.registerTool(
            APPROVE_TOOL_NAME,
            {
                title: 'Approve a tool use',
                description: 'Internal permission hook — not called by the model directly.',
                inputSchema: {
                    tool_name: z.string().optional(), toolName: z.string().optional(),
                    input: z.unknown().optional(), tool_input: z.unknown().optional(),
                    tool_use_id: z.string().optional(),
                },
            },
            async (args) =>
            {
                if (!this.loggedApprovalArgs) { this.loggedApprovalArgs = true; console.error('[approve_tool] raw args:', JSON.stringify(args)) }
                const a = args as Record<string, unknown>
                const toolName = (a.tool_name ?? a.toolName ?? 'unknown') as string
                const input = (a.input ?? a.tool_input ?? {})
                const verdict = await this.requestApproval(sessionId, toolName, input)
                return { content: [{ type: 'text' as const, text: JSON.stringify(verdict) }] }
            },
        )

        // Read-only: returns the typed inputs + resolved model bindings the runner
        // registered for THIS session. No renderer round-trip — a plain store read.
        server.registerTool(
            GET_SKILL_CONTEXT_TOOL_NAME,
            {
                title: 'Get the current skill run context',
                description:
                    'Return the typed inputs and resolved model bindings Plexus collected for the current '
                    + 'skill run — the same information also rendered as a text block in the first message. '
                    + 'Returns { skillName, inputs:[{key,value}], bindings:[{source,as,kind,data}] }; empty when '
                    + 'the skill was run without Plexus context. Read-only; changes nothing.',
                inputSchema: {},
            },
            async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(this.skillContext.get(sessionId)) }] }),
        )

        server.registerTool(
            PROPOSE_MODEL_PATCH_TOOL_NAME,
            {
                title: 'Propose a change to the architecture model',
                description:
                    'Propose a structured change to the current architecture project\'s TODL model. Provide '
                    + '`projectPath` (a file or folder inside the target architecture project) and a `patch` = an '
                    + 'ordered list of `ops`: createEntity {concept,id}, setField {id,field,value}, addRef '
                    + '{from,member,to}, removeRef {from,member,to}, removeEntity {id}. The user previews the patch '
                    + 'and Accepts or Rejects; on Accept, Plexus validates it against the meta-model and applies it '
                    + 'undoably. Returns {decision:"accept"|"reject"}. Only architecture projects can be patched.',
                inputSchema: {
                    projectPath: z.string(),
                    patch: z.object({ summary: z.string().optional(), ops: z.array(z.any()) }),
                },
            },
            async ({ projectPath, patch }) =>
            {
                const decision = await this.requestModelPatch(sessionId, projectPath, patch as ModelPatch)
                return { content: [{ type: 'text' as const, text: JSON.stringify({ decision }) }] }
            },
        )

        return server
    }

    // Emit a Question and await the answer. With no sink wired (spike / probe /
    // headless test) there is no UI to answer, so resolve to an empty answer so the
    // tool round-trip still completes rather than hanging.
    private ask(sessionId: string, questions: Question[]): Promise<QuestionAnswer['answers']>
    {
        const id = `q${(this.seq += 1)}`
        if (this.sink === undefined) return Promise.resolve({})
        // Register the resolver BEFORE emitting, so an answer that arrives
        // synchronously (or very fast) can't race ahead of pending.set.
        return new Promise((resolve) =>
        {
            this.pendingAnswers.set(id, resolve)
            this.emit(sessionId, { Kind: AgentEventKind.Question, Request: { id, questions } })
        })
    }

    // Streamable-HTTP routing: initialise creates a session-bound transport; later
    // requests reuse it by the mcp-session-id header. Standard SDK boilerplate.
    private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>
    {
        const mcpSessionId = req.headers['mcp-session-id'] as string | undefined
        // Plexus's own conversation id, threaded through the config URL by the
        // provider (?session=…) so tool events are attributed to the right chat.
        const plexusSession = new URL(req.url ?? '/', 'http://localhost').searchParams.get('session') ?? ''
        const body = req.method === 'POST' ? await readJsonBody(req) : undefined

        let transport = mcpSessionId !== undefined ? this.transports.get(mcpSessionId) : undefined
        if (transport === undefined && req.method === 'POST' && isInitializeRequest(body))
        {
            const created = new StreamableHTTPServerTransport({
                sessionIdGenerator: () => randomUUID(),
                onsessioninitialized: (sid) => { this.transports.set(sid, created) },
            })
            created.onclose = () => { if (created.sessionId !== undefined) this.transports.delete(created.sessionId) }
            await this.buildServer(plexusSession).connect(created)
            transport = created
        }
        if (transport === undefined)
        {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'No valid MCP session' }, id: null }))
            return
        }
        await transport.handleRequest(req, res, body)
    }
}

// Read and JSON-parse a request body; undefined for an empty/invalid body.
function readJsonBody(req: http.IncomingMessage): Promise<unknown>
{
    return new Promise((resolve) =>
    {
        let raw = ''
        req.on('data', (chunk) => { raw += chunk })
        req.on('end', () => { try { resolve(raw.length > 0 ? JSON.parse(raw) : undefined) }
        catch { resolve(undefined) } })
        req.on('error', () => resolve(undefined))
    })
}
