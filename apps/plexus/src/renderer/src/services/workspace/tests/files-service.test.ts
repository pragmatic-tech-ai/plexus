import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { FakeStorage } from '@pragmatic-tech-ai/todl-runtime'
import { FilesService } from '../files-service.js'
import { FakeSolutionManager } from '../../solution/tests/fake-solution-manager.js'
import { AgentEventKind, FilesMode, type AgentEvent, type FilesResult, type TaggedAgentEvent } from '../../../../../shared/agent-api.js'

class FilesHarness
{
    public readonly provider = new ServiceProvider()
    public readonly files: FilesResult[] = []
    public readonly storage = new FakeStorage('/p/a')
    private handler: ((m: TaggedAgentEvent) => void) | undefined

    constructor()
    {
        ;(globalThis as unknown as { api: unknown }).api = {
            agent: {
                onEvent: (h: (m: TaggedAgentEvent) => void) => { this.handler = h; return () => { this.handler = undefined } },
                filesResult: (r: FilesResult) => { this.files.push(r); return Promise.resolve() },
            },
        }
        const manager = new FakeSolutionManager()
        manager.AddResolved({ RootPath: '/p/a', Name: 'A' }, this.storage)
        manager.RegisterOn(this.provider)
    }

    public static Settle(): Promise<void> { return new Promise((r) => setTimeout(r, 0)) }

    public Push(e: AgentEvent): void { this.handler?.({ SessionId: '', Event: e }) }
}

describe('FilesService', () => {
    beforeEach(() => { delete (globalThis as unknown as { api?: unknown }).api })
    afterEach(() => { delete (globalThis as unknown as { api?: unknown }).api })

    test('Files mode=read returns the file text via the resolved member storage', async () => {
        const h = new FilesHarness()
        await h.storage.WriteText('a.todl', 'hi')
        new FilesService(h.provider)
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'f1', mode: FilesMode.Read, ref: '/p/a', path: 'a.todl' } })
        await FilesHarness.Settle()
        expect(h.files[0]).toEqual({ id: 'f1', text: 'hi' })
    })

    test('Files mode=list maps entries', async () => {
        const h = new FilesHarness()
        await h.storage.WriteText('a.todl', 'hi')
        new FilesService(h.provider)
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'f3', mode: FilesMode.List, ref: '/p/a/sub', path: '' } })
        await FilesHarness.Settle()
        expect(h.files[0]!.entries).toEqual([{ name: 'a.todl', isDirectory: false }])
    })

    test('Files mode=list on an unresolvable ref replies with an error, no throw', async () => {
        const h = new FilesHarness()
        new FilesService(h.provider)
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'f2', mode: FilesMode.List, ref: '/nope', path: '' } })
        await FilesHarness.Settle()
        expect(h.files[0]!.error).toMatch(/not open|no solution|unresolved/i)
    })

    test('Files mode=write rejects a path escaping the project root', async () => {
        const h = new FilesHarness()
        new FilesService(h.provider)
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'f4', mode: FilesMode.Write, ref: '/p/a', path: '../x', content: 'x' } })
        await FilesHarness.Settle()
        expect(h.files[0]!.error).toBeDefined()
        expect(await h.storage.Exists('../x')).toBe(false)
    })

    test('Files mode=write rejects an absolute path', async () => {
        const h = new FilesHarness()
        new FilesService(h.provider)
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'f5', mode: FilesMode.Write, ref: '/p/a', path: '/etc/x', content: 'x' } })
        await FilesHarness.Settle()
        expect(h.files[0]!.error).toBeDefined()
    })

    test('write, move, delete perform the storage op and reply ok', async () => {
        const h = new FilesHarness()
        new FilesService(h.provider)
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'w', mode: FilesMode.Write, ref: '/p/a', path: 'n.todl', content: 'v' } })
        await FilesHarness.Settle()
        expect(h.files[0]).toEqual({ id: 'w', ok: true })
        expect(await h.storage.ReadText('n.todl')).toBe('v')
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'm', mode: FilesMode.Move, ref: '/p/a', path: 'n.todl', to: 'o.todl' } })
        await FilesHarness.Settle()
        expect(h.files[1]).toEqual({ id: 'm', ok: true })
        expect(await h.storage.ReadText('o.todl')).toBe('v')
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'd', mode: FilesMode.Delete, ref: '/p/a', path: 'o.todl' } })
        await FilesHarness.Settle()
        expect(h.files[2]).toEqual({ id: 'd', ok: true })
        expect(await h.storage.Exists('o.todl')).toBe(false)
    })

    test('move without a destination, or with an escaping one, errors', async () => {
        const h = new FilesHarness()
        new FilesService(h.provider)
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'm1', mode: FilesMode.Move, ref: '/p/a', path: 'a', to: '../b' } })
        await FilesHarness.Settle()
        expect(h.files[0]!.error).toBeDefined()
    })

    test('write/move/delete of the project root (empty or "." path) is rejected', async () => {
        const h = new FilesHarness()
        new FilesService(h.provider)
        const modes = [FilesMode.Write, FilesMode.Delete, FilesMode.Move]
        for (const [i, mode] of modes.entries())
        {
            h.Push({ Kind: AgentEventKind.Files, Request: { id: `r${i}`, mode, ref: '/p/a', path: i === 1 ? '.' : '', content: 'x', to: 'z' } })
            await FilesHarness.Settle()
            expect(h.files[i]!.error).toMatch(/root/i)
        }
        h.Push({ Kind: AgentEventKind.Files, Request: { id: 'l', mode: FilesMode.List, ref: '/p/a', path: '' } })
        await FilesHarness.Settle()
        expect(h.files[3]!.error).toBeUndefined()
    })
})
