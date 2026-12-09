// Shared agent contract across Plexus's three Electron layers (main / preload /
// renderer), mirroring file-system-api.ts. Commands go renderer→main via
// ipcRenderer.invoke; agent events are PUSHED main→renderer via
// webContents.send on AgentChannel.Event — the first push channel in Plexus
// (all prior IPC is request/response). Enums, not literals (repo rule).

// Type-only (model-patch-api imports MCP_SERVER_KEY from here; a value import back
// would cycle — the erased type import does not).
import type { ProposedModelPatchRequest, ModelPatchAnswer } from './model-patch-api.js'

export enum AgentChannel
{
    StartSession   = 'agent:start-session',
    SendTurn       = 'agent:send-turn',
    Abort          = 'agent:abort',
    Event          = 'agent:event',
    // renderer→main: the user's answer to a pending AskUserQuestion card.
    AnswerQuestion = 'agent:answer-question',
    // renderer→main: the WorkspaceRefreshService's result for a pending
    // refresh_project tool call (unblocks the tool).
    RefreshProjectResult = 'agent:refresh-project-result',
    // renderer→main: the create_project card's outcome for a pending
    // create_project tool call (unblocks the tool).
    CreateProjectResult = 'agent:create-project-result',
    // renderer→main: the current problems/diagnostics list for a pending
    // get_problems tool call (unblocks the tool).
    GetProblemsResult = 'agent:get-problems-result',
    // renderer→main: the outcome of a pending files tool call (unblocks the tool).
    FilesResult = 'agent:files-result',
    // renderer→main: the outcome of a pending model query (unblocks the tool).
    ModelQueryResult = 'agent:model-query-result',
    // renderer→main: the outcome of a pending solutions query (unblocks the tool).
    SolutionsResult = 'agent:solutions-result',
    // renderer→main: the outcome of a pending close_solution call (unblocks the tool).
    CloseSolutionResult = 'agent:close-solution-result',
    // renderer→main: the create_solution card's outcome (unblocks the tool).
    CreateSolutionResult = 'agent:create-solution-result',
    // renderer→main: the open_solution card's outcome (unblocks the tool).
    OpenSolutionResult = 'agent:open-solution-result',
    // renderer→main: the per-member outcome of a pending build_solution call (unblocks the tool).
    BuildSolutionResult = 'agent:build-solution-result',
    // renderer→main: the outcome of a pending runtime read (unblocks the tool).
    RuntimeResult = 'agent:runtime-result',
    // renderer→main: the contribute_graph card's outcome (unblocks the tool).
    ContributeGraphResult = 'agent:contribute-graph-result',
    // renderer→main: the deploy_application card's outcome (unblocks the tool).
    DeployApplicationResult = 'agent:deploy-application-result',
    // renderer→main: the run_test card's outcome (unblocks the tool).
    RunTestResult = 'agent:run-test-result',
    // renderer→main: the user's verdict for a pending tool-approval card
    // (unblocks the approve_tool permission hook).
    AnswerToolApproval = 'agent:answer-tool-approval',
    // renderer→main query: the persistent approval rules for a project.
    ListApprovalRules = 'agent:list-approval-rules',
    // renderer→main: drop one persistent approval rule for a project.
    RevokeApprovalRule = 'agent:revoke-approval-rule',
    // renderer→main: dispose one session's subprocess.
    CloseSession = 'agent:close-session',
    // renderer→main query: does the active provider support resuming AI context?
    IsResumable = 'agent:is-resumable',
    // renderer→main query: a project's declared .claude/ agents + skills.
    ListAgentsAndSkills = 'agent:list-agents-and-skills',
}

