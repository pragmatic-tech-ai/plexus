import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { MetaKind, Cardinality } from '@pragmatic-tech-ai/todl'
import { SolutionsInfoService } from '../solutions-info-service.js'
import { ArchitectureModelService } from '../../../modules/architecture-projects/services/architecture-model-service.js'
import { FakeSolutionManager } from '../../solution/tests/fake-solution-manager.js'
import { AccountErrorKind, TargetSource, TargetStatus, type AccountTargets, type TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import {
    AgentEventKind, SolutionsMode,
    type AgentEvent, type SolutionsRequest, type SolutionsResult, type TaggedAgentEvent,
} from '../../../../../shared/agent-api.js'

class FakeRepository
{
    public constructor(private readonly concepts: string[] = ['Component', 'Service']) {}
    public resolve(id: string): { namespace: string } | undefined
    {
        const dot = id.lastIndexOf('.')
        return dot < 0 ? undefined : { namespace: id.slice(0, dot) }
    }
    public nodesOfMetaKind(kind: MetaKind): string[] { return kind === MetaKind.Concept ? this.concepts : [] }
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
    public readonly listed: TargetRef[] = []
    public targetsReply: unknown = { Ok: true, Value: { Contribute: [], Publish: [], Develop: [] } satisfies AccountTargets }
    public listReply: unknown = { Ok: true, Value: ['S1', 'S2'] }
    private handler: ((m: TaggedAgentEvent) => void) | undefined

    constructor(projectType = 'architecture', concepts?: string[])
    {
        ;(globalThis as unknown as { api: unknown }).api = {
            agent: {
                onEvent: (h: (m: TaggedAgentEvent) => void) => { this.handler = h; return () => { this.handler = undefined } },
                solutionsResult: (r: SolutionsResult) => { this.results.push(r); return Promise.resolve() },
            },
            account: { Targets: () => Promise.resolve(this.targetsReply) },
            envSolutions: { ListSolutions: (t: TargetRef) => { this.listed.push(t); return Promise.resolve(this.listReply) } },
        }
        this.manager.AddResolved({ RootPath: '/p/a', Name: 'A', Type: projectType })
        this.manager.AddResolved({ RootPath: 'dev-environment://env1/b', Name: 'B', Type: projectType })
        this.manager.RegisterOn(this.provider)
        this.provider.registerInstance(ArchitectureModelService.Key,
            { modelFor: async () => ({ repository: () => new FakeRepository(concepts) }) } as unknown as ArchitectureModelService)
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

class DevTargets
{
    public static Of(...targets: Array<[string, TargetSource]>): unknown
    {
        const Develop = targets.map(([Name, Source]) => ({ Id: `${Source}:${Name}`, Name, Status: TargetStatus.Running, Source }))
        return { Ok: true, Value: { Contribute: [], Publish: [], Develop } }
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
        expect(r.active).toEqual({ name: 'fake-solution', folder: '/p/a', origin: 'local' })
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

    test('describe on a non-architecture (library) member returns a valid describe, no error', async () => {
        const r = await new SolutionsHarness('library').Ask({ mode: SolutionsMode.Describe, ref: '/p/a' })
        expect(r.error).toBeUndefined()
        expect(r.describe?.origin).toBe('local')
        expect(r.describe?.members).toHaveLength(2)
    })

    test('describe omits bindings when the manifest read fails', async () => {
        const h = new SolutionsHarness()
        h.manager.ActiveSolution!.Members.ToArray()[0]!.Storage = { ReadText: async () => { throw new Error('no manifest') } } as never
        const r = await h.Ask({ mode: SolutionsMode.Describe, ref: '/p/a' })
        expect(r.error).toBeUndefined()
        expect(r.describe?.metaModels).toBeUndefined()
        expect(r.describe?.libraries).toBeUndefined()
    })

    test('metamodel caps at 500 concepts and flags truncated', async () => {
        const ids = Array.from({ length: 501 }, (_, i) => `C${i}`)
        const r = await new SolutionsHarness('architecture', ids).Ask({ mode: SolutionsMode.Metamodel, ref: '/p/a' })
        expect(r.metamodel).toHaveLength(500)
        expect(r.truncated).toBe(true)
    })

    test('metamodel orders meta-model concepts ahead of prelude so the cap never drops them', async () => {
        const prelude = Array.from({ length: 600 }, (_, i) => `todl.P${i}`)
        const own = ['arch.Component', 'arch.Service']
        const r = await new SolutionsHarness('architecture', [...prelude, ...own]).Ask({ mode: SolutionsMode.Metamodel, ref: '/p/a' })
        expect(r.metamodel).toHaveLength(500)
        expect(r.truncated).toBe(true)
        expect(r.metamodel!.slice(0, 2).map((c) => c.id)).toEqual(own)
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

    test('environments returns the Develop target names', async () => {
        const h = new SolutionsHarness()
        h.targetsReply = DevTargets.Of(['dev1', TargetSource.Console], ['dev2', TargetSource.Platform])
        const r = await h.Ask({ mode: SolutionsMode.Environments })
        expect(r.environments).toEqual(['dev1', 'dev2'])
    })

    test('environments falls back to Contribute when Develop is absent', async () => {
        const h = new SolutionsHarness()
        h.targetsReply = { Ok: true, Value: { Contribute: [{ Id: 'c', Name: 'c1', Status: TargetStatus.Running, Source: TargetSource.Console }], Publish: [] } }
        const r = await h.Ask({ mode: SolutionsMode.Environments })
        expect(r.environments).toEqual(['c1'])
    })

    test('environments replies a clean error when signed out', async () => {
        const h = new SolutionsHarness()
        h.targetsReply = { Ok: false, Error: { Kind: AccountErrorKind.SignedOut } }
        const r = await h.Ask({ mode: SolutionsMode.Environments })
        expect(r.error).toMatch(/signed out/i)
        expect(r.environments).toBeUndefined()
    })

    test('list returns solution names for the given environment and source', async () => {
        const h = new SolutionsHarness()
        const r = await h.Ask({ mode: SolutionsMode.List, environment: 'dev1', source: 'platform' })
        expect(r.solutions).toEqual(['S1', 'S2'])
        expect(h.listed).toEqual([{ Name: 'dev1', Source: TargetSource.Platform }])
    })

    test('list defaults the source to the develop target with that name', async () => {
        const h = new SolutionsHarness()
        h.targetsReply = DevTargets.Of(['dev2', TargetSource.Platform])
        await h.Ask({ mode: SolutionsMode.List, environment: 'dev2' })
        expect(h.listed).toEqual([{ Name: 'dev2', Source: TargetSource.Platform }])
    })

    test('list defaults the source to console when the environment is unknown', async () => {
        const h = new SolutionsHarness()
        h.targetsReply = { Ok: false, Error: { Kind: AccountErrorKind.SignedOut } }
        await h.Ask({ mode: SolutionsMode.List, environment: 'x' })
        expect(h.listed).toEqual([{ Name: 'x', Source: TargetSource.Console }])
    })

    test('list without an environment replies with an error', async () => {
        const r = await new SolutionsHarness().Ask({ mode: SolutionsMode.List })
        expect(r.error).toMatch(/environment/)
    })

    test('list with an unknown source replies with an error', async () => {
        const h = new SolutionsHarness()
        const r = await h.Ask({ mode: SolutionsMode.List, environment: 'e', source: 'bogus' })
        expect(r.error).toMatch(/source/i)
        expect(h.listed).toEqual([])
    })

    test('list replies the relay sentence on a relay error', async () => {
        const h = new SolutionsHarness()
        h.listReply = { Ok: false, Error: { Message: 'Environment not reachable.' } }
        const r = await h.Ask({ mode: SolutionsMode.List, environment: 'e', source: 'console' })
        expect(r.error).toBe('Environment not reachable.')
        expect(r.solutions).toBeUndefined()
    })
})
