import { describe, it, expect, afterEach } from 'vitest'
import type { ICommand } from '@pragmatic-tech-ai/mural/runtime'
import { TargetSource } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import { CreateSolutionHandler } from '../create-solution-handler.js'
import type { ConfirmActionCard } from '../confirm-action-card.js'
import type { CreateSolutionRequest, CreateSolutionResult } from '../../../../../../shared/agent-api.js'

class Fixture
{
    public readonly created: unknown[] = []
    public readonly remote: Array<{ target: unknown; name: string }> = []
    public readonly replies: CreateSolutionResult[] = []
    public readonly released: string[] = []
    public card: ConfirmActionCard | undefined
    public localOutcome: unknown = { created: true, folder: '/p/acme', name: 'Acme', type: 'board' }
    public remoteThrows = false

    constructor()
    {
        (globalThis as unknown as { api: unknown }).api = {
            account: { Targets: () => Promise.resolve({ Ok: true, Value: { Contribute: [], Publish: [], Develop: [] } }) },
            envSolutions: { CreateSolution: (target: unknown, name: string) =>
            {
                this.remote.push({ target, name })
                if (this.remoteThrows) return Promise.reject(new Error('boom'))
                return Promise.resolve({ Ok: true, Value: { Name: name, Created: true } })
            } },
        }
    }

    public Handle(req: CreateSolutionRequest): void
    {
        const handler = new CreateSolutionHandler(
            { CreateProject: (d: unknown) => { this.created.push(d); return Promise.resolve(this.localOutcome) } } as never,
            { createSolutionResult: (r: CreateSolutionResult) => { this.replies.push(r); return Promise.resolve() } },
        )
        this.card = handler.Handle(req, {
            addPendingCard: () => {},
            releasePending: (id: string) => { this.released.push(id) },
        })
    }

    public async Press(which: 'AcceptCommand' | 'RejectCommand'): Promise<void>
    {
        (this.card![which] as ICommand).execute(undefined)
        await new Promise((r) => setTimeout(r, 0))
    }
}

describe('CreateSolutionHandler', () => {
    afterEach(() => { delete (globalThis as unknown as { api?: unknown }).api })

    it('local create: Accept calls CreateProject with the spec and replies created', async () => {
        const f = new Fixture()
        f.Handle({ id: 'c1', name: 'Acme', type: 'board', location: '/p', metaModels: [{ id: 'm', version: '1' }] })
        await f.Press('AcceptCommand')
        expect(f.created).toEqual([{ name: 'Acme', type: 'board', location: '/p', metaModels: [{ id: 'm', version: '1' }], libraries: undefined }])
        expect(f.remote).toEqual([])
        expect(f.replies).toEqual([{ id: 'c1', created: true, folder: '/p/acme', name: 'Acme' }])
        expect(f.released).toEqual(['c1'])
        expect(f.card!.IsDone).toBe(true)
    })

    it('local create: backend error is surfaced and the card completes', async () => {
        const f = new Fixture()
        f.localOutcome = { created: false, error: 'bad name' }
        f.Handle({ id: 'c1', name: '' })
        await f.Press('AcceptCommand')
        expect(f.replies[0]).toMatchObject({ id: 'c1', created: false, error: 'bad name' })
        expect(f.card!.ResultText).toBe('bad name')
        expect(f.released).toEqual(['c1'])
    })

    it('remote create: Accept calls envSolutions.CreateSolution(target, name), card warns of overwrite', async () => {
        const f = new Fixture()
        f.Handle({ id: 'c2', name: 'Acme', environment: 'dev' })
        expect(f.card!.Consequence.toLowerCase()).toContain('overwrit')
        await f.Press('AcceptCommand')
        expect(f.remote).toEqual([{ target: { Name: 'dev', Source: TargetSource.Console }, name: 'Acme' }])
        expect(f.created).toEqual([])
        expect(f.replies).toEqual([{ id: 'c2', created: true, name: 'Acme' }])
        expect(f.released).toEqual(['c2'])
    })

    it('remote create: a thrown error replies with the error and never leaves the card pending', async () => {
        const f = new Fixture()
        f.remoteThrows = true
        f.Handle({ id: 'c3', name: 'Acme', environment: 'dev' })
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'c3', created: false, error: 'boom' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['c3'])
    })

    it('Reject replies cancelled and runs no create', async () => {
        const f = new Fixture()
        f.Handle({ id: 'c4', name: 'Acme', environment: 'dev' })
        await f.Press('RejectCommand')
        expect(f.replies).toEqual([{ id: 'c4', created: false, cancelled: true }])
        expect(f.created).toEqual([]); expect(f.remote).toEqual([])
        expect(f.card!.IsRejected).toBe(true)
        expect(f.released).toEqual(['c4'])
    })
})
