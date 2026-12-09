import type { ProjectCommandsService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/project-commands-service.js'
import type { IEnvironmentRunTester, RunTestResult as RunTestOutcome } from '@pragmatic-tech-ai/plexus-core/renderer/modules/environment-run-test'
import { EnvironmentPublishStatus } from '@pragmatic-tech-ai/plexus-core/renderer/modules/environment-publish'
import { ConfirmActionDecision, type RunTestRequest, type RunTestResult } from '../../../../../shared/agent-api.js'
import { EnvironmentTargetResolver } from '../../../services/workspace/environment-target-resolver.js'
import { ConfirmActionCard } from './confirm-action-card.js'
import type { PendingCardHost } from './model-patch-handler.js'

// The renderer side of resolving a run_test: the agent bridge that carries the outcome back to main.
export interface RunTestAgent { runTestResult(result: RunTestResult): void | Promise<void> }

// Wires a run_test request into a ConfirmActionCard and mediates Accept/Reject. On Accept the application
// is built remotely (BuildRemoteFor, which never throws and reports failure as `{ error }`) and its output
// dir is loaded into the environment's runtime; the served AppUrl is replied. BuildRemoteFor does not bump
// the app version. Invariant: every decision path replies to the agent, completes the card and releases the
// pending slot — a thrown error becomes an error reply, never a hung card or tool call.
export class RunTestHandler
{
    private static readonly Title = 'Run application for testing'
    private static readonly ConsequencePrefix = 'Builds '
    private static readonly ConsequenceMiddle = ' and loads it into environment '
    private static readonly ConsequenceSuffix = "'s runtime for testing."
    private static readonly ApplicationLabel = 'Application: '
    private static readonly EnvironmentLabel = 'Environment: '
    private static readonly SourceLabel = 'Source: '
    private static readonly Separator = ' · '
    private static readonly RanPrefix = 'Running '
    private static readonly VersionSeparator = ' v'
    private static readonly UrlSeparator = ' at '
    private static readonly StatusPrefix = ' - status: '
    private static readonly ReasonSeparator = ' - '
    private static readonly FailedFallback = 'Running the application for testing failed.'

    private readonly commands: Pick<ProjectCommandsService, 'BuildRemoteFor'>
    private readonly tester: IEnvironmentRunTester
    private readonly agent: RunTestAgent

    constructor(commands: Pick<ProjectCommandsService, 'BuildRemoteFor'>, tester: IEnvironmentRunTester, agent: RunTestAgent)
    {
        this.commands = commands
        this.tester = tester
        this.agent = agent
    }

    public Handle(req: RunTestRequest, host: PendingCardHost): ConfirmActionCard
    {
        const card = new ConfirmActionCard(
            {
                id: req.id,
                title: RunTestHandler.Title,
                detail: RunTestHandler.DetailOf(req),
                consequence: RunTestHandler.ConsequencePrefix + req.ref + RunTestHandler.ConsequenceMiddle + req.environment + RunTestHandler.ConsequenceSuffix,
            },
            (decision) => this.Decide(decision, req, card, host),
        )
        host.addPendingCard(req.id, card)
        return card
    }

    private async Decide(decision: ConfirmActionDecision, req: RunTestRequest, card: ConfirmActionCard, host: PendingCardHost): Promise<void>
    {
        if (decision === ConfirmActionDecision.Reject)
        {
            try { await this.agent.runTestResult({ id: req.id, ran: false, cancelled: true }) }
            catch { /* reply failure must not strand the card */ }
            card.ShowRejected()
            host.releasePending(req.id)
            return
        }
        let result: RunTestResult
        try
        {
            result = await this.Run(req)
        }
        catch (e)
        {
            result = { id: req.id, ran: false, error: e instanceof Error ? e.message : String(e) }
        }
        // The card never hangs: reply (awaited, so a rejection is caught), show the outcome and release.
        try { await this.agent.runTestResult(result) }
        catch { /* reply failure must not strand the card */ }
        card.ShowResult(RunTestHandler.SummaryOf(req, result))
        host.releasePending(req.id)
    }

    private async Run(req: RunTestRequest): Promise<RunTestResult>
    {
        const target = await EnvironmentTargetResolver.Resolve(req.environment, req.source)
        const built = await this.commands.BuildRemoteFor(req.ref)
        if (built.error !== undefined || built.outputDir === undefined)
        {
            return { id: req.id, ran: false, error: built.error ?? RunTestHandler.FailedFallback }
        }
        return RunTestHandler.MapOutcome(req.id, await this.tester.Run(target, built.outputDir))
    }

    // Only status, reason, app name/version and the served URL cross — nothing else the backend returns.
    private static MapOutcome(id: string, outcome: RunTestOutcome): RunTestResult
    {
        const result: RunTestResult = {
            id,
            ran: outcome.Status === EnvironmentPublishStatus.Applied,
            status: outcome.Status,
            appName: outcome.AppName,
            appVersion: outcome.AppVersion,
            appUrl: outcome.AppUrl,
        }
        if (outcome.Reason !== undefined) result.reason = outcome.Reason
        return result
    }

    private static DetailOf(req: RunTestRequest): string
    {
        const parts = [RunTestHandler.ApplicationLabel + req.ref, RunTestHandler.EnvironmentLabel + req.environment]
        if (req.source !== undefined && req.source !== '') parts.push(RunTestHandler.SourceLabel + req.source)
        return parts.join(RunTestHandler.Separator)
    }

    private static SummaryOf(req: RunTestRequest, result: RunTestResult): string
    {
        if (result.error !== undefined) return result.error
        if (result.ran)
        {
            const version = result.appVersion !== undefined && result.appVersion !== '' ? RunTestHandler.VersionSeparator + result.appVersion : ''
            const url = result.appUrl !== undefined && result.appUrl !== '' ? RunTestHandler.UrlSeparator + result.appUrl : ''
            return RunTestHandler.RanPrefix + (result.appName ?? req.ref) + version + url
        }
        const reason = result.reason !== undefined ? RunTestHandler.ReasonSeparator + result.reason : ''
        return RunTestHandler.FailedFallback + RunTestHandler.StatusPrefix + (result.status ?? '') + reason
    }
}
