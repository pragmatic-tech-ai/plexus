import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { MetaKind, Cardinality } from '@pragmatic-tech-ai/todl'
import { SolutionsInfoService } from '../solutions-info-service.js'
import { ArchitectureModelService } from '../../../modules/architecture-projects/services/architecture-model-service.js'
import { FakeSolutionManager } from '../../solution/tests/fake-solution-manager.js'
import {
    AgentEventKind, SolutionsMode,
    type AgentEvent, type SolutionsRequest, type SolutionsResult, type TaggedAgentEvent,
} from '../../../../../shared/agent-api.js'

class FakeRepository
{
    public nodesOfMetaKind(kind: MetaKind): string[] { return kind === MetaKind.Concept ? ['Component', 'Service'] : [] }
    public effectiveSchema(concept: string): unknown
    {
        return concept === 'Component'
            ? {
                concept, extends: null,
                fields: [{ name: 'label', type: 'string', cardinality: Cardinality.One, declaredBy: concept }],
                relationships: [{ name: 'uses', targets: ['Service'], cardinality: Cardinality.Many, inverse: null, declaredBy: concept }],
            }
            : { concept, extends: null, fields: [], relationships: [] }
    }
}

class SolutionsHarness
{
    public readonly provider = new ServiceProvider()
    public readonly results: SolutionsResult[] = []
    public readonly manager = new FakeSolutionManager()
    private handler: ((m: TaggedAgentEvent) => void) | undefined

    constructor(projectType = 'architecture')
    {
        ;(globalThis as unknown as { api: unknown }).api = {
            agent: {
                onEvent: (h: (m: TaggedAgentEvent) => void) => { this.handler = h; return () => { this.handler = undefined } },
                solutionsResult: (r: SolutionsResult) => { this.results.push(r); return Promise.resolve() },
            },
        }
        this.manager.AddResolved({ RootPath: '/p/a', Name: 'A', Type: projectType })
        this.manager.AddResolved({ RootPath: 'dev-environment://env1/b', Name: 'B', Type: projectType })
        this.manager.RegisterOn(this.provider)
        this.provider.registerInstance(ArchitectureModelService.Key,
            { modelFor: async () => ({ repository: () => new FakeRepository() }) } as unknown as ArchitectureModelService)
    }

    public static Settle(): Promise<void> { return new Promise((r) => setTimeout(r, 0)) }

    public async Ask(req: Partial<SolutionsRequest>): Promise<SolutionsResult>
    {
        new SolutionsInfoService(this.provider)
        const event: AgentEvent = { Kind: AgentEventKind.Solutions, Request: { id: 's1', mode: SolutionsMode.Open, ...req } }
        this.handler?.({ SessionId: '', Event: event })
        await SolutionsHarness.Settle()
        return this.results[0]!
    }
}

describe('SolutionsInfoService', () => {
    beforeEach(() => { delete (globalThis as unknown as { api?: unknown }).api })
    afterEach(() => { delete (globalThis as unknown as { api?: unknown }).api })

    test('open lists each resolved member with its origin', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Open })
        expect(r.open).toEqual([
            { name: 'A', folder: '/p/a', origin: 'local' },
            { name: 'B', folder: 'dev-environment://env1/b', origin: 'dev-environment' },
        ])
    })

    test('active returns the active solution summary', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Active })
        expect(r.active).toEqual({ name: 'fake-solution', folder: '', origin: 'local' })
    })

    test('active is null when no solution is active', async () => {
        const h = new SolutionsHarness()
        h.manager.ActiveSolution = undefined
        const r = await h.Ask({ mode: SolutionsMode.Active })
        expect(r.active).toBeNull()
    })

    test('describe returns name, origin and members for a resolved ref', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Describe, ref: '/p/a' })
        expect(r.describe?.name).toBe('A')
        expect(r.describe?.origin).toBe('local')
        expect(r.describe?.members).toEqual([{ name: 'A', folder: '/p/a' }, { name: 'B', folder: 'dev-environment://env1/b' }])
    })

    test('describe reports a dev-environment origin', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Describe, ref: 'dev-environment://env1/b' })
        expect(r.describe?.origin).toBe('dev-environment')
    })

    test('describe reads metaModels/libraries bindings from the project manifest', async () => {
        const h = new SolutionsHarness()
        const storage = { ReadText: async () => JSON.stringify({ type: 'architecture', name: 'A', metaModels: [{ id: 'mm', version: '1.0.0' }], libraries: [{ id: 'lib', version: '2.0.0' }] }) }
        h.manager.ActiveSolution!.Members.ToArray()[0]!.Storage = storage as never
        const r = await h.Ask({ mode: SolutionsMode.Describe, ref: '/p/a' })
        expect(r.describe?.metaModels).toEqual(['mm@1.0.0'])
        expect(r.describe?.libraries).toEqual(['lib@2.0.0'])
    })

    test('describe on an unresolvable ref replies with an error', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Describe, ref: '/nope' })
        expect(r.error).toMatch(/not open/i)
    })

    test('describe without a ref replies with an error', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Describe })
        expect(r.error).toMatch(/ref/)
    })

    test('metamodel lists concepts with fields and relationships', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Metamodel, ref: '/p/a' })
        expect(r.metamodel).toEqual([
            {
                id: 'Component',
                fields: [{ name: 'label', type: 'string', cardinality: String(Cardinality.One) }],
                relationships: [{ name: 'uses', targets: ['Service'], cardinality: String(Cardinality.Many) }],
            },
            { id: 'Service', fields: [], relationships: [] },
        ])
    })

    test('metamodel on a non-architecture ref replies with a clean error', async () => {
        const r = await new SolutionsHarness('library').Ask({ mode: SolutionsMode.Metamodel, ref: '/p/a' })
        expect(r.error).toMatch(/not an architecture model/i)
    })

    test('environment-discovery modes reply not implemented, no hang', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.Environments })
        expect(r.error).toMatch(/not implemented/i)
    })
})
