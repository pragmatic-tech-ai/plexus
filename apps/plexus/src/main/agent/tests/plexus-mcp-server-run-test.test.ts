import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, type AgentEvent, type RunTestEvent } from '../../../shared/agent-api.js'

class RunTestFixture
{
    public readonly server: PlexusMcpServer = new PlexusMcpServer(20)
    public readonly events: AgentEvent[] = []

    constructor()
    {
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — run_test', () => {
    test('requestRunTest emits a RunTest event and resolves with the posted result', async () => {
        const f = new RunTestFixture()
        const pending = f.server.requestRunTest('', { ref: './app', environment: 'dev' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as RunTestEvent
        expect(evt.Kind).toBe(AgentEventKind.RunTest)
        expect(evt.Request.ref).toBe('./app')
        f.server.resolveRunTest({ id: evt.Request.id, ran: true, status: 'applied' })
        expect(await pending).toEqual({ id: evt.Request.id, ran: true, status: 'applied' })
    })

    test('has no timeout: still pending after the (short) tool timeout elapses', async () => {
        const f = new RunTestFixture()
        let settled = false
        void f.server.requestRunTest('', { ref: './app', environment: 'dev' }).then(() => { settled = true })
        await new Promise((r) => setTimeout(r, 80))
        expect(settled).toBe(false)
        await f.server.close()
    })

    test('with no sink resolves cancelled', async () => {
        const res = await new PlexusMcpServer().requestRunTest('', { ref: './app', environment: 'dev' })
        expect(res.ran).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('close() drains a pending call as cancelled', async () => {
        const f = new RunTestFixture()
        const p = f.server.requestRunTest('', { ref: './app', environment: 'dev' })
        await f.server.close()
        const res = await p
        expect(res.ran).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('resolveRunTest for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveRunTest({ id: 'nope', ran: false })).not.toThrow()
    })
})
