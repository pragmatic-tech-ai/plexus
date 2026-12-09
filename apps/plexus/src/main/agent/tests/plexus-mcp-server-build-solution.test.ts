import { describe, test, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, BUILD_SOLUTION_TOOL_NAME, type AgentEvent, type BuildSolutionEvent } from '../../../shared/agent-api.js'

class BuildFixture
{
    public readonly server: PlexusMcpServer
    public readonly events: AgentEvent[] = []

    constructor(buildTimeoutMs?: number)
    {
        this.server = new PlexusMcpServer(undefined, buildTimeoutMs)
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — build_solution', () => {
    test('requestBuildSolution emits a BuildSolution event, never asks approval, and resolves with the posted result', async () => {
        const f = new BuildFixture()
        const pending = f.server.requestBuildSolution('', { flavor: 'release' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as BuildSolutionEvent
        expect(evt.Kind).toBe(AgentEventKind.BuildSolution)
        expect(evt.Request.flavor).toBe('release')
        f.server.resolveBuildSolution({ id: evt.Request.id, ok: true, members: [] })
        expect(await pending).toEqual({ id: evt.Request.id, ok: true, members: [] })
    })

    test('with no sink resolves ok:false with an error', async () => {
        const res = await new PlexusMcpServer().requestBuildSolution('', {})
        expect(res.ok).toBe(false)
        expect(res.error).toBeDefined()
    })

    test('times out when the renderer never answers', async () => {
        const res = await new BuildFixture(20).server.requestBuildSolution('', {})
        expect(res.error).toMatch(/timed out/i)
    })

    test('close() drains a pending call', async () => {
        const f = new BuildFixture()
        const p = f.server.requestBuildSolution('', {})
        await f.server.close()
        expect((await p).error).toMatch(/closed/i)
    })

    test('resolveBuildSolution for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveBuildSolution({ id: 'nope', ok: false, members: [] })).not.toThrow()
    })
})

describe('PlexusMcpServer — build_solution registration', () => {
    let server: PlexusMcpServer | undefined
    let client: Client | undefined

    afterEach(async () => {
        await client?.close()
        await server?.close()
        server = undefined
        client = undefined
    })

    test('buildServer registers the build_solution tool with an optional flavor input', async () => {
        server = new PlexusMcpServer()
        await server.listen()
        client = new Client({ name: 'test-client', version: '1.0.0' })
        await client.connect(new StreamableHTTPClientTransport(new URL(server.Url)))
        const { tools } = await client.listTools()
        const build = tools.find((t) => t.name === BUILD_SOLUTION_TOOL_NAME)
        expect(build).toBeDefined()
        expect(build!.inputSchema.properties).toHaveProperty('flavor')
    })
})
