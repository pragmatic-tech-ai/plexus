import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, type AgentEvent, type DeployApplicationEvent } from '../../../shared/agent-api.js'

class DeployFixture
{
    public readonly server: PlexusMcpServer = new PlexusMcpServer(20)
    public readonly events: AgentEvent[] = []

    constructor()
    {
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — deploy_application', () => {
    test('requestDeployApplication emits a DeployApplication event and resolves with the posted result', async () => {
        const f = new DeployFixture()
        const pending = f.server.requestDeployApplication('', { ref: './app', environment: 'dev' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as DeployApplicationEvent
        expect(evt.Kind).toBe(AgentEventKind.DeployApplication)
        expect(evt.Request.ref).toBe('./app')
        f.server.resolveDeployApplication({ id: evt.Request.id, deployed: true, status: 'applied' })
        expect(await pending).toEqual({ id: evt.Request.id, deployed: true, status: 'applied' })
    })

    test('has no timeout: still pending after the (short) tool timeout elapses', async () => {
        const f = new DeployFixture()
        let settled = false
        void f.server.requestDeployApplication('', { ref: './app', environment: 'dev' }).then(() => { settled = true })
        await new Promise((r) => setTimeout(r, 80))
        expect(settled).toBe(false)
        await f.server.close()
    })

    test('with no sink resolves cancelled', async () => {
        const res = await new PlexusMcpServer().requestDeployApplication('', { ref: './app', environment: 'dev' })
        expect(res.deployed).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('close() drains a pending call as cancelled', async () => {
        const f = new DeployFixture()
        const p = f.server.requestDeployApplication('', { ref: './app', environment: 'dev' })
        await f.server.close()
        const res = await p
        expect(res.deployed).toBe(false)
        expect(res.cancelled).toBe(true)
    })

    test('resolveDeployApplication for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveDeployApplication({ id: 'nope', deployed: false })).not.toThrow()
    })
})
