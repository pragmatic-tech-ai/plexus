import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { SolutionCloseService } from '../solution-close-service.js'
import { FakeSolutionManager } from '../../solution/tests/fake-solution-manager.js'
import {
    AgentEventKind,
    type AgentEvent, type CloseSolutionRequest, type CloseSolutionResult, type TaggedAgentEvent,
} from '../../../../../shared/agent-api.js'

class ClosableManager extends FakeSolutionManager
{
    public closeCalls = 0
    public async CloseSolution(): Promise<void> { this.closeCalls += 1; this.ActiveSolution = undefined }
}

class CloseHarness
{
    public readonly provider = new ServiceProvider()
    public readonly results: CloseSolutionResult[] = []
    public readonly manager = new ClosableManager()
    private handler: ((m: TaggedAgentEvent) => void) | undefined

    constructor(open = true)
    {
        ;(globalThis as unknown as { api: unknown }).api = {
            agent: {
                onEvent: (h: (m: TaggedAgentEvent) => void) => { this.handler = h; return () => { this.handler = undefined } },
                closeSolutionResult: (r: CloseSolutionResult) => { this.results.push(r); return Promise.resolve() },
            },
        }
        if (open) this.manager.AddResolved({ RootPath: '/p/a', Name: 'A' })
        else this.manager.ActiveSolution = undefined
        this.manager.RegisterOn(this.provider)
    }

    public async Ask(req: Partial<CloseSolutionRequest> = {}): Promise<CloseSolutionResult>
    {
        new SolutionCloseService(this.provider)
        const event: AgentEvent = { Kind: AgentEventKind.CloseSolution, Request: { id: 'c1', ...req } }
        this.handler?.({ SessionId: '', Event: event })
        await new Promise((r) => setTimeout(r, 0))
        return this.results[0]!
    }
}

describe('SolutionCloseService', () => {
    beforeEach(() => { delete (globalThis as unknown as { api?: unknown }).api })
    afterEach(() => { delete (globalThis as unknown as { api?: unknown }).api })

    test('CloseSolution closes the active solution and replies closed:true', async () => {
        const h = new CloseHarness()
        expect(await h.Ask()).toEqual({ id: 'c1', closed: true })
        expect(h.manager.closeCalls).toBe(1)
    })

    test('CloseSolution with a ref inside the active solution closes it', async () => {
        const h = new CloseHarness()
        expect(await h.Ask({ ref: '/p/a' })).toEqual({ id: 'c1', closed: true })
        expect(h.manager.closeCalls).toBe(1)
    })

    test('CloseSolution with nothing open replies closed:false with a clean message (no throw)', async () => {
        const h = new CloseHarness(false)
        const r = await h.Ask()
        expect(r.closed).toBe(false)
        expect(r.error).toBeDefined()
        expect(h.manager.closeCalls).toBe(0)
    })

    test('CloseSolution with a ref not matching the active solution replies an error', async () => {
        const h = new CloseHarness()
        const r = await h.Ask({ ref: '/other' })
        expect(r.closed).toBe(false)
        expect(r.error).toBeDefined()
        expect(h.manager.closeCalls).toBe(0)
    })

    test('a throwing CloseSolution replies closed:false with the message', async () => {
        const h = new CloseHarness()
        h.manager.CloseSolution = () => Promise.reject(new Error('boom'))
        expect(await h.Ask()).toEqual({ id: 'c1', closed: false, error: 'boom' })
    })
})
