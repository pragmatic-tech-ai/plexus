import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, type AgentEvent, type OpenSolutionEvent } from '../../../shared/agent-api.js'

class OpenFixture
{
    public readonly server: PlexusMcpServer = new PlexusMcpServer(20)
    public readonly events: AgentEvent[] = []

    constructor()
    {
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — open_solution', () => {
    test('requestOpenSolution emits an OpenSolution event and resolves with the posted result', async () => {
        const f = new OpenFixture()
        const pending = f.server.requestOpenSolution('', { ref: '/p/acme' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as OpenSolutionEvent
        expect(evt.Kind).toBe(AgentEventKind.OpenSolution)
        expect(evt.Request.ref).toBe('/p/acme')
        f.server.resolveOpenSolution({ id: evt.Request.id, opened: true })
        expect(await pending).toEqual({ id: evt.Request.id, opened: true })
    })

    test('has no timeout: still pending after the (short) tool timeout elapses', async () => {
        const f = new OpenFixture()
        let settled = false
        void f.server.requestOpenSolution('', { ref: 'r' }).then(() => { settled = true })
        await new Promise((r) => setTimeout(r, 80))
        expect(settled).toBe(false)
        await f.server.close()
    })

    test('with no sink resolves cancelled', async () => {
        const res = await new PlexusMcpServer().requestOpenSolution('', { ref: 'r' })
        expect(res.opened).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('close() drains a pending call as cancelled', async () => {
        const f = new OpenFixture()
        const p = f.server.requestOpenSolution('', { ref: 'r' })
        await f.server.close()
        const res = await p
        expect(res.opened).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('resolveOpenSolution for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveOpenSolution({ id: 'nope', opened: false })).not.toThrow()
    })
})
