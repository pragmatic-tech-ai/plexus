import type { ProjectCommandsService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/project-commands-service.js'
import { ConfirmActionDecision, type OpenSolutionRequest, type OpenSolutionResult } from '../../../../../shared/agent-api.js'
import { ConfirmActionCard } from './confirm-action-card.js'
import type { PendingCardHost } from './model-patch-handler.js'

// The renderer side of resolving an open_solution: the agent bridge that carries the outcome back to main.
export interface OpenSolutionAgent { openSolutionResult(result: OpenSolutionResult): void | Promise<void> }

// Wires an open_solution request into a ConfirmActionCard and mediates Accept/Reject. The card
// confirms the SWITCH; the engine's own discard prompt covers unsaved changes during the open.
// Invariant: every decision path replies to the agent, completes the card and releases the
// pending slot — a thrown error becomes an error reply, never a hung card or tool call.
export class OpenSolutionHandler
{
    private static readonly Title = 'Open solution'
    private static readonly Consequence = 'Closes the current solution; unsaved changes will prompt to discard.'
    private static readonly OpenedPrefix = 'Opened solution '
    private static readonly FailedFallback = 'Opening the solution failed.'

    private readonly commands: Pick<ProjectCommandsService, 'OpenSolutionByRef'>
    private readonly agent: OpenSolutionAgent

    constructor(commands: Pick<ProjectCommandsService, 'OpenSolutionByRef'>, agent: OpenSolutionAgent)
    {
        this.commands = commands
        this.agent = agent
    }

    public Handle(req: OpenSolutionRequest, host: PendingCardHost): ConfirmActionCard
    {
        const card = new ConfirmActionCard(
            { id: req.id, title: OpenSolutionHandler.Title, detail: req.ref, consequence: OpenSolutionHandler.Consequence },
            (decision) => this.Decide(decision, req, card, host),
        )
        host.addPendingCard(req.id, card)
        return card
    }

    private async Decide(decision: ConfirmActionDecision, req: OpenSolutionRequest, card: ConfirmActionCard, host: PendingCardHost): Promise<void>
    {
        if (decision === ConfirmActionDecision.Reject)
        {
            try { await this.agent.openSolutionResult({ id: req.id, opened: false, cancelled: true }) }
            catch { /* reply failure must not strand the card */ }
            card.ShowRejected()
            host.releasePending(req.id)
            return
        }
        let result: OpenSolutionResult
        try
        {
            const outcome = await this.commands.OpenSolutionByRef(req.ref)
            result = outcome.opened ? { id: req.id, opened: true } : { id: req.id, opened: false, error: outcome.error }
        }
        catch (e)
        {
            result = { id: req.id, opened: false, error: e instanceof Error ? e.message : String(e) }
        }
        // The card never hangs: reply (awaited, so a rejection is caught), show the outcome and release.
        try { await this.agent.openSolutionResult(result) }
        catch { /* reply failure must not strand the card */ }
        card.ShowResult(result.opened ? OpenSolutionHandler.OpenedPrefix + req.ref : result.error ?? OpenSolutionHandler.FailedFallback)
        host.releasePending(req.id)
    }
}
