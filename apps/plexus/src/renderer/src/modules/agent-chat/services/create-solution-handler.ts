import { RelayWire } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import type { ProjectCommandsService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/project-commands-service.js'
import type { IEnvSolutionsBridge } from '../../../../../shared/env-solutions-api.js'
import { ConfirmActionDecision, type CreateSolutionRequest, type CreateSolutionResult } from '../../../../../shared/agent-api.js'
import { EnvironmentTargetResolver } from '../../../services/workspace/environment-target-resolver.js'
import { ConfirmActionCard } from './confirm-action-card.js'
import type { PendingCardHost } from './model-patch-handler.js'

// The renderer side of resolving a create_solution: the agent bridge that carries the outcome back to main.
export interface CreateSolutionAgent { createSolutionResult(result: CreateSolutionResult): void | Promise<void> }

// Wires a create_solution request into a ConfirmActionCard and mediates Accept/Reject. With
// `environment` the action is a remote create-or-REPLACE; otherwise a local project create from the
// agent's spec. Invariant: every decision path replies to the agent, completes the card and releases
// the pending slot — a thrown error becomes an error reply, never a hung card or tool call.
export class CreateSolutionHandler
{
    private static readonly RemoteTitle = 'Create solution in environment'
    private static readonly LocalTitle = 'Create project'
    private static readonly RemoteConsequence = 'This overwrites any existing solution of the same name in the environment.'
    private static readonly LocalConsequence = 'A new project is created at the location below.'
    private static readonly EnvSolutionsBridgeKey = 'envSolutions'
    private static readonly NoEnvSolutionsBridge = 'The environment solutions bridge is unavailable — the Electron preload bridge did not load.'
    private static readonly Separator = ' · '
    private static readonly NameLabel = 'Name: '
    private static readonly EnvironmentLabel = 'Environment: '
    private static readonly SourceLabel = 'Source: '
    private static readonly TypeLabel = 'Type: '
    private static readonly MetaModelsLabel = 'Meta-models: '
    private static readonly LibrariesLabel = 'Libraries: '
    private static readonly BindingVersionSeparator = '@'
    private static readonly ListSeparator = ', '
    private static readonly LocationLabel = 'Location: '
    private static readonly CreatedRemote = 'Created solution '
    private static readonly CreatedLocal = 'Created project '
    private static readonly CreatedAt = ' at '
    private static readonly InEnvironment = ' in '
    private static readonly FailedFallback = 'Creation failed.'

    private readonly commands: Pick<ProjectCommandsService, 'CreateProject'>
    private readonly agent: CreateSolutionAgent

    constructor(commands: Pick<ProjectCommandsService, 'CreateProject'>, agent: CreateSolutionAgent)
    {
        this.commands = commands
        this.agent = agent
    }

    public Handle(req: CreateSolutionRequest, host: PendingCardHost): ConfirmActionCard
    {
        const remote = CreateSolutionHandler.IsRemote(req)
        const card = new ConfirmActionCard(
            {
                id: req.id,
                title: remote ? CreateSolutionHandler.RemoteTitle : CreateSolutionHandler.LocalTitle,
                detail: CreateSolutionHandler.DetailOf(req, remote),
                consequence: remote ? CreateSolutionHandler.RemoteConsequence : CreateSolutionHandler.LocalConsequence,
            },
            (decision) => this.Decide(decision, req, remote, card, host),
        )
        host.addPendingCard(req.id, card)
        return card
    }

    private async Decide(decision: ConfirmActionDecision, req: CreateSolutionRequest, remote: boolean, card: ConfirmActionCard, host: PendingCardHost): Promise<void>
    {
        if (decision === ConfirmActionDecision.Reject)
        {
            try { await this.agent.createSolutionResult({ id: req.id, created: false, cancelled: true }) }
            catch { /* reply failure must not strand the card */ }
            card.ShowRejected()
            host.releasePending(req.id)
            return
        }
        let result: CreateSolutionResult
        try
        {
            result = remote ? await this.CreateRemote(req) : await this.CreateLocal(req)
        }
        catch (e)
        {
            result = { id: req.id, created: false, error: e instanceof Error ? e.message : String(e) }
        }
        // The card never hangs: reply (awaited, so a rejection is caught), show the outcome and release.
        try { await this.agent.createSolutionResult(result) }
        catch { /* reply failure must not strand the card */ }
        card.ShowResult(CreateSolutionHandler.SummaryOf(req, result, remote))
        host.releasePending(req.id)
    }

    private async CreateRemote(req: CreateSolutionRequest): Promise<CreateSolutionResult>
    {
        const bridge = (globalThis as unknown as { api?: Record<string, IEnvSolutionsBridge | undefined> }).api?.[CreateSolutionHandler.EnvSolutionsBridgeKey]
        if (bridge === undefined) throw new Error(CreateSolutionHandler.NoEnvSolutionsBridge)
        const target = await EnvironmentTargetResolver.Resolve(req.environment as string, req.source)
        const outcome = RelayWire.Unwrap(await bridge.CreateSolution(target, req.name))
        return { id: req.id, created: outcome.Created, name: outcome.Name }
    }

    private async CreateLocal(req: CreateSolutionRequest): Promise<CreateSolutionResult>
    {
        // No invented defaults: missing fields stay empty so CreateProject's own validation reports them.
        const outcome = await this.commands.CreateProject({
            name: req.name, type: req.type ?? '', location: req.location ?? '', metaModels: req.metaModels, libraries: req.libraries,
        })
        return outcome.created
            ? { id: req.id, created: true, folder: outcome.folder, name: outcome.name }
            : { id: req.id, created: false, error: outcome.error }
    }

    private static IsRemote(req: CreateSolutionRequest): boolean
    {
        return req.environment !== undefined && req.environment !== ''
    }

    private static DetailOf(req: CreateSolutionRequest, remote: boolean): string
    {
        const parts = [CreateSolutionHandler.NameLabel + req.name]
        if (remote)
        {
            parts.push(CreateSolutionHandler.EnvironmentLabel + req.environment)
            if (req.source !== undefined && req.source !== '') parts.push(CreateSolutionHandler.SourceLabel + req.source)
        }
        else
        {
            if (req.type !== undefined) parts.push(CreateSolutionHandler.TypeLabel + req.type)
            if (req.location !== undefined) parts.push(CreateSolutionHandler.LocationLabel + req.location)
            if (req.metaModels !== undefined && req.metaModels.length > 0) parts.push(CreateSolutionHandler.MetaModelsLabel + CreateSolutionHandler.BindingsOf(req.metaModels))
            if (req.libraries !== undefined && req.libraries.length > 0) parts.push(CreateSolutionHandler.LibrariesLabel + CreateSolutionHandler.BindingsOf(req.libraries))
        }
        return parts.join(CreateSolutionHandler.Separator)
    }

    private static BindingsOf(refs: ReadonlyArray<{ id: string; version: string }>): string
    {
        return refs.map((r) => r.id + CreateSolutionHandler.BindingVersionSeparator + r.version).join(CreateSolutionHandler.ListSeparator)
    }

    private static SummaryOf(req: CreateSolutionRequest, result: CreateSolutionResult, remote: boolean): string
    {
        if (!result.created) return result.error ?? CreateSolutionHandler.FailedFallback
        const name = result.name ?? req.name
        return remote
            ? CreateSolutionHandler.CreatedRemote + name + CreateSolutionHandler.InEnvironment + req.environment
            : CreateSolutionHandler.CreatedLocal + name + (result.folder !== undefined ? CreateSolutionHandler.CreatedAt + result.folder : '')
    }
}
