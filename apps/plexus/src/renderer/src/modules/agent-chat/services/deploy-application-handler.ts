import type { ProjectCommandsService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/project-commands-service.js'
import { EnvironmentPublishStatus, type IEnvironmentPublisher, type EnvironmentPublishResult } from '@pragmatic-tech-ai/plexus-core/renderer/modules/environment-publish'
import { ConfirmActionDecision, type DeployApplicationRequest, type DeployApplicationResult } from '../../../../../shared/agent-api.js'
import { EnvironmentTargetResolver } from '../../../services/workspace/environment-target-resolver.js'
import { ConfirmActionCard } from './confirm-action-card.js'
import type { PendingCardHost } from './model-patch-handler.js'

// The renderer side of resolving a deploy_application: the agent bridge that carries the outcome back to main.
export interface DeployApplicationAgent { deployApplicationResult(result: DeployApplicationResult): void | Promise<void> }

// Wires a deploy_application request into a ConfirmActionCard and mediates Accept/Reject. On Accept the
// application is built remotely (BuildRemoteFor, which never throws and reports failure as `{ error }`)
// and its output dir is deployed to the environment. Note: BuildRemoteFor does not bump the app version
// (the interactive Publish does), so the version deployed is whatever the built manifest carries.
// Invariant: every decision path replies to the agent, completes the card and releases the
// pending slot — a thrown error becomes an error reply, never a hung card or tool call.
export class DeployApplicationHandler
{
    private static readonly Title = 'Deploy application'
    private static readonly ConsequencePrefix = 'Deploys a running application '
    private static readonly ConsequenceTo = ' to environment '
    private static readonly ConsequenceSuffix = '.'
    private static readonly ApplicationLabel = 'Application: '
    private static readonly EnvironmentLabel = 'Environment: '
    private static readonly SourceLabel = 'Source: '
    private static readonly Separator = ' · '
    private static readonly DeployedPrefix = 'Deployed '
    private static readonly VersionSeparator = ' v'
    private static readonly StatusPrefix = ' - status: '
    private static readonly ReasonSeparator = ' - '
    private static readonly FailedFallback = 'Deploying the application failed.'

    private readonly commands: Pick<ProjectCommandsService, 'BuildRemoteFor'>
    private readonly publisher: IEnvironmentPublisher
    private readonly agent: DeployApplicationAgent

    constructor(commands: Pick<ProjectCommandsService, 'BuildRemoteFor'>, publisher: IEnvironmentPublisher, agent: DeployApplicationAgent)
    {
        this.commands = commands
        this.publisher = publisher
        this.agent = agent
    }

    public Handle(req: DeployApplicationRequest, host: PendingCardHost): ConfirmActionCard
    {
        const card = new ConfirmActionCard(
            {
                id: req.id,
                title: DeployApplicationHandler.Title,
                detail: DeployApplicationHandler.DetailOf(req),
                consequence: DeployApplicationHandler.ConsequencePrefix + req.ref + DeployApplicationHandler.ConsequenceTo + req.environment + DeployApplicationHandler.ConsequenceSuffix,
            },
            (decision) => this.Decide(decision, req, card, host),
        )
        host.addPendingCard(req.id, card)
        return card
    }

    private async Decide(decision: ConfirmActionDecision, req: DeployApplicationRequest, card: ConfirmActionCard, host: PendingCardHost): Promise<void>
    {
        if (decision === ConfirmActionDecision.Reject)
        {
            try { await this.agent.deployApplicationResult({ id: req.id, deployed: false, cancelled: true }) }
            catch { /* reply failure must not strand the card */ }
            card.ShowRejected()
            host.releasePending(req.id)
            return
        }
        let result: DeployApplicationResult
        try
        {
            result = await this.Deploy(req)
        }
        catch (e)
        {
            result = { id: req.id, deployed: false, error: e instanceof Error ? e.message : String(e) }
        }
        // The card never hangs: reply (awaited, so a rejection is caught), show the outcome and release.
        try { await this.agent.deployApplicationResult(result) }
        catch { /* reply failure must not strand the card */ }
        card.ShowResult(DeployApplicationHandler.SummaryOf(req, result))
        host.releasePending(req.id)
    }

    private async Deploy(req: DeployApplicationRequest): Promise<DeployApplicationResult>
    {
        const target = await EnvironmentTargetResolver.Resolve(req.environment, req.source)
        const built = await this.commands.BuildRemoteFor(req.ref)
        if (built.error !== undefined || built.outputDir === undefined)
        {
            return { id: req.id, deployed: false, error: built.error ?? DeployApplicationHandler.FailedFallback }
        }
        return DeployApplicationHandler.MapOutcome(req.id, await this.publisher.Publish(target, built.outputDir))
    }

    private static MapOutcome(id: string, outcome: EnvironmentPublishResult): DeployApplicationResult
    {
        const result: DeployApplicationResult = {
            id,
            deployed: outcome.Status === EnvironmentPublishStatus.Applied,
            status: outcome.Status,
            appName: outcome.AppName,
            appVersion: outcome.AppVersion,
        }
        if (outcome.Reason !== undefined) result.reason = outcome.Reason
        return result
    }

    private static DetailOf(req: DeployApplicationRequest): string
    {
        const parts = [DeployApplicationHandler.ApplicationLabel + req.ref, DeployApplicationHandler.EnvironmentLabel + req.environment]
        if (req.source !== undefined && req.source !== '') parts.push(DeployApplicationHandler.SourceLabel + req.source)
        return parts.join(DeployApplicationHandler.Separator)
    }

    private static SummaryOf(req: DeployApplicationRequest, result: DeployApplicationResult): string
    {
        if (result.error !== undefined) return result.error
        const version = result.appVersion !== undefined && result.appVersion !== '' ? DeployApplicationHandler.VersionSeparator + result.appVersion : ''
        const name = (result.appName ?? req.ref) + version
        if (result.deployed) return DeployApplicationHandler.DeployedPrefix + name
        const reason = result.reason !== undefined ? DeployApplicationHandler.ReasonSeparator + result.reason : ''
        return DeployApplicationHandler.FailedFallback + DeployApplicationHandler.StatusPrefix + (result.status ?? '') + reason
    }
}