export enum AgentEventKind
{
    SessionStarted = 'session-started',
    AssistantText  = 'assistant-text',
    ToolUse        = 'tool-use',
    ToolResult     = 'tool-result',
    // The agent called the ask_user_question tool: render a choice card and block
    // until the user answers (see PlexusMcpServer + AnswerQuestion).
    Question       = 'question',
    // The agent called refresh_project: the renderer re-scans + re-validates the
    // target project(s) and replies via AgentChannel.RefreshProjectResult.
    RefreshProject = 'refresh-project',
    // The agent called create_project: the renderer shows the New Project form as
    // a card and replies with the outcome via AgentChannel.CreateProjectResult.
    CreateProject  = 'create-project',
    // The agent called get_problems: the renderer reads the current diagnostics
    // and replies with the list via AgentChannel.GetProblemsResult.
    GetProblems    = 'get-problems',
    // The agent called files: the renderer performs the storage op on the resolved
    // member and replies via AgentChannel.FilesResult.
    Files          = 'files',
    // The agent called model: the renderer answers from the architecture model and
    // replies via AgentChannel.ModelQueryResult.
    ModelQuery     = 'model-query',
    // The agent called solutions: the renderer answers from the open solution and
    // replies via AgentChannel.SolutionsResult.
    Solutions      = 'solutions',
    // The agent called close_solution: the renderer closes the active solution and
    // replies via AgentChannel.CloseSolutionResult.
    CloseSolution  = 'close-solution',
    // The agent called create_solution: the renderer shows a confirm card and replies
    // via AgentChannel.CreateSolutionResult.
    CreateSolution = 'create-solution',
    // The agent called open_solution: the renderer shows a confirm card and replies
    // via AgentChannel.OpenSolutionResult.
    OpenSolution = 'open-solution',
    // The agent called build_solution: the renderer builds every member of the active
    // solution and replies with the per-member outcomes via AgentChannel.BuildSolutionResult.
    BuildSolution = 'build-solution',
    // The agent called runtime: the renderer reads a deployed environment's graph (graphs / loaded /
    // query) and replies via AgentChannel.RuntimeResult.
    Runtime = 'runtime',
    // The agent called contribute_graph: the renderer shows a confirm card and replies via
    // AgentChannel.ContributeGraphResult.
    ContributeGraph = 'contribute-graph',
    // The agent called deploy_application: the renderer shows a confirm card and replies via
    // AgentChannel.DeployApplicationResult.
    DeployApplication = 'deploy-application',
    // The agent called run_test: the renderer shows a confirm card and replies via
    // AgentChannel.RunTestResult.
    RunTest = 'run-test',
    // The CLI's permission hook (approve_tool) needs a verdict for a consequential
    // tool (e.g. Bash): render an approval card and block until the user answers
    // or the countdown auto-approves (see PlexusMcpServer + AnswerToolApproval).
    ToolApproval   = 'tool-approval',
    // The agent called propose_model_patch: the renderer shows a patch-preview card
    // and, on Accept, applies the structured ops to the architecture model, replying
    // via ModelPatchChannel.Resolve (see PlexusMcpServer + model-patch-api).
    ProposedModelPatch = 'proposed-model-patch',
    TurnComplete   = 'turn-complete',
    Error          = 'error',
    // A --resume targeted a conversation the CLI no longer has ("No conversation
    // found with session ID …"). The renderer shows a recovery card so the user
    // can start fresh (clear history) or replay the stored transcript as context.
    SessionLost    = 'session-lost',
}

// One selectable choice within a Question. `description` is optional helper text.
export interface QuestionOption { label: string; description?: string }
// One question in a card: prompt + a short header chip + its options. multiSelect
// allows more than one option; the card also offers a free-text "Other".
export interface Question { question: string; header: string; multiSelect: boolean; options: QuestionOption[] }
// The tool payload: 1–4 questions the user answers together, correlated by `id`.
export interface QuestionRequest { id: string; questions: Question[] }
// The user's reply, keyed by question text (mirrors the AskUserQuestion tool); an
// "Other" pick contributes the typed string as one of the array entries.
export interface QuestionAnswer { id: string; answers: Record<string, string[]> }

