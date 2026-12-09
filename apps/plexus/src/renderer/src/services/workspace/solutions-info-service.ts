// Renderer handler for the agent's read-only `solutions` tool (in-solution modes).
// Subscribes to the pushed agent event stream and, for each Solutions request,
// answers from the active solution's resolved members: the active solution, the open
// members, a described member (members, base bindings, build state) or an architecture
// project's meta-model concepts. Replies via the agent bridge, which unblocks the tool
// call in main. Environment discovery (environments/list) is not handled here yet.
import { ServiceBase, ServiceKey, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { MetaKind, parseManifest, PROJECT_MANIFEST_FILENAME, type ConceptSchema, type Repository } from '@pragmatic-tech-ai/todl'
import { SolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams'
import {
    AgentEventKind, DEV_ENVIRONMENT_ORIGIN_PREFIX, SolutionsMode,
    type IAgentApi, type MetamodelConcept, type OpenSolutionSummary, type SolutionDescribe, type SolutionsRequest, type SolutionsResult,
} from '../../../../shared/agent-api.js'
import { ActiveSolutionMembers, type IResolvedProject } from '../solution/active-solution-members.js'
import { ArchitectureModelService } from '../../modules/architecture-projects/services/architecture-model-service.js'

export class SolutionsInfoService extends ServiceBase
{
    public static readonly Key = new ServiceKey<SolutionsInfoService>('SolutionsInfoService')

    public static readonly MaxMetamodelConcepts = 500

    private static readonly NoBridge =
        'SolutionsInfoService: window.api.agent is unavailable — the Electron preload bridge did not load.'
    private static readonly NotOpen = 'Solution member is not open: no open member contains the given ref.'
    private static readonly MissingRef = 'This mode requires `ref`.'
    private static readonly NotArchitecture = 'The ref is not an architecture model: the metamodel mode only supports architecture projects.'
    private static readonly NotImplemented = 'This solutions mode is not implemented in this step.'
    private static readonly UnknownMode = 'Unknown solutions mode.'
    private static readonly ArchitectureType = 'architecture'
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
                const folder = solution.Storage?.Root ?? ''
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
            case SolutionsMode.List:
                return { id: req.id, error: SolutionsInfoService.NotImplemented }
            default:
                return { id: req.id, error: SolutionsInfoService.UnknownMode }
        }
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
        if (member.Project.Type !== SolutionsInfoService.ArchitectureType) return { id, error: SolutionsInfoService.NotArchitecture }
        const model = await this.Provider.getRequired(ArchitectureModelService.Key).modelFor(member)
        if (model === undefined) return { id, error: SolutionsInfoService.NotArchitecture }
        const repo: Repository = model.repository()
        const all = repo.nodesOfMetaKind(MetaKind.Concept)
        const capped = all.slice(0, SolutionsInfoService.MaxMetamodelConcepts)
        const metamodel = capped.map((c) => SolutionsInfoService.ConceptOf(c, repo.effectiveSchema(c)))
        return all.length > capped.length ? { id, metamodel, truncated: true } : { id, metamodel }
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
