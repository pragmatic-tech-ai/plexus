// Renderer handler for the agent's `runtime` tool (no confirmation card). Subscribes to the pushed
// agent event stream and, for each Runtime request, reads a DEPLOYED environment's graph through the
// existing environments seam (an inspect relay opened and closed per call, in main): `graphs` lists
// the environment's graphs, `loaded` returns its loaded graph (or null), `query` runs a read-only
// Cypher and returns the FIRST page only — there is deliberately no auto-pager. Any failure (an
// unknown source, a signed-out or offline environment, a bad Cypher) becomes a clean `{ error }`;
// the tool never throws to the agent. The result carries graph data only — never a credential.
import { ServiceBase, ServiceKey, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import {
    AgentEventKind, RuntimeMode,
    type IAgentApi, type RuntimeRequest, type RuntimeResult,
} from '../../../../shared/agent-api.js'
import type { IEnvironmentsApi } from '../../../../shared/environment-contents-api.js'
import { EnvironmentsApiKey } from '../environments/environments-contents-source.js'
import { EnvironmentTargetResolver } from './environment-target-resolver.js'

export class RuntimeService extends ServiceBase
{
    public static readonly Key = new ServiceKey<RuntimeService>('RuntimeService')

    private static readonly NoBridge =
        'RuntimeService: window.api.agent is unavailable — the Electron preload bridge did not load.'
    private static readonly NoEnvironments = 'The environments service is unavailable: the environment cannot be read.'
    private static readonly MissingCypher = 'mode "query" requires a `cypher` string.'
    private static readonly UnknownMode = 'Unknown runtime mode.'

    private readonly agent: IAgentApi
    private readonly unsubscribe: () => void

    constructor(provider: IServiceProvider)
    {
        super(provider)
        const bridge = (globalThis as unknown as { api?: { agent?: IAgentApi } }).api
        if (bridge?.agent === undefined) throw new Error(RuntimeService.NoBridge)
        this.agent = bridge.agent
        this.unsubscribe = this.agent.onEvent(({ Event: event }) =>
        {
            if (event.Kind === AgentEventKind.Runtime) void this.handle(event.Request)
        })
    }

    public dispose(): void { this.unsubscribe() }

    private async handle(req: RuntimeRequest): Promise<void>
    {
        let result: RuntimeResult
        try
        {
            result = await this.execute(req)
        }
        catch (e)
        {
            result = { id: req.id, error: e instanceof Error ? e.message : String(e) }
        }
        await this.agent.runtimeResult(result)
    }

    private async execute(req: RuntimeRequest): Promise<RuntimeResult>
    {
        const api = this.Provider.get(EnvironmentsApiKey) as IEnvironmentsApi | undefined
        if (api === undefined) return { id: req.id, error: RuntimeService.NoEnvironments }
        const target = await EnvironmentTargetResolver.Resolve(req.environment, req.source)
        switch (req.mode)
        {
            case RuntimeMode.Graphs:
            {
                const contents = await api.Contents(target)
                return { id: req.id, graphs: contents.Graphs.map((g) => ({ name: g.Name, packageCount: g.PackageCount })) }
            }
            case RuntimeMode.Loaded:
            {
                const loaded = await api.LoadedGraph(target)
                return { id: req.id, loaded: loaded === null ? null : { name: loaded.name, packages: loaded.packages.map((p) => ({ id: p.id, version: p.version })) } }
            }
            case RuntimeMode.Query:
            {
                if (req.cypher === undefined || req.cypher.trim() === '') return { id: req.id, error: RuntimeService.MissingCypher }
                const page = await api.Cypher(target, req.cypher)
                // Read-only query rows/columns are forwarded verbatim as unknown[][]. If cell values ever carry
                // secret-bearing URLs or opaque ids, re-check this pass-through against the no-credentials-in-output rule.
                const rows: NonNullable<RuntimeResult['rows']> = { columns: page.columns, items: page.items, truncated: page.truncated }
                if (page.nextCursor !== undefined) rows.nextCursor = page.nextCursor
                return { id: req.id, rows }
            }
            default:
                return { id: req.id, error: RuntimeService.UnknownMode }
        }
    }
}

export default RuntimeService
