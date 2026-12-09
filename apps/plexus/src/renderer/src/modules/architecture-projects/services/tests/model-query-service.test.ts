import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { ModelQueryService } from '../model-query-service.js'
import { ArchitectureModelService } from '../architecture-model-service.js'
import { FakeSolutionManager } from '../../../../services/solution/tests/fake-solution-manager.js'
import {
    AgentEventKind, ModelQueryMode,
    type AgentEvent, type ModelQueryRequest, type ModelQueryResult, type TaggedAgentEvent,
} from '../../../../../../shared/agent-api.js'

class FakeRepository
{
    private readonly concepts = new Map<string, string>([['a', 'Component'], ['b', 'Component']])
    public entity(id: string): { id: string; concept: string } | undefined
    {
        const concept = this.concepts.get(id)
        return concept === undefined ? undefined : { id, concept }
    }
    public effectiveFields(id: string): Map<string, unknown> { return id === 'a' ? new Map([['name', 'Alpha']]) : new Map() }
    public effectiveRelationships(id: string): Map<string, string[]> { return id === 'a' ? new Map([['uses', ['b']]]) : new Map() }
    public referrers(id: string): string[] { return id === 'b' ? ['a'] : [] }
}

class FakeArchModel
{
    public readonly repo = new FakeRepository()
    public constructor(private readonly ids: string[] = ['a', 'b']) {}
    public entities(): { id: string; concept: string }[] { return this.ids.map((id) => ({ id, concept: 'Component' })) }
    public repository(): FakeRepository { return this.repo }
    public homeOf(id: string): string | undefined { return id === 'a' ? 'a.todl' : undefined }
}

class ModelHarness
{
    public readonly provider = new ServiceProvider()
    public readonly results: ModelQueryResult[] = []
    private handler: ((m: TaggedAgentEvent) => void) | undefined

    constructor(model: FakeArchModel = new FakeArchModel(), projectType = 'architecture')
    {
        ;(globalThis as unknown as { api: unknown }).api = {
            agent: {
                onEvent: (h: (m: TaggedAgentEvent) => void) => { this.handler = h; return () => { this.handler = undefined } },
                modelQueryResult: (r: ModelQueryResult) => { this.results.push(r); return Promise.resolve() },
            },
        }
        const manager = new FakeSolutionManager()
        manager.AddResolved({ RootPath: '/p/a', Name: 'A', Type: projectType })
        manager.RegisterOn(this.provider)
        this.provider.registerInstance(ArchitectureModelService.Key, { modelFor: async () => model } as unknown as ArchitectureModelService)
    }

    public static Settle(): Promise<void> { return new Promise((r) => setTimeout(r, 0)) }

    public async Ask(req: Partial<ModelQueryRequest>): Promise<ModelQueryResult>
    {
        new ModelQueryService(this.provider)
        const event: AgentEvent = { Kind: AgentEventKind.ModelQuery, Request: { id: 'm1', ref: '/p/a', mode: ModelQueryMode.Entities, ...req } }
        this.handler?.({ SessionId: '', Event: event })
        await ModelHarness.Settle()
        return this.results[0]!
    }
}

describe('ModelQueryService', () => {
    beforeEach(() => { delete (globalThis as unknown as { api?: unknown }).api })
    afterEach(() => { delete (globalThis as unknown as { api?: unknown }).api })

    test('ModelQuery mode=entities lists own instances with concept + home', async () => {
        const r = await new ModelHarness().Ask({ mode: ModelQueryMode.Entities })
        expect(r.entities).toEqual([{ id: 'a', concept: 'Component', home: 'a.todl' }, { id: 'b', concept: 'Component', home: undefined }])
        expect(r.truncated).toBeUndefined()
    })

    test('ModelQuery mode=entities caps at 500 and flags truncated', async () => {
        const ids = Array.from({ length: 501 }, (_, i) => `e${i}`)
        const r = await new ModelHarness(new FakeArchModel(ids)).Ask({ mode: ModelQueryMode.Entities })
        expect(r.entities).toHaveLength(500)
        expect(r.truncated).toBe(true)
    })

    test('ModelQuery mode=entity returns fields + refs for entityId', async () => {
        const r = await new ModelHarness().Ask({ mode: ModelQueryMode.Entity, entityId: 'a' })
        expect(r.entity).toEqual({ id: 'a', concept: 'Component', home: 'a.todl', fields: { name: 'Alpha' }, refs: { uses: ['b'] } })
    })

    test('ModelQuery mode=references returns incoming referrers + outgoing refs', async () => {
        const h = new ModelHarness()
        const r = await h.Ask({ mode: ModelQueryMode.References, entityId: 'b' })
        expect(r.references).toEqual({ incoming: ['a'], outgoing: {} })
    })

    test('ModelQuery mode=definition returns the home file', async () => {
        const r = await new ModelHarness().Ask({ mode: ModelQueryMode.Definition, entityId: 'a' })
        expect(r.definition).toEqual({ id: 'a', home: 'a.todl' })
    })

    test('ModelQuery with a missing or unknown entityId replies with an error', async () => {
        const r1 = await new ModelHarness().Ask({ mode: ModelQueryMode.Entity })
        expect(r1.error).toMatch(/entityId/)
        const r2 = await new ModelHarness().Ask({ mode: ModelQueryMode.Entity, entityId: 'zzz' })
        expect(r2.error).toMatch(/unknown entity/i)
    })

    test('ModelQuery on a non-architecture ref replies with a clean "not an architecture model" error', async () => {
        const r = await new ModelHarness(new FakeArchModel(), 'library').Ask({ mode: ModelQueryMode.Entities })
        expect(r.error).toMatch(/not an architecture model/i)
    })

    test('ModelQuery on an unresolvable ref replies with an error, no throw', async () => {
        const r = await new ModelHarness().Ask({ ref: '/nope' })
        expect(r.error).toMatch(/not open/i)
    })
})
