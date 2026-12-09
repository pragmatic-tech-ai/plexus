import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, type AgentEvent, type ContributeGraphEvent } from '../../../shared/agent-api.js'

class ContributeFixture
{
    public readonly server: PlexusMcpServer = new PlexusMcpServer(20)
    public readonly events: AgentEvent[] = []

    constructor()
    {
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — contribute_graph', () => {
    test('requestContributeGraph emits a ContributeGraph event and resolves with the posted result', async () => {
        const f = new ContributeFixture()
        const pending = f.server.requestContributeGraph('', { graphName: 'g', environment: 'dev' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as ContributeGraphEvent
        expect(evt.Kind).toBe(AgentEventKind.ContributeGraph)
        expect(evt.Request.graphName).toBe('g')
        f.server.resolveContributeGraph({ id: evt.Request.id, contributed: true })
        expect(await pending).toEqual({ id: evt.Request.id, contributed: true })
    })

    test('has no timeout: still pending after the (short) tool timeout elapses', async () => {
        const f = new ContributeFixture()
        let settled = false
        void f.server.requestContributeGraph('', { graphName: 'g', environment: 'dev' }).then(() => { settled = true })
        await new Promise((r) => setTimeout(r, 80))
        expect(settled).toBe(false)
        await f.server.close()
    })

    test('with no sink resolves cancelled', async () => {
        const res = await new PlexusMcpServer().requestContributeGraph('', { graphName: 'g', environment: 'dev' })
        expect(res.contributed).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('close() drains a pending call as cancelled', async () => {
        const f = new ContributeFixture()
        const p = f.server.requestContributeGraph('', { graphName: 'g', environment: 'dev' })
        await f.server.close()
        const res = await p
        expect(res.contributed).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('resolveContributeGraph for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveContributeGraph({ id: 'nope', contributed: false })).not.toThrow()
    })
})
