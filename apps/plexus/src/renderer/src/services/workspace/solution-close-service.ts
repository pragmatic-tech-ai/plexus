// Renderer handler for the agent's `close_solution` tool (no confirmation card). Subscribes to
// the pushed agent event stream and, for each CloseSolution request, closes the active solution
// through the engine. A solution opened from a dev environment releases its held DevelopSession
// via the OpenFromEnvironmentFlow active-solution watcher, so no session is touched here.
// Replies via the agent bridge, which unblocks the tool call in main.
import { ServiceBase, ServiceKey, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { SolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams'
import { AgentEventKind, type CloseSolutionRequest, type CloseSolutionResult, type IAgentApi } from '../../../../shared/agent-api.js'
import { ActiveSolutionMembers } from '../solution/active-solution-members.js'

export class SolutionCloseService extends ServiceBase
{
    public static readonly Key = new ServiceKey<SolutionCloseService>('SolutionCloseService')

    private static readonly NoBridge =
        'SolutionCloseService: window.api.agent is unavailable — the Electron preload bridge did not load.'
    private static readonly NothingOpen = 'No solution is open: there is nothing to close.'
    private static readonly RefNotInSolution = 'The ref does not belong to the active solution: nothing was closed.'

    private readonly agent: IAgentApi
    private readonly unsubscribe: () => void

    constructor(provider: IServiceProvider)
    {
        super(provider)
        const bridge = (globalThis as unknown as { api?: { agent?: IAgentApi } }).api
        if (bridge?.agent === undefined) throw new Error(SolutionCloseService.NoBridge)
        this.agent = bridge.agent
        this.unsubscribe = this.agent.onEvent(({ Event: event }) =>
        {
            if (event.Kind === AgentEventKind.CloseSolution) void this.handle(event.Request)
        })
    }

    public dispose(): void { this.unsubscribe() }

    private async handle(req: CloseSolutionRequest): Promise<void>
    {
        let result: CloseSolutionResult
        try
        {
            result = await this.execute(req)
        }
        catch (e)
        {
            result = { id: req.id, closed: false, error: e instanceof Error ? e.message : String(e) }
        }
        await this.agent.closeSolutionResult(result)
    }

    private async execute(req: CloseSolutionRequest): Promise<CloseSolutionResult>
    {
        const members = ActiveSolutionMembers.From(this.Provider)
        if (members.Active() === undefined) return { id: req.id, closed: false, error: SolutionCloseService.NothingOpen }
        if (req.ref !== undefined && req.ref !== '' && members.ResolveByPath(req.ref) === undefined)
        {
            return { id: req.id, closed: false, error: SolutionCloseService.RefNotInSolution }
        }
        await this.Provider.getRequired(SolutionServices.Key).Manager.CloseSolution()
        return { id: req.id, closed: true }
    }
}

export default SolutionCloseService
