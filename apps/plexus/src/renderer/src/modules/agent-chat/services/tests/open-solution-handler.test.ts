import { describe, it, expect } from 'vitest'
import type { ICommand } from '@pragmatic-tech-ai/mural/runtime'
import { OpenSolutionHandler } from '../open-solution-handler.js'
import type { ConfirmActionCard } from '../confirm-action-card.js'
import type { OpenSolutionRequest, OpenSolutionResult } from '../../../../../../shared/agent-api.js'

class Fixture
{
    public readonly opened: string[] = []
    public readonly replies: OpenSolutionResult[] = []
    public readonly released: string[] = []
    public card: ConfirmActionCard | undefined
    public outcome: { opened: boolean; error?: string } = { opened: true }
    public openThrows = false
    public replyRejects = false

    public Handle(req: OpenSolutionRequest): void
    {
        const handler = new OpenSolutionHandler(
            {
                OpenSolutionByRef: (ref: string) =>
                {
                    this.opened.push(ref)
                    return this.openThrows ? Promise.reject(new Error('boom')) : Promise.resolve(this.outcome)
                },
            },
            { openSolutionResult: (r: OpenSolutionResult) => { this.replies.push(r); return this.replyRejects ? Promise.reject(new Error('ipc')) : Promise.resolve() } },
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

describe('OpenSolutionHandler', () => {
    it('card shows the ref as detail and warns the current solution closes', () => {
        const f = new Fixture()
        f.Handle({ id: 'o1', ref: '/p/acme' })
        expect(f.card!.Title).toBe('Open solution')
        expect(f.card!.Detail).toBe('/p/acme')
        expect(f.card!.Consequence).toBe('Closes the current solution; unsaved changes will prompt to discard.')
    })

    it('Accept calls OpenSolutionByRef(ref) and replies opened', async () => {
        const f = new Fixture()
        f.Handle({ id: 'o1', ref: '/p/acme' })
        await f.Press('AcceptCommand')
        expect(f.opened).toEqual(['/p/acme'])
        expect(f.replies).toEqual([{ id: 'o1', opened: true }])
        expect(f.card!.ResultText).toBe('Opened solution /p/acme')
        expect(f.released).toEqual(['o1'])
        expect(f.card!.IsDone).toBe(true)
    })

    it('backend {opened:false,error} is relayed and the card completes', async () => {
        const f = new Fixture()
        f.outcome = { opened: false, error: 'no such folder' }
        f.Handle({ id: 'o2', ref: '/x' })
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'o2', opened: false, error: 'no such folder' }])
        expect(f.card!.ResultText).toBe('no such folder')
        expect(f.released).toEqual(['o2'])
    })

    it('a thrown open replies with the error and never leaves the card pending', async () => {
        const f = new Fixture()
        f.openThrows = true
        f.Handle({ id: 'o3', ref: '/x' })
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'o3', opened: false, error: 'boom' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['o3'])
    })

    it('a rejecting reply still completes the card and releases', async () => {
        const f = new Fixture()
        f.replyRejects = true
        f.Handle({ id: 'o4', ref: '/x' })
        await f.Press('AcceptCommand')
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['o4'])
    })

    it('Reject replies cancelled and runs no open', async () => {
        const f = new Fixture()
        f.Handle({ id: 'o5', ref: '/x' })
        await f.Press('RejectCommand')
        expect(f.replies).toEqual([{ id: 'o5', opened: false, cancelled: true }])
        expect(f.opened).toEqual([])
        expect(f.card!.IsRejected).toBe(true)
        expect(f.released).toEqual(['o5'])
    })
})
