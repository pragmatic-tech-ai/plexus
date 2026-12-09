import { describe, test, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import {
    AgentEventKind, SolutionsMode, SOLUTIONS_TOOL_NAME,
    type AgentEvent, type SolutionsEvent, type SolutionsRequest, type SolutionsResult,
} from '../../../shared/agent-api.js'

class SolutionsFixture
{
    public readonly server: PlexusMcpServer
    public readonly events: AgentEvent[] = []

    constructor(timeoutMs?: number)
    {
        this.server = new PlexusMcpServer(timeoutMs)
        this.server.setSink((t) => this.events.push(t.Event))
    }

    public Request(req: Partial<SolutionsRequest> = {}): Promise<SolutionsResult>
    {
        return this.server.requestSolutions('', { mode: SolutionsMode.Describe, ref: '/p/a', ...req })
    }
}

describe('PlexusMcpServer — solutions query', () => {
    test('requestSolutions emits a Solutions event, never asks approval, and resolves with the posted result', async () => {
        const f = new SolutionsFixture()
        const pending = f.Request({ mode: SolutionsMode.Describe, ref: '/p/a' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as SolutionsEvent
        expect(evt.Kind).toBe(AgentEventKind.Solutions)
        expect(evt.Request.mode).toBe(SolutionsMode.Describe)
        expect(evt.Request.ref).toBe('/p/a')
        f.server.resolveSolutions({ id: evt.Request.id, active: null })
        expect(await pending).toEqual({ id: evt.Request.id, active: null })
    })

    test('requestSolutions with no sink resolves with an error', async () => {
        const res = await new PlexusMcpServer().requestSolutions('', { mode: SolutionsMode.Describe, ref: '/p/a' })
        expect(res.error).toBeDefined()
    })

    test('requestSolutions times out when the renderer never answers', async () => {
        const res = await new SolutionsFixture(20).Request()
        expect(res.error).toMatch(/timed out/i)
    })

    test('close() drains a pending solutions query', async () => {
        const f = new SolutionsFixture()
        const p = f.Request()
        await f.server.close()
        expect((await p).error).toMatch(/closed/i)
    })

    test('resolveSolutions for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveSolutions({ id: 'nope' })).not.toThrow()
    })
})

class SolutionsProtocolFixture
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

describe('PlexusMcpServer — solutions over the MCP protocol', () => {
    const fixture = new SolutionsProtocolFixture()
    afterEach(async () => { await fixture.Close() })

    test('a real client solutions call with no sink wired returns the error payload (no hang)', async () => {
        const client = await fixture.Connect()
        const result = await client.callTool({ name: SOLUTIONS_TOOL_NAME, arguments: { mode: SolutionsMode.Describe, ref: '/p/a' } })
        const payload = JSON.parse((result.content as Array<{ type: string; text: string }>)[0]!.text) as SolutionsResult
        expect(typeof payload.id).toBe('string')
        expect((payload.error ?? '').length).toBeGreaterThan(0)
    })
})
