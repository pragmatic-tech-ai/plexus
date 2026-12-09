// Renderer handler for the agent's read-only `model` tool. Subscribes to the pushed
// agent event stream and, for each ModelQuery request, resolves the architecture
// project by `ref`, reads its ArchModel and answers by entity id from the model's
// Repository (no file positions, no LSP). Replies via the agent bridge, which
// unblocks the tool call in main.
import { ServiceBase, ServiceKey, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import {
    AgentEventKind, ModelQueryMode,
    type IAgentApi, type ModelEntityDetail, type ModelEntitySummary, type ModelQueryRequest, type ModelQueryResult,
} from '../../../../../shared/agent-api.js'
import { ProjectType } from '../../../../../shared/skill-api.js'
import { ActiveSolutionMembers } from '../../../services/solution/active-solution-members.js'
import { ArchitectureModelService } from './architecture-model-service.js'
import type { ArchModel } from './arch-model.js'

export class ModelQueryService extends ServiceBase
{
    public static readonly Key = new ServiceKey<ModelQueryService>('ModelQueryService')

    private static readonly MaxModelEntities = 500

    private static readonly NoBridge =
        'ModelQueryService: window.api.agent is unavailable — the Electron preload bridge did not load.'
    private static readonly NotOpen = 'Solution member is not open: no open member contains the given ref.'
    private static readonly NotArchitecture = 'The ref is not an architecture model: the model tool only supports architecture projects.'
    private static readonly MissingEntityId = 'This mode requires `entityId`.'
    private static readonly UnknownEntity = 'Unknown entity: no entity with the given entityId exists in this model.'
    private static readonly UnknownMode = 'Unknown model mode.'
    private static readonly ModelUnavailable = 'The architecture model for the ref is unavailable: it failed to load.'

    private readonly agent: IAgentApi
    private readonly unsubscribe: () => void

    constructor(provider: IServiceProvider)
    {
        super(provider)
        const bridge = (globalThis as unknown as { api?: { agent?: IAgentApi } }).api
        if (bridge?.agent === undefined) throw new Error(ModelQueryService.NoBridge)
        this.agent = bridge.agent
        this.unsubscribe = this.agent.onEvent(({ Event: event }) =>
        {
            if (event.Kind === AgentEventKind.ModelQuery) void this.handle(event.Request)
        })
    }

    public dispose(): void { this.unsubscribe() }

    private async handle(req: ModelQueryRequest): Promise<void>
    {
        let result: ModelQueryResult
        try
        {
            result = await this.execute(req)
        }
        catch (e)
        {
            result = { id: req.id, error: e instanceof Error ? e.message : String(e) }
        }
        await this.agent.modelQueryResult(result)
    }

    private async execute(req: ModelQueryRequest): Promise<ModelQueryResult>
    {
        const member = ActiveSolutionMembers.From(this.Provider).ResolveByPath(req.ref)
        if (member === undefined) return { id: req.id, error: ModelQueryService.NotOpen }
        if (member.Project.Type !== ProjectType.Architecture) return { id: req.id, error: ModelQueryService.NotArchitecture }
        const model = await this.Provider.getRequired(ArchitectureModelService.Key).modelFor(member)
        if (model === undefined) return { id: req.id, error: ModelQueryService.ModelUnavailable }
        if (req.mode === ModelQueryMode.Entities) return ModelQueryService.ListEntities(req.id, model)
        if (req.entityId === undefined || req.entityId === '') return { id: req.id, error: ModelQueryService.MissingEntityId }
        if (model.repository().entity(req.entityId) === undefined) return { id: req.id, error: ModelQueryService.UnknownEntity }
        switch (req.mode)
        {
            case ModelQueryMode.Entity: return { id: req.id, entity: ModelQueryService.Describe(model, req.entityId) }
            case ModelQueryMode.References: return { id: req.id, references: ModelQueryService.ReferencesOf(model, req.entityId) }
            case ModelQueryMode.Definition: return { id: req.id, definition: { id: req.entityId, home: model.homeOf(req.entityId) } }
            default: return { id: req.id, error: ModelQueryService.UnknownMode }
        }
    }

    private static ListEntities(id: string, model: ArchModel): ModelQueryResult
    {
        const all = model.entities()
        const capped = all.slice(0, ModelQueryService.MaxModelEntities)
        const entities: ModelEntitySummary[] = capped.map((e) => ({ id: e.id, concept: e.concept, home: model.homeOf(e.id) }))
        return all.length > capped.length ? { id, entities, truncated: true } : { id, entities }
    }

    private static Describe(model: ArchModel, entityId: string): ModelEntityDetail
    {
        const repo = model.repository()
        const concept = repo.entity(entityId)?.concept ?? ''
        return {
            id: entityId,
            concept,
            home: model.homeOf(entityId),
            fields: Object.fromEntries(repo.effectiveFields(entityId)),
            refs: ModelQueryService.OutgoingRefs(model, entityId),
        }
    }

    private static ReferencesOf(model: ArchModel, entityId: string): { incoming: string[]; outgoing: Record<string, string[]> }
    {
        return { incoming: model.repository().referrers(entityId), outgoing: ModelQueryService.OutgoingRefs(model, entityId) }
    }

    private static OutgoingRefs(model: ArchModel, entityId: string): Record<string, string[]>
    {
        const out: Record<string, string[]> = {}
        for (const [member, targets] of model.repository().effectiveRelationships(entityId)) out[member] = [...targets]
        return out
    }
}
