import { describe, test, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import {
    AgentEventKind, FilesMode, FILES_TOOL_NAME, ToolApprovalDecision,
    type AgentEvent, type FilesEvent, type FilesRequest, type FilesResult, type ToolApprovalEvent,
} from '../../../shared/agent-api.js'

class FilesFixture
{
    public readonly server: PlexusMcpServer
    public readonly events: AgentEvent[] = []

    constructor(timeoutMs?: number)
    {
        this.server = new PlexusMcpServer(timeoutMs)
        this.server.setSink((t) => this.events.push(t.Event))
    }

    public Request(req: Partial<FilesRequest>): Promise<FilesResult>
    {
        return this.server.requestFiles('', { ref: '/p/a', path: 'a.todl', ...req } as Omit<FilesRequest, 'id'>)
    }

    public Of<T extends AgentEvent>(kind: AgentEventKind): T | undefined
    {
        return this.events.find((e) => e.Kind === kind) as T | undefined
    }
}

describe('PlexusMcpServer — files', () => {
    test('requestFiles read emits a Files event and resolves with the posted result', async () => {
        const f = new FilesFixture()
        const pending = f.Request({ mode: FilesMode.Read })
        expect(f.events.length).toBe(1)
        const evt = f.Of<FilesEvent>(AgentEventKind.Files)!
        expect(evt.Request.mode).toBe(FilesMode.Read)
        expect(evt.Request.path).toBe('a.todl')
        f.server.resolveFiles({ id: evt.Request.id, text: 'hi' })
        expect(await pending).toEqual({ id: evt.Request.id, text: 'hi' })
    })

    test('requestFiles write asks approval first; denial yields an error result without emitting Files', async () => {
        const f = new FilesFixture()
        const p = f.Request({ mode: FilesMode.Write, content: 'x' })
        const appr = f.Of<ToolApprovalEvent>(AgentEventKind.ToolApproval)
        expect(appr).toBeDefined()
        f.server.resolveApproval({ id: appr!.Request.id, decision: ToolApprovalDecision.Deny })
        expect((await p).error).toMatch(/denied/i)
        expect(f.Of(AgentEventKind.Files)).toBeUndefined()
    })

    test('requestFiles write, once approved, emits Files and resolves', async () => {
        const f = new FilesFixture()
        const p = f.Request({ mode: FilesMode.Delete })
        const appr = f.Of<ToolApprovalEvent>(AgentEventKind.ToolApproval)!
        f.server.resolveApproval({ id: appr.Request.id, decision: ToolApprovalDecision.AllowOnce })
        await new Promise((r) => setTimeout(r, 0))
        const evt = f.Of<FilesEvent>(AgentEventKind.Files)!
        expect(evt.Request.mode).toBe(FilesMode.Delete)
        f.server.resolveFiles({ id: evt.Request.id, ok: true })
        expect((await p).ok).toBe(true)
    })

    test('requestFiles read never asks approval', async () => {
        const f = new FilesFixture()
        void f.Request({ mode: FilesMode.List, path: '' })
        expect(f.Of(AgentEventKind.ToolApproval)).toBeUndefined()
        expect(f.Of(AgentEventKind.Files)).toBeDefined()
    })

    test('requestFiles with no sink resolves with an error', async () =>
    {
        const server = new PlexusMcpServer()
        const res = await server.requestFiles('', { mode: FilesMode.Read, ref: '/p/a', path: 'a' })
        expect(res.error).toBeDefined()
    })

    test('requestFiles times out when the renderer never answers', async () =>
    {
        const f = new FilesFixture(20)
        const res = await f.Request({ mode: FilesMode.Read })
        expect(res.error).toMatch(/timed out/i)
    })

    test('close() drains a pending files call', async () =>
    {
        const f = new FilesFixture()
        const p = f.Request({ mode: FilesMode.Read })
        await f.server.close()
        expect((await p).error).toMatch(/closed/i)
    })
})

class FilesProtocolFixture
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

describe('PlexusMcpServer — files over the MCP protocol', () => {
    const fixture = new FilesProtocolFixture()
    afterEach(async () => { await fixture.Close() })

    test('a real client files call with no sink wired returns the error payload (no hang)', async () => {
        const client = await fixture.Connect()
        const result = await client.callTool({
            name: FILES_TOOL_NAME, arguments: { mode: FilesMode.Read, ref: '/p/a', path: 'a.todl' },
        })
        const text = (result.content as Array<{ type: string; text: string }>)[0]!.text
        const payload = JSON.parse(text) as FilesResult
        expect(typeof payload.id).toBe('string')
        expect((payload.error ?? '').length).toBeGreaterThan(0)
        expect(payload.text).toBeUndefined()
    })
})
