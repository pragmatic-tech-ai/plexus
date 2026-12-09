import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, type AgentEvent, type BuildSolutionEvent } from '../../../shared/agent-api.js'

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
