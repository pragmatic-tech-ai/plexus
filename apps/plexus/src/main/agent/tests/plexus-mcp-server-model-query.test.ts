import { describe, test, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import {
    AgentEventKind, ModelQueryMode, MODEL_TOOL_NAME,
    type AgentEvent, type ModelQueryEvent, type ModelQueryRequest, type ModelQueryResult,
} from '../../../shared/agent-api.js'

class ModelQueryFixture
{
    public readonly server: PlexusMcpServer
    public readonly events: AgentEvent[] = []

    constructor(timeoutMs?: number)
    {
        this.server = new PlexusMcpServer(timeoutMs)
        this.server.setSink((t) => this.events.push(t.Event))
    }

    public Request(req: Partial<ModelQueryRequest> = {}): Promise<ModelQueryResult>
    {
        return this.server.requestModelQuery('', { mode: ModelQueryMode.Entities, ref: '/p/a', ...req })
    }
}

describe('PlexusMcpServer — model query', () => {
    test('requestModelQuery emits a ModelQuery event, never asks approval, and resolves with the posted result', async () => {
        const f = new ModelQueryFixture()
        const pending = f.Request({ mode: ModelQueryMode.Entity, entityId: 'a' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as ModelQueryEvent
        expect(evt.Kind).toBe(AgentEventKind.ModelQuery)
        expect(evt.Request.mode).toBe(ModelQueryMode.Entity)
        expect(evt.Request.entityId).toBe('a')
        f.server.resolveModelQuery({ id: evt.Request.id, definition: { id: 'a', home: 'a.todl' } })
        expect(await pending).toEqual({ id: evt.Request.id, definition: { id: 'a', home: 'a.todl' } })
    })

    test('requestModelQuery with no sink resolves with an error', async () => {
        const res = await new PlexusMcpServer().requestModelQuery('', { mode: ModelQueryMode.Entities, ref: '/p/a' })
        expect(res.error).toBeDefined()
    })

    test('requestModelQuery times out when the renderer never answers', async () => {
        const res = await new ModelQueryFixture(20).Request()
        expect(res.error).toMatch(/timed out/i)
    })

    test('close() drains a pending model query', async () => {
        const f = new ModelQueryFixture()
        const p = f.Request()
        await f.server.close()
        expect((await p).error).toMatch(/closed/i)
    })

    test('resolveModelQuery for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveModelQuery({ id: 'nope' })).not.toThrow()
    })
})

class ModelProtocolFixture
{
    public server: PlexusMcpServer | undefined
    public client: Client | undefined

    public async Connect(): Promise<Client>
    {
        this.server = new PlexusMcpServer()
        await this.server.listen()
        this.client = new Client({ name: 'test-client', version: '1.0.0' })
        await this.client.connect(new StreamableHTTPClientTransport(new URL(this.server.Url)))
        return this.client
    }

    public async Close(): Promise<void>
    {
        await this.client?.close()
        await this.server?.close()
        this.client = undefined
        this.server = undefined
    }
}

describe('PlexusMcpServer — model over the MCP protocol', () => {
    const fixture = new ModelProtocolFixture()
    afterEach(async () => { await fixture.Close() })

    test('a real client model call with no sink wired returns the error payload (no hang)', async () => {
        const client = await fixture.Connect()
        const result = await client.callTool({ name: MODEL_TOOL_NAME, arguments: { mode: ModelQueryMode.Entities, ref: '/p/a' } })
        const payload = JSON.parse((result.content as Array<{ type: string; text: string }>)[0]!.text) as ModelQueryResult
        expect(typeof payload.id).toBe('string')
        expect((payload.error ?? '').length).toBeGreaterThan(0)
    })
})
