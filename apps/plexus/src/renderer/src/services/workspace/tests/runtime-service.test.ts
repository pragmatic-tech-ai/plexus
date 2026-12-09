import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { TargetSource, type TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import type { CypherQueryPageDto, GraphLoadedDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { RuntimeService } from '../runtime-service.js'
import { EnvironmentsApiKey } from '../../environments/environments-contents-source.js'
import type { EnvironmentContents, IEnvironmentsApi } from '../../../../../shared/environment-contents-api.js'
import {
    AgentEventKind, RuntimeMode,
    type RuntimeRequest, type RuntimeResult, type TaggedAgentEvent,
} from '../../../../../shared/agent-api.js'

class FakeEnvironments implements IEnvironmentsApi
{
    public Targets: TargetRef[] = []
    public CypherTexts: string[] = []
    public Contents_: EnvironmentContents = { Applications: [], Graphs: [{ Name: 'sales', PackageCount: 3 }] }
    public Loaded: GraphLoadedDto | null = { name: 'promoted', packages: [{ id: 'a', version: '1' }], promotedAt: 'secret-ish' }
    public Page: CypherQueryPageDto = { columns: ['n'], items: [[1], [2]], truncated: true, nextCursor: 'c2' }
    public Fail: Error | undefined

    public async Contents(target: TargetRef): Promise<EnvironmentContents>
    {
        this.Targets.push(target)
        if (this.Fail !== undefined) throw this.Fail
        return this.Contents_
    }

    public async Cypher(target: TargetRef, cypher: string): Promise<CypherQueryPageDto>
    {
        this.Targets.push(target)
        this.CypherTexts.push(cypher)
        if (this.Fail !== undefined) throw this.Fail
        return this.Page
    }

    public async LoadedGraph(target: TargetRef): Promise<GraphLoadedDto | null>
    {
        this.Targets.push(target)
        if (this.Fail !== undefined) throw this.Fail
        return this.Loaded
    }
}

class RuntimeHarness
{
    public readonly provider = new ServiceProvider()
    public readonly results: RuntimeResult[] = []
    public readonly env = new FakeEnvironments()
    private handler: ((m: TaggedAgentEvent) => void) | undefined

    constructor(registerEnvironments = true)
    {
        ;(globalThis as unknown as { api: unknown }).api = {
            agent: {
                onEvent: (h: (m: TaggedAgentEvent) => void) => { this.handler = h; return () => { this.handler = undefined } },
                runtimeResult: (r: RuntimeResult) => { this.results.push(r); return Promise.resolve() },
            },
        }
        if (registerEnvironments) this.provider.registerInstance(EnvironmentsApiKey, this.env)
    }

    public async Ask(req: Partial<RuntimeRequest> & { mode: RuntimeMode }): Promise<RuntimeResult>
    {
        new RuntimeService(this.provider)
        this.handler?.({ SessionId: '', Event: { Kind: AgentEventKind.Runtime, Request: { id: 'r1', environment: 'prod', source: TargetSource.Console, ...req } } })
        await new Promise((r) => setTimeout(r, 0))
        return this.results[0]!
    }
}

describe('RuntimeService', () => {
    beforeEach(() => { delete (globalThis as unknown as { api?: unknown }).api })
    afterEach(() => { delete (globalThis as unknown as { api?: unknown }).api })

    test('graphs returns the environment graph list', async () => {
        const h = new RuntimeHarness()
        expect(await h.Ask({ mode: RuntimeMode.Graphs })).toEqual({ id: 'r1', graphs: [{ name: 'sales', packageCount: 3 }] })
        expect(h.env.Targets[0]).toEqual({ Name: 'prod', Source: TargetSource.Console })
    })

    test('loaded returns the loaded graph without promotedAt', async () => {
        const h = new RuntimeHarness()
        expect(await h.Ask({ mode: RuntimeMode.Loaded })).toEqual({ id: 'r1', loaded: { name: 'promoted', packages: [{ id: 'a', version: '1' }] } })
    })

    test('loaded returns null when nothing is loaded', async () => {
        const h = new RuntimeHarness()
        h.env.Loaded = null
        expect(await h.Ask({ mode: RuntimeMode.Loaded })).toEqual({ id: 'r1', loaded: null })
    })

    test('query returns the first page only, with nextCursor', async () => {
        const h = new RuntimeHarness()
        const r = await h.Ask({ mode: RuntimeMode.Query, cypher: 'MATCH (n) RETURN n' })
        expect(r).toEqual({ id: 'r1', rows: { columns: ['n'], items: [[1], [2]], truncated: true, nextCursor: 'c2' } })
        expect(h.env.CypherTexts).toEqual(['MATCH (n) RETURN n'])
    })

    test('query without cypher replies an error and never reads', async () => {
        const h = new RuntimeHarness()
        const r = await h.Ask({ mode: RuntimeMode.Query })
        expect(r.error).toBeDefined()
        expect(h.env.CypherTexts).toEqual([])
    })

    test('a bad cypher / signed-out environment replies { error } (no throw)', async () => {
        const h = new RuntimeHarness()
        h.env.Fail = new Error('Sign in to read this environment.')
        expect(await h.Ask({ mode: RuntimeMode.Query, cypher: 'bad' })).toEqual({ id: 'r1', error: 'Sign in to read this environment.' })
    })

    test('an absent environments service replies a clean error (no throw)', async () => {
        const h = new RuntimeHarness(false)
        const r = await h.Ask({ mode: RuntimeMode.Graphs })
        expect(r.id).toBe('r1')
        expect(r.error).toMatch(/environments service is unavailable/i)
    })

    test('an unknown source replies an error', async () => {
        const h = new RuntimeHarness()
        const r = await h.Ask({ mode: RuntimeMode.Graphs, source: 'nope' })
        expect(r.error).toBeDefined()
        expect(h.env.Targets).toEqual([])
    })
})
