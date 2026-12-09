import type { ContributedPackage, GraphContributeResult } from '@pragmatic-tech-ai/plexus-core/renderer/modules/graph-contribute'
import type { TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import { ConfirmActionDecision, type ContributeGraphRequest, type ContributeGraphResult } from '../../../../../shared/agent-api.js'
import { EnvironmentTargetResolver } from '../../../services/workspace/environment-target-resolver.js'
import { ConfirmActionCard } from './confirm-action-card.js'
import type { PendingCardHost } from './model-patch-handler.js'

// The renderer side of resolving a contribute_graph: the agent bridge that carries the outcome back to main.
export interface ContributeGraphAgent { contributeGraphResult(result: ContributeGraphResult): void | Promise<void> }

// The engine-facing seam: the active solution, its package build, and the graph contribution.
export interface IContributeGraphPorts
{
    ActiveSolutionName(): string | undefined
    BuildPackages(): Promise<readonly ContributedPackage[]>
    Contribute(target: TargetRef, graphName: string, solutionName: string, packages: ContributedPackage[]): Promise<GraphContributeResult>
}

// Wires a contribute_graph request into a ConfirmActionCard and mediates Accept/Reject. On Accept the
// active solution's packages are built and contributed to the named graph on the environment.
// Invariant: every decision path replies to the agent, completes the card and releases the
// pending slot — a thrown error becomes an error reply, never a hung card or tool call.
export class ContributeGraphHandler
{
    private static readonly Title = 'Contribute to graph'
    private static readonly ConsequencePrefix = 'Contributes the solution\'s packages to graph '
    private static readonly ConsequenceOn = ' on '
    private static readonly ConsequenceSuffix = '.'
    private static readonly GraphLabel = 'Graph: '
    private static readonly EnvironmentLabel = 'Environment: '
    private static readonly SourceLabel = 'Source: '
    private static readonly Separator = ' · '
    private static readonly NoActiveSolution = 'No active solution to contribute.'
    private static readonly NoPackagesToContribute = 'No packages to contribute.'
    private static readonly ContributedPrefix = 'Contributed to graph '
    private static readonly ContributedPackages = ' - packages contributed: '
    private static readonly FailedFallback = 'Contributing to the graph failed.'

    private readonly ports: IContributeGraphPorts
    private readonly agent: ContributeGraphAgent

    constructor(ports: IContributeGraphPorts, agent: ContributeGraphAgent)
    {
        this.ports = ports
        this.agent = agent
    }

    public Handle(req: ContributeGraphRequest, host: PendingCardHost): ConfirmActionCard
    {
        const card = new ConfirmActionCard(
            {
                id: req.id,
                title: ContributeGraphHandler.Title,
                detail: ContributeGraphHandler.DetailOf(req),
                consequence: ContributeGraphHandler.ConsequencePrefix + req.graphName + ContributeGraphHandler.ConsequenceOn + req.environment + ContributeGraphHandler.ConsequenceSuffix,
            },
            (decision) => this.Decide(decision, req, card, host),
        )
        host.addPendingCard(req.id, card)
        return card
    }

    private async Decide(decision: ConfirmActionDecision, req: ContributeGraphRequest, card: ConfirmActionCard, host: PendingCardHost): Promise<void>
    {
        if (decision === ConfirmActionDecision.Reject)
        {
            try { await this.agent.contributeGraphResult({ id: req.id, contributed: false, cancelled: true }) }
            catch { /* reply failure must not strand the card */ }
            card.ShowRejected()
            host.releasePending(req.id)
            return
        }
        let result: ContributeGraphResult
        try
        {
            result = await this.Contribute(req)
        }
        catch (e)
        {
            result = { id: req.id, contributed: false, error: e instanceof Error ? e.message : String(e) }
        }
        // The card never hangs: reply (awaited, so a rejection is caught), show the outcome and release.
        try { await this.agent.contributeGraphResult(result) }
        catch { /* reply failure must not strand the card */ }
        card.ShowResult(ContributeGraphHandler.SummaryOf(req, result))
        host.releasePending(req.id)
    }

    private async Contribute(req: ContributeGraphRequest): Promise<ContributeGraphResult>
    {
        const solutionName = this.ports.ActiveSolutionName()
        if (solutionName === undefined) return { id: req.id, contributed: false, error: ContributeGraphHandler.NoActiveSolution }
        const target = await EnvironmentTargetResolver.Resolve(req.environment, req.source)
        const packages = [...await this.ports.BuildPackages()]
        // Nothing built means nothing to contribute: skip the relay and report an explicit no-op
        // rather than claiming success. The decision path (reply + ShowResult + release) runs as usual.
        if (packages.length === 0) return { id: req.id, contributed: false, error: ContributeGraphHandler.NoPackagesToContribute }
        const outcome = await this.ports.Contribute(target, req.graphName, solutionName, packages)
        return { id: req.id, contributed: true, graphName: outcome.GraphName, packageCount: outcome.PackageCount }
    }

    private static DetailOf(req: ContributeGraphRequest): string
    {
        const parts = [ContributeGraphHandler.GraphLabel + req.graphName, ContributeGraphHandler.EnvironmentLabel + req.environment]
        if (req.source !== undefined && req.source !== '') parts.push(ContributeGraphHandler.SourceLabel + req.source)
        return parts.join(ContributeGraphHandler.Separator)
    }

    private static SummaryOf(req: ContributeGraphRequest, result: ContributeGraphResult): string
    {
        if (!result.contributed) return result.error ?? ContributeGraphHandler.FailedFallback
        return ContributeGraphHandler.ContributedPrefix + (result.graphName ?? req.graphName) + ContributeGraphHandler.ContributedPackages + String(result.packageCount ?? 0)
    }
}
