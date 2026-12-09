// Renderer handler for the agent's read-only `solutions` tool (in-solution modes).
// Subscribes to the pushed agent event stream and, for each Solutions request,
// answers from the active solution's resolved members: the active solution, the open
// members, a described member (members, base bindings, build state) or an architecture
// project's meta-model concepts. Replies via the agent bridge, which unblocks the tool
// call in main. The environment modes (environments/list) are stateless relay calls made through
// the account and env-solutions bridges.
import { ServiceBase, ServiceKey, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { MetaKind, parseManifest, PROJECT_MANIFEST_FILENAME, type ConceptSchema, type NodeId, type Repository } from '@pragmatic-tech-ai/todl'
import {
    AccountWire, RelayWire, TargetIdentity, TargetSource,
    type AccountTargets, type EnvironmentTarget, type IAccountBridge, type TargetRef,
} from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import type { IEnvSolutionsBridge } from '../../../../shared/env-solutions-api.js'
import { SolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams'
import {
    AgentEventKind, DEV_ENVIRONMENT_ORIGIN_PREFIX, SolutionsMode,
    type IAgentApi, type MetamodelConcept, type OpenSolutionSummary, type SolutionDescribe, type SolutionsRequest, type SolutionsResult,
} from '../../../../shared/agent-api.js'
import { ActiveSolutionMembers, type IResolvedProject } from '../solution/active-solution-members.js'
import { ProjectType } from '../../../../shared/skill-api.js'
import { ArchitectureModelService } from '../../modules/architecture-projects/services/architecture-model-service.js'

export class SolutionsInfoService extends ServiceBase
{
    public static readonly Key = new ServiceKey<SolutionsInfoService>('SolutionsInfoService')

    private static readonly MaxMetamodelConcepts = 500

    private static readonly NoBridge =
        'SolutionsInfoService: window.api.agent is unavailable — the Electron preload bridge did not load.'
    private static readonly NotOpen = 'Solution member is not open: no open member contains the given ref.'
    private static readonly MissingRef = 'This mode requires `ref`.'
    private static readonly NotArchitecture = 'The ref is not an architecture model: the metamodel mode only supports architecture projects.'
    private static readonly MissingEnvironment = 'This mode requires `environment`.'
    private static readonly UnknownSource = 'Unknown `source`: expected one of the known environment sources.'
    private static readonly NoAccountBridge = 'The account bridge is unavailable — the Electron preload bridge did not load.'
    private static readonly NoEnvSolutionsBridge = 'The environment solutions bridge is unavailable — the Electron preload bridge did not load.'
    // The source assumed for `list` when `source` is omitted and the environment is not among the develop targets.
    private static readonly DefaultSource = TargetSource.Console
    private static readonly UnknownMode = 'Unknown solutions mode.'
    private static readonly PreludeNamespace = 'todl'
    private static readonly PreludeNamespacePrefix = 'todl.'
    private static readonly ModelUnavailable = 'The architecture model for the ref is unavailable: it failed to load.'
    private static readonly AccountBridgeKey = 'account'
    private static readonly EnvSolutionsBridgeKey = 'envSolutions'
    private static readonly RefSeparator = '@'
    private static readonly OriginLocal = 'local'
    private static readonly OriginDevEnvironment = 'dev-environment'

    private readonly agent: IAgentApi
    private readonly unsubscribe: () => void

    constructor(provider: IServiceProvider)
    {
        super(provider)
        const bridge = (globalThis as unknown as { api?: { agent?: IAgentApi } }).api
        if (bridge?.agent === undefined) throw new Error(SolutionsInfoService.NoBridge)
        this.agent = bridge.agent
        this.unsubscribe = this.agent.onEvent(({ Event: event }) =>
        {
            if (event.Kind === AgentEventKind.Solutions) void this.handle(event.Request)
        })
    }

    public dispose(): void { this.unsubscribe() }

    private async handle(req: SolutionsRequest): Promise<void>
    {
        let result: SolutionsResult
        try
        {
            result = await this.execute(req)
        }
        catch (e)
        {
            result = { id: req.id, error: e instanceof Error ? e.message : String(e) }
        }
        await this.agent.solutionsResult(result)
    }

    private async execute(req: SolutionsRequest): Promise<SolutionsResult>
    {
        const members = ActiveSolutionMembers.From(this.Provider)
        switch (req.mode)
        {
            case SolutionsMode.Active:
            {
                const solution = members.Active()
                if (solution === undefined) return { id: req.id, active: null }
                // Solution-level Storage may be absent: fall back to the first resolved member's folder (authoritative, as open/describe).
                const folder = solution.Storage?.Root ?? members.Resolved()[0]?.Folder ?? ''
                return { id: req.id, active: { name: solution.Name, folder, origin: SolutionsInfoService.OriginOf(folder) } }
            }
            case SolutionsMode.Open:
                return { id: req.id, open: members.Resolved().map((r) => SolutionsInfoService.Summary(r)) }
            case SolutionsMode.Describe:
            {
                const resolved = this.Resolve(req, members)
                if ('error' in resolved) return { id: req.id, error: resolved.error }
                return { id: req.id, describe: await this.Describe(resolved.member, members) }
            }
            case SolutionsMode.Metamodel:
            {
                const resolved = this.Resolve(req, members)
                if ('error' in resolved) return { id: req.id, error: resolved.error }
                return this.MetamodelOf(req.id, resolved.member)
            }
            case SolutionsMode.Environments:
                return this.EnvironmentsOf(req.id)
            case SolutionsMode.List:
                return this.ListOf(req)
            default:
                return { id: req.id, error: SolutionsInfoService.UnknownMode }
        }
    }

    // The dev environments the signed-in user can reach: the Develop target set (the Contribute set when
    // the console does not list Develop yet). An account failure (e.g. signed out) is a clean error reply.
    private async EnvironmentsOf(id: string): Promise<SolutionsResult>
    {
        try
        {
            const targets = AccountWire.Unwrap(await this.AccountBridge().Targets())
            return { id, environments: SolutionsInfoService.DevelopOf(targets).map((t) => t.Name) }
        }
        catch (e)
        {
            return { id, error: e instanceof Error ? e.message : String(e) }
        }
    }

    // The solutions an environment hosts. `source` defaults to the develop target's own source, else Console.
    private async ListOf(req: SolutionsRequest): Promise<SolutionsResult>
    {
        if (req.environment === undefined || req.environment === '') return { id: req.id, error: SolutionsInfoService.MissingEnvironment }
        let source: TargetSource
        if (req.source === undefined || req.source === '') source = await this.DefaultSourceOf(req.environment)
        else if (TargetIdentity.IsSource(req.source)) source = req.source
        else return { id: req.id, error: SolutionsInfoService.UnknownSource }
        const target: TargetRef = { Name: req.environment, Source: source }
        try
        {
            return { id: req.id, solutions: RelayWire.Unwrap(await this.EnvSolutionsBridge().ListSolutions(target)) }
        }
        catch (e)
        {
            return { id: req.id, error: e instanceof Error ? e.message : String(e) }
        }
    }

    private async DefaultSourceOf(environment: string): Promise<TargetSource>
    {
        try
        {
            const targets = AccountWire.Unwrap(await this.AccountBridge().Targets())
            return SolutionsInfoService.DevelopOf(targets).find((t) => t.Name === environment)?.Source ?? SolutionsInfoService.DefaultSource
        }
        catch
        {
            return SolutionsInfoService.DefaultSource
        }
    }

    // Cites the account-api documented equivalence: Develop defaults to Contribute. `??` falls back only
    // when Develop is undefined (a console that does not list it yet), never for an empty array (intended).
    private static DevelopOf(targets: AccountTargets): EnvironmentTarget[]
    {
        return targets.Develop ?? targets.Contribute
    }

    // Reads one named bridge off the Electron preload's `window.api`.
    private static BridgeOf<T>(key: string): T | undefined
    {
        return (globalThis as unknown as { api?: Record<string, T | undefined> }).api?.[key]
    }

    private AccountBridge(): IAccountBridge
    {
        const bridge = SolutionsInfoService.BridgeOf<IAccountBridge>(SolutionsInfoService.AccountBridgeKey)
        if (bridge === undefined) throw new Error(SolutionsInfoService.NoAccountBridge)
        return bridge
    }

    private EnvSolutionsBridge(): IEnvSolutionsBridge
    {
        const bridge = SolutionsInfoService.BridgeOf<IEnvSolutionsBridge>(SolutionsInfoService.EnvSolutionsBridgeKey)
        if (bridge === undefined) throw new Error(SolutionsInfoService.NoEnvSolutionsBridge)
        return bridge
    }

    private Resolve(req: SolutionsRequest, members: ActiveSolutionMembers): { member: IResolvedProject } | { error: string }
    {
        if (req.ref === undefined || req.ref === '') return { error: SolutionsInfoService.MissingRef }
        const member = members.ResolveByPath(req.ref)
        return member === undefined ? { error: SolutionsInfoService.NotOpen } : { member }
    }

    private async Describe(member: IResolvedProject, members: ActiveSolutionMembers): Promise<SolutionDescribe>
    {
        const describe: SolutionDescribe = {
            name: member.Name,
            origin: SolutionsInfoService.OriginOf(member.Folder),
            members: members.Resolved().map((r) => ({ name: r.Name, folder: r.Folder })),
        }
        const bindings = await SolutionsInfoService.BindingsOf(member)
        if (bindings !== undefined)
        {
            describe.metaModels = bindings.metaModels
            describe.libraries = bindings.libraries
        }
        const buildState = this.Provider.get(SolutionServices.Key)?.Language?.BuildState
        if (buildState !== undefined) describe.buildState = String(buildState)
        return describe
    }

    // Best-effort: the member's declared metaModels/libraries from its project manifest.
    private static async BindingsOf(member: IResolvedProject): Promise<{ metaModels: string[]; libraries: string[] } | undefined>
    {
        try
        {
            const manifest = parseManifest(await member.Storage.ReadText(PROJECT_MANIFEST_FILENAME))
            const format = (r: { id: string; version: string }): string => `${r.id}${SolutionsInfoService.RefSeparator}${r.version}`
            return { metaModels: (manifest.metaModels ?? []).map(format), libraries: (manifest.libraries ?? []).map(format) }
        }
        catch
        {
            return undefined
        }
    }

    private async MetamodelOf(id: string, member: IResolvedProject): Promise<SolutionsResult>
    {
        if (member.Project.Type !== ProjectType.Architecture) return { id, error: SolutionsInfoService.NotArchitecture }
        const model = await this.Provider.getRequired(ArchitectureModelService.Key).modelFor(member)
        if (model === undefined) return { id, error: SolutionsInfoService.ModelUnavailable }
        const repo: Repository = model.repository()
        // Order the meta-model's own (and imported-library) concepts ahead of the built-in prelude ones
        // (namespace `todl` / `todl.*`, e.g. todl.Element), so the cap never hides the useful concepts.
        const concepts = repo.nodesOfMetaKind(MetaKind.Concept)
        const all = [
            ...concepts.filter((c) => !SolutionsInfoService.IsPrelude(repo, c)),
            ...concepts.filter((c) => SolutionsInfoService.IsPrelude(repo, c)),
        ]
        const capped = all.slice(0, SolutionsInfoService.MaxMetamodelConcepts)
        const metamodel = capped.map((c) => SolutionsInfoService.ConceptOf(c, repo.effectiveSchema(c)))
        return all.length > capped.length ? { id, metamodel, truncated: true } : { id, metamodel }
    }

    private static IsPrelude(repo: Repository, concept: string): boolean
    {
        const ns = repo.resolve(concept as NodeId)?.namespace
        return ns !== undefined && ns !== null && (ns === SolutionsInfoService.PreludeNamespace || ns.startsWith(SolutionsInfoService.PreludeNamespacePrefix))
    }

    private static ConceptOf(id: string, schema: ConceptSchema): MetamodelConcept
    {
        return {
            id,
            fields: schema.fields.map((f) => ({ name: f.name, type: f.type, cardinality: String(f.cardinality) })),
            relationships: schema.relationships.map((r) => ({ name: r.name, targets: [...r.targets], cardinality: String(r.cardinality) })),
        }
    }

    private static Summary(r: IResolvedProject): OpenSolutionSummary
    {
        return { name: r.Name, folder: r.Folder, origin: SolutionsInfoService.OriginOf(r.Folder) }
    }

    private static OriginOf(folder: string): 'local' | 'dev-environment'
    {
        return folder.startsWith(DEV_ENVIRONMENT_ORIGIN_PREFIX) ? SolutionsInfoService.OriginDevEnvironment : SolutionsInfoService.OriginLocal
    }
}

export default SolutionsInfoService