// refresh_project payloads. `path` (optional) targets one project by containment;
// omitted ⇒ all open projects. Correlated by `id` like a Question.
export interface RefreshProjectRequest { id: string; path?: string }
// Per-project outcome the tool returns to the agent.
export interface RefreshedProjectSummary
{
    name: string
    folder: string
    errorCount: number
    warningCount: number
    sampleMessages: string[]
}
// The tool result: one summary per refreshed project. `note` explains an empty
// set (e.g. path matched nothing); `error` marks a failure to refresh at all.
export interface RefreshProjectResult
{
    id: string
    projects: RefreshedProjectSummary[]
    note?: string
    error?: string
}

// The Plexus MCP tool identities. `MCP_SERVER_KEY` is the --mcp-config key of the
// single in-process server (see PlexusMcpServer), so the CLI re-exposes both tools
// to the model as ASK_TOOL_QUALIFIED / REFRESH_TOOL_QUALIFIED. Kept in this dep-free
// shared module so the stream parser can suppress a tool's chip and the provider can
// allow-list the tools without importing the SDK-heavy server.
export const MCP_SERVER_KEY = 'plexus'
export const ASK_TOOL_NAME = 'ask_user_question'
export const ASK_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${ASK_TOOL_NAME}`
export const REFRESH_TOOL_NAME = 'refresh_project'
export const REFRESH_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${REFRESH_TOOL_NAME}`
export const CREATE_PROJECT_TOOL_NAME = 'create_project'
export const CREATE_PROJECT_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${CREATE_PROJECT_TOOL_NAME}`
export const GET_PROBLEMS_TOOL_NAME = 'get_problems'
export const GET_PROBLEMS_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${GET_PROBLEMS_TOOL_NAME}`
export const DIAGNOSTICS_TOOL_NAME = 'diagnostics'
export const DIAGNOSTICS_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${DIAGNOSTICS_TOOL_NAME}`
export const FILES_TOOL_NAME = 'files'
export const FILES_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${FILES_TOOL_NAME}`
// Which storage operation the `files` tool runs.
export enum FilesMode { Read = 'read', List = 'list', Write = 'write', Move = 'move', Delete = 'delete' }
// files payloads. `ref` resolves the solution member; `path` is project-relative POSIX
// ('' = root for List); `content` for Write; `to` (destination) for Move.
export interface FilesRequest { id: string; mode: FilesMode; ref: string; path: string; content?: string; to?: string }
export interface FilesResult
{
    id: string
    text?: string
    entries?: { name: string; isDirectory: boolean }[]
    ok?: boolean
    error?: string
}
export const MODEL_TOOL_NAME = 'model'
export const MODEL_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${MODEL_TOOL_NAME}`
// Which read the `model` tool runs.
export enum ModelQueryMode { Entities = 'entities', Entity = 'entity', References = 'references', Definition = 'definition' }
// model payloads. `ref` resolves the architecture project; `entityId` is required
// for every mode except Entities.
export interface ModelQueryRequest { id: string; mode: ModelQueryMode; ref: string; entityId?: string }
export interface ModelEntitySummary { id: string; concept: string; home?: string }
export interface ModelEntityDetail extends ModelEntitySummary
{
    fields: Record<string, unknown>
    refs: Record<string, string[]>
}
export interface ModelQueryResult
{
    id: string
    entities?: ModelEntitySummary[]
    entity?: ModelEntityDetail
    references?: { incoming: string[]; outgoing: Record<string, string[]> }
    definition?: { id: string; home?: string }
    truncated?: boolean
    error?: string
}
export const SOLUTIONS_TOOL_NAME = 'solutions'
export const SOLUTIONS_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${SOLUTIONS_TOOL_NAME}`
export const CLOSE_SOLUTION_TOOL_NAME = 'close_solution'
export const CLOSE_SOLUTION_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${CLOSE_SOLUTION_TOOL_NAME}`
// close_solution payloads. Optional `ref` is a guard: it must resolve within the active solution.
export interface CloseSolutionRequest { id: string; ref?: string }
export interface CloseSolutionResult { id: string; closed: boolean; error?: string }
export const CREATE_SOLUTION_TOOL_NAME = 'create_solution'
export const CREATE_SOLUTION_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${CREATE_SOLUTION_TOOL_NAME}`
// create_solution payloads. With `environment` → remote create-or-replace of a named solution;
// otherwise a local project is created from name/type/location (+ base bindings).
export interface CreateSolutionRequest
{
    id: string
    name: string
    type?: string
    location?: string
    environment?: string
    source?: string
    metaModels?: { id: string; version: string }[]
    libraries?: { id: string; version: string }[]
}
export interface CreateSolutionResult
{
    id: string
    created: boolean
    cancelled?: boolean
    folder?: string
    name?: string
    error?: string
}
export const OPEN_SOLUTION_TOOL_NAME = 'open_solution'
export const OPEN_SOLUTION_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${OPEN_SOLUTION_TOOL_NAME}`
// open_solution payloads. `ref` is a local solution folder or a dev-environment ref; opening REPLACES the active solution.
export interface OpenSolutionRequest { id: string; ref: string }
export interface OpenSolutionResult { id: string; opened: boolean; cancelled?: boolean; error?: string }
export const BUILD_SOLUTION_TOOL_NAME = 'build_solution'
export const BUILD_SOLUTION_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${BUILD_SOLUTION_TOOL_NAME}`
// build_solution payloads. `flavor` (optional) overrides each member's default build flavor; omitted
// ⇒ every member builds its resolved default flavor.
export interface BuildSolutionRequest { id: string; flavor?: string }
// One member's build outcome. `status` is the engine build status ('succeeded'|'failed') or 'skipped'
// when the member has no applicable build system / resolvable flavor; `problems` carries the build
// diagnostics (and, for a skip, a single informational note).
export interface BuildMemberOutcome
{
    name: string
    ok: boolean
    status: string
    outputPath?: string
    artifacts?: string[]
    problems: { message: string; severity: string }[]
}
// The tool result: one outcome per member. `ok` is true only when every member is ok (built or
// skipped); `error` marks a whole-solution failure (e.g. no active solution).
export interface BuildSolutionResult { id: string; ok: boolean; members: BuildMemberOutcome[]; error?: string }
export const RUNTIME_TOOL_NAME = 'runtime'
export const RUNTIME_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${RUNTIME_TOOL_NAME}`
// Which read the `runtime` tool runs against a deployed environment.
export enum RuntimeMode { Graphs = 'graphs', Loaded = 'loaded', Query = 'query' }
// runtime payloads. `environment` names the target; `source` (optional) picks its source; `cypher` is
// the read-only query for mode query. Only the target's name + source and graph data cross — no credential.
export interface RuntimeRequest { id: string; mode: RuntimeMode; environment: string; source?: string; cypher?: string }
// The tool result. Exactly one of graphs / loaded / rows is set per mode (`loaded` is null when the
// environment has no loaded graph); `error` marks a failed read (signed out, offline, bad Cypher).
// `rows` is the FIRST page of the query only; `nextCursor` is present when more rows exist.
export interface RuntimeResult
{
    id: string
    graphs?: { name: string; packageCount?: number }[]
    loaded?: { name: string; packages: { id: string; version: string }[] } | null
    rows?: { columns: string[]; items: unknown[][]; truncated: boolean; nextCursor?: string }
    error?: string
}
export const CONTRIBUTE_GRAPH_TOOL_NAME = 'contribute_graph'
export const CONTRIBUTE_GRAPH_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${CONTRIBUTE_GRAPH_TOOL_NAME}`
// contribute_graph payloads. Contributes the active solution's packages to graph `graphName` on
// `environment` (optional `source`). Only the graph name, package count and outcome cross — no credential.
export interface ContributeGraphRequest { id: string; graphName: string; environment: string; source?: string }
export interface ContributeGraphResult { id: string; contributed: boolean; cancelled?: boolean; graphName?: string; packageCount?: number; error?: string }
export const DEPLOY_APPLICATION_TOOL_NAME = 'deploy_application'
export const DEPLOY_APPLICATION_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${DEPLOY_APPLICATION_TOOL_NAME}`
export const RUN_TEST_TOOL_NAME = 'run_test'
export const RUN_TEST_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${RUN_TEST_TOOL_NAME}`
// deploy_application payloads. Deploys the running application `ref` to `environment` (optional `source`).
// Only the status, app name/version, reason and outcome cross — no credential.
export interface DeployApplicationRequest { id: string; ref: string; environment: string; source?: string }
// run_test payloads. Builds `ref` and loads it into `environment`'s runtime for testing (optional `source`).
// Only the status, app name/version, reason and the served appUrl cross — no token or session credential.
export interface RunTestRequest { id: string; ref: string; environment: string; source?: string }
export interface RunTestResult { id: string; ran: boolean; cancelled?: boolean; status?: string; appName?: string; appVersion?: string; appUrl?: string; reason?: string; error?: string }
export interface DeployApplicationResult { id: string; deployed: boolean; cancelled?: boolean; status?: string; appName?: string; appVersion?: string; reason?: string; error?: string }
// Origin scheme prefix of a dev-environment solution member's folder.
export const DEV_ENVIRONMENT_ORIGIN_PREFIX = 'dev-environment://'
// Which read the `solutions` tool runs.
export enum SolutionsMode
{
    Environments = 'environments', List = 'list', Open = 'open', Active = 'active', Describe = 'describe', Metamodel = 'metamodel',
}
// solutions payloads. `ref` resolves an open member (describe/metamodel); `environment`
// and `source` narrow the environment-discovery modes.
export interface SolutionsRequest { id: string; mode: SolutionsMode; ref?: string; environment?: string; source?: string }
export interface OpenSolutionSummary { name: string; folder: string; origin: 'local' | 'dev-environment' }
export interface SolutionDescribe
{
    name: string
    origin: string
    members: { name: string; folder: string }[]
    metaModels?: string[]
    libraries?: string[]
    buildState?: string
}
export interface MetamodelConcept
{
    id: string
    fields: { name: string; type: string; cardinality: string }[]
    relationships: { name: string; targets: string[]; cardinality: string }[]
}
export interface SolutionsResult
{
    id: string
    environments?: string[]
    solutions?: string[]
    open?: OpenSolutionSummary[]
    active?: OpenSolutionSummary | null
    describe?: SolutionDescribe
    metamodel?: MetamodelConcept[]
    truncated?: boolean
    error?: string
}
// Which local diagnostic the `diagnostics` tool runs.
export enum DiagnosticsMode
{
    Refresh = 'refresh',
    Problems = 'problems',
}
export const GET_SKILL_CONTEXT_TOOL_NAME = 'get_skill_context'
export const GET_SKILL_CONTEXT_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${GET_SKILL_CONTEXT_TOOL_NAME}`
// The headless CLI's permission hook, passed as --permission-prompt-tool. Unlike
// the tools above it is NOT allow-listed (allow-listed tools skip the prompt), so
// consequential tools route here for a user verdict.
export const APPROVE_TOOL_NAME = 'approve_tool'
export const APPROVE_TOOL_QUALIFIED = `mcp__${MCP_SERVER_KEY}__${APPROVE_TOOL_NAME}`

// A published base a prefill proposes to bind, by id + version (structurally a
// renderer BaseRef; kept plain so shared/ has no renderer dependency).
export interface PrefillBaseRef { id: string; version: string }

// create_project payloads. `prefill` is the agent's optional proposal; the user
// finalizes it in the New Project form. Correlated by `id` like a Question.
// `metaModels`/`libraries` pre-fill the base-binding pickers (a meta-model-requiring
// or library-offering type) so an agent-driven create carries its bindings in.
export interface CreateProjectPrefill
{
    name?:       string
    type?:       string
    location?:   string
    metaModels?: readonly PrefillBaseRef[]
    libraries?:  readonly PrefillBaseRef[]
}
export interface CreateProjectRequest { id: string; prefill?: CreateProjectPrefill }
// The outcome the create_project card returns to the agent.
export interface CreateProjectResult
{
    id: string
    created: boolean
    cancelled?: boolean
    folder?: string
    name?: string
    type?: string
    error?: string
}

// get_problems payloads. Reads the current diagnostics (Problems dock) so the
// agent can inspect validation errors/warnings without a file write + refresh.
// `path` (optional) scopes to the open project CONTAINING that file/folder (same
// containment rule as refresh_project); omitted ⇒ every open project's problems.
// `severity` (optional) is a MINIMUM threshold: Error ⇒ errors only; Warning ⇒
// errors + warnings; Info ⇒ +info; Hint ⇒ everything. Correlated by `id`.
export enum ProblemSeverity { Error = 'error', Warning = 'warning', Info = 'info', Hint = 'hint' }
export interface GetProblemsRequest { id: string; path?: string; severity?: ProblemSeverity }
// One problem in the returned list. `uri` is a project-relative file path, or null
// for a project-level diagnostic (no file); `line`/`column` are 1-based and omitted
// when the diagnostic has no source span. `owner` is the producer (e.g. "todl",
// "libraries").
export interface ProblemItem
{
    project:  string
    folder:   string
    uri:      string | null
    severity: ProblemSeverity
    message:  string
    owner:    string
    line?:    number
    column?:  number
}
// The tool result. Counts + total cover the full FILTERED set; `problems` is that
// set capped (see truncated). `note` explains an empty/edge set; `error` marks a
// failure to read at all.
export interface GetProblemsResult
{
    id:           string
    problems:     ProblemItem[]
    errorCount:   number
    warningCount: number
    total:        number
    truncated:    boolean
    note?:        string
    error?:       string
}

// Tool-approval payloads. The CLI's approve_tool hook asks whether a consequential
// tool may run; the user picks one decision. AllowAlways persists a rule (session +
// per-project); AllowOnce/timeout allow this call only; Deny returns a deny verdict.
export enum ToolApprovalDecision { AllowOnce = 'allow-once', AllowAlways = 'allow-always', Deny = 'deny' }
// The user's verdict on a heavy-confirmation card (ConfirmActionCard).
export enum ConfirmActionDecision { Accept = 'accept', Reject = 'reject' }
// A remembered approval. `tool` is the tool name (e.g. "Bash"); `prefix` (Bash only)
// is the leading command family (e.g. "python"), so a rule grants a command family,
// not all shell access. A prefix-less rule matches any use of that tool.
export interface ApprovalRule { tool: string; prefix?: string }
// What the approval card shows: tool + (for Bash) the command and its derived prefix.
export interface ToolApprovalRequest { id: string; toolName: string; command?: string; prefix?: string }
// The user's verdict for a pending approval, correlated by `id`.
export interface ToolApprovalAnswer { id: string; decision: ToolApprovalDecision }

// Emitted once per session from the CLI's system:init line.
export interface SessionStartedEvent { Kind: AgentEventKind.SessionStarted; SessionId: string }
// A token delta appended to the growing assistant bubble.
export interface AssistantTextEvent  { Kind: AgentEventKind.AssistantText;  Text: string }
export interface ToolUseEvent        { Kind: AgentEventKind.ToolUse;    Id: string; Name: string; Input: unknown }
export interface ToolResultEvent     { Kind: AgentEventKind.ToolResult; Id: string; Ok: boolean; Summary: string }
export interface QuestionEvent       { Kind: AgentEventKind.Question; Request: QuestionRequest }
export interface RefreshProjectEvent { Kind: AgentEventKind.RefreshProject; Request: RefreshProjectRequest }
export interface CreateProjectEvent  { Kind: AgentEventKind.CreateProject; Request: CreateProjectRequest }
export interface GetProblemsEvent    { Kind: AgentEventKind.GetProblems; Request: GetProblemsRequest }
export interface FilesEvent          { Kind: AgentEventKind.Files; Request: FilesRequest }
export interface ModelQueryEvent     { Kind: AgentEventKind.ModelQuery; Request: ModelQueryRequest }
export interface SolutionsEvent      { Kind: AgentEventKind.Solutions; Request: SolutionsRequest }
export interface CloseSolutionEvent  { Kind: AgentEventKind.CloseSolution; Request: CloseSolutionRequest }
export interface CreateSolutionEvent { Kind: AgentEventKind.CreateSolution; Request: CreateSolutionRequest }
export interface OpenSolutionEvent    { Kind: AgentEventKind.OpenSolution; Request: OpenSolutionRequest }
export interface BuildSolutionEvent  { Kind: AgentEventKind.BuildSolution; Request: BuildSolutionRequest }
export interface RuntimeEvent        { Kind: AgentEventKind.Runtime; Request: RuntimeRequest }
export interface ContributeGraphEvent { Kind: AgentEventKind.ContributeGraph; Request: ContributeGraphRequest }
export interface RunTestEvent { Kind: AgentEventKind.RunTest; Request: RunTestRequest }
export interface DeployApplicationEvent { Kind: AgentEventKind.DeployApplication; Request: DeployApplicationRequest }
export interface ToolApprovalEvent   { Kind: AgentEventKind.ToolApproval; Request: ToolApprovalRequest }
export interface ProposedModelPatchEvent { Kind: AgentEventKind.ProposedModelPatch; Request: ProposedModelPatchRequest }
export interface TurnCompleteEvent   { Kind: AgentEventKind.TurnComplete }
export interface AgentErrorEvent     { Kind: AgentEventKind.Error; Message: string }
export interface SessionLostEvent    { Kind: AgentEventKind.SessionLost }

export type AgentEvent =
    | SessionStartedEvent
    | AssistantTextEvent
    | ToolUseEvent
    | ToolResultEvent
    | QuestionEvent
    | RefreshProjectEvent
    | CreateProjectEvent
    | GetProblemsEvent
    | FilesEvent
    | ModelQueryEvent
    | SolutionsEvent
    | CloseSolutionEvent
    | CreateSolutionEvent
    | OpenSolutionEvent
    | BuildSolutionEvent
    | RuntimeEvent
    | ContributeGraphEvent
    | DeployApplicationEvent
    | RunTestEvent
    | ToolApprovalEvent
    | ProposedModelPatchEvent
    | TurnCompleteEvent
    | AgentErrorEvent
    | SessionLostEvent

// A pushed agent event tagged with the Plexus conversation it belongs to. NB:
// `SessionId` here is Plexus's own conversation id (see AgentSessionManager); a
// wrapped SessionStartedEvent additionally carries the CLI's id in `Event.SessionId`.
export interface TaggedAgentEvent { SessionId: string; Event: AgentEvent }

// A project's declared .claude/ capabilities, discovered by the provider.
export enum AgentSkillKind { Agent = 'agent', Skill = 'skill' }
export interface CatalogItem { kind: AgentSkillKind; name: string; description: string }
export interface ProjectCatalog { agents: CatalogItem[]; skills: CatalogItem[] }

// The low-level bridge exposed on window.api.agent. camelCase verbs mark the raw
// IPC surface; the renderer's AgentService is the PascalCase wrapper. onEvent
// subscribes to the push channel and returns an unsubscribe function.
export interface IAgentApi
{
    // sessionId addresses one conversation; resumeToken (optional) resumes a stored
    // one's AI context on the first new turn. model (optional, '' = default) is the
    // --model alias — a change re-targets the session (respawn with --resume).
    startSession(sessionId: string, workingDirectory: string, addDirs: readonly string[], resumeToken?: string, model?: string): Promise<void>;
    // Dispose one conversation's subprocess.
    closeSession(sessionId: string): Promise<void>;
    // The renderer supplies the working directory + extra dirs + model each turn; a
    // turn lazily starts (or re-targets) the addressed session (see AgentSession).
    sendTurn(sessionId: string, workingDirectory: string, addDirs: readonly string[], text: string, model?: string): Promise<void>;
    abort(sessionId: string): Promise<void>;
    // Whether the active provider can resume AI context (gates persistence).
    isResumable(): Promise<boolean>;
    // Discover a project's declared .claude/ agents + skills.
    listAgentsAndSkills(projectDir: string): Promise<ProjectCatalog>;
    // Discover skills across project/global/packaged scopes as typed descriptors.
    listSkills(projectDir: string): Promise<import('./skill-api.js').SkillDescriptor[]>;
    // Reply to a pending AskUserQuestion card; unblocks the agent's tool call.
    answerQuestion(answer: QuestionAnswer): Promise<void>;
    // The renderer's summary for a pending refresh_project tool call.
    refreshProjectResult(result: RefreshProjectResult): Promise<void>;
    // The renderer's outcome for a pending create_project tool call.
    createProjectResult(result: CreateProjectResult): Promise<void>;
    // The renderer's problems list for a pending get_problems tool call.
    getProblemsResult(result: GetProblemsResult): Promise<void>;
    // The renderer's outcome for a pending files tool call.
    filesResult(result: FilesResult): Promise<void>;
    // The renderer's answer for a pending model query.
    modelQueryResult(result: ModelQueryResult): Promise<void>;
    // The renderer's answer for a pending solutions query.
    solutionsResult(result: SolutionsResult): Promise<void>;
    // The renderer's outcome for a pending close_solution call.
    closeSolutionResult(result: CloseSolutionResult): Promise<void>;
    // The renderer's outcome for a pending create_solution call.
    createSolutionResult(result: CreateSolutionResult): Promise<void>;
    // The renderer's outcome for a pending open_solution call.
    openSolutionResult(result: OpenSolutionResult): Promise<void>;
    // The renderer's per-member outcome for a pending build_solution call.
    buildSolutionResult(result: BuildSolutionResult): Promise<void>;
    // The renderer's outcome for a pending runtime call.
    runtimeResult(result: RuntimeResult): Promise<void>;
    // The renderer's card outcome for a pending contribute_graph call.
    contributeGraphResult(result: ContributeGraphResult): Promise<void>;
    // The renderer's card outcome for a pending deploy_application call.
    deployApplicationResult(result: DeployApplicationResult): Promise<void>;
    // The renderer's card outcome for a pending run_test call.
    runTestResult(result: RunTestResult): Promise<void>;
    // Reply to a pending tool-approval card; unblocks the approve_tool hook.
    answerToolApproval(answer: ToolApprovalAnswer): Promise<void>;
    // Read the persistent approval rules for a project (settings surface).
    listApprovalRules(projectKey: string): Promise<ApprovalRule[]>;
    // Drop one persistent approval rule for a project.
    revokeApprovalRule(projectKey: string, rule: ApprovalRule): Promise<void>;
    // Deliver the user's accept/reject for a proposed model patch (Skills #4).
    resolveModelPatch(answer: ModelPatchAnswer): Promise<void>;
    onEvent(handler: (msg: TaggedAgentEvent) => void): () => void;
}
