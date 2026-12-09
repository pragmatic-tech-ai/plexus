import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import { AgentEventKind, RuntimeMode, type AgentEvent, type RuntimeEvent } from '../../../shared/agent-api.js'

class RuntimeFixture
{
    public readonly server: PlexusMcpServer
    public readonly events: AgentEvent[] = []

    constructor(timeoutMs?: number)
    {
        this.server = new PlexusMcpServer(timeoutMs)
        this.server.setSink((t) => this.events.push(t.Event))
    }
}

describe('PlexusMcpServer — runtime', () => {
    test('requestRuntime emits a Runtime event and resolves with the posted result', async () => {
        const f = new RuntimeFixture()
        const pending = f.server.requestRuntime('', { mode: RuntimeMode.Query, environment: 'prod', cypher: 'MATCH (n) RETURN n' })
        expect(f.events.length).toBe(1)
        const evt = f.events[0] as RuntimeEvent
        expect(evt.Kind).toBe(AgentEventKind.Runtime)
        expect(evt.Request.mode).toBe(RuntimeMode.Query)
        expect(evt.Request.environment).toBe('prod')
        f.server.resolveRuntime({ id: evt.Request.id, graphs: [] })
        expect(await pending).toEqual({ id: evt.Request.id, graphs: [] })
    })

    test('with no sink resolves with an error', async () => {
        const res = await new PlexusMcpServer().requestRuntime('', { mode: RuntimeMode.Graphs, environment: 'prod' })
        expect(res.error).toBeDefined()
    })

    test('times out when the renderer never answers', async () => {
        const res = await new RuntimeFixture(20).server.requestRuntime('', { mode: RuntimeMode.Graphs, environment: 'prod' })
        expect(res.error).toMatch(/timed out/i)
    })

    test('close() drains a pending call', async () => {
        const f = new RuntimeFixture()
        const p = f.server.requestRuntime('', { mode: RuntimeMode.Graphs, environment: 'prod' })
        await f.server.close()
        expect((await p).error).toMatch(/closed/i)
    })

    test('resolveRuntime for a stale id is a no-op', () => {
        expect(() => new PlexusMcpServer().resolveRuntime({ id: 'nope' })).not.toThrow()
    })
})
