import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, type AgentEvent, type CreateSolutionEvent } from '../../../shared/agent-api.js'

class CreateFixture
{
    public readonly server: PlexusMcpServer = new PlexusMcpServer(20)
    public readonly events: AgentEvent[] = []

    constructor()
    {
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — create_solution', () => {
    test('requestCreateSolution emits a CreateSolution event and resolves with the posted result', async () => {
        const f = new CreateFixture()
        const pending = f.server.requestCreateSolution('', { name: 'Acme', environment: 'dev' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as CreateSolutionEvent
        expect(evt.Kind).toBe(AgentEventKind.CreateSolution)
        expect(evt.Request.name).toBe('Acme')
        expect(evt.Request.environment).toBe('dev')
        f.server.resolveCreateSolution({ id: evt.Request.id, created: true, name: 'Acme' })
        expect(await pending).toEqual({ id: evt.Request.id, created: true, name: 'Acme' })
    })

    test('has no timeout: still pending after the (short) tool timeout elapses', async () => {
        const f = new CreateFixture()
        let settled = false
        void f.server.requestCreateSolution('', { name: 'A' }).then(() => { settled = true })
        await new Promise((r) => setTimeout(r, 80))
        expect(settled).toBe(false)
        await f.server.close()
    })

    test('with no sink resolves cancelled', async () => {
        const res = await new PlexusMcpServer().requestCreateSolution('', { name: 'A' })
        expect(res.created).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('close() drains a pending call as cancelled', async () => {
        const f = new CreateFixture()
        const p = f.server.requestCreateSolution('', { name: 'A' })
        await f.server.close()
        const res = await p
        expect(res.created).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('resolveCreateSolution for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveCreateSolution({ id: 'nope', created: false })).not.toThrow()
    })
})
