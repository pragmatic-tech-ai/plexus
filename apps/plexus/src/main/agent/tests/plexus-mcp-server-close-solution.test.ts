import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, type AgentEvent, type CloseSolutionEvent } from '../../../shared/agent-api.js'

class CloseFixture
{
    public readonly server: PlexusMcpServer
    public readonly events: AgentEvent[] = []

    constructor(timeoutMs?: number)
    {
        this.server = new PlexusMcpServer(timeoutMs)
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — close_solution', () => {
    test('requestCloseSolution emits a CloseSolution event, never asks approval, and resolves with the posted result', async () => {
        const f = new CloseFixture()
        const pending = f.server.requestCloseSolution('', { ref: '/p/a' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as CloseSolutionEvent
        expect(evt.Kind).toBe(AgentEventKind.CloseSolution)
        expect(evt.Request.ref).toBe('/p/a')
        f.server.resolveCloseSolution({ id: evt.Request.id, closed: true })
        expect(await pending).toEqual({ id: evt.Request.id, closed: true })
    })

    test('with no sink resolves closed:false with an error', async () => {
        const res = await new PlexusMcpServer().requestCloseSolution('', {})
        expect(res.closed).toBe(false)
        expect(res.error).toBeDefined()
    })

    test('times out when the renderer never answers', async () => {
        const res = await new CloseFixture(20).server.requestCloseSolution('', {})
        expect(res.error).toMatch(/timed out/i)
    })

    test('close() drains a pending call', async () => {
        const f = new CloseFixture()
        const p = f.server.requestCloseSolution('', {})
        await f.server.close()
        expect((await p).error).toMatch(/closed/i)
    })

    test('resolveCloseSolution for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveCloseSolution({ id: 'nope', closed: false })).not.toThrow()
    })
})
