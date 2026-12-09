import { describe, it, expect } from 'vitest'
import type { ICommand } from '@pragmatic-tech-ai/mural/runtime'
import type { ContributedPackage, GraphContributeResult } from '@pragmatic-tech-ai/plexus-core/renderer/modules/graph-contribute'
import { TargetSource, type TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import { ContributeGraphHandler } from '../contribute-graph-handler.js'
import type { ConfirmActionCard } from '../confirm-action-card.js'
import type { ContributeGraphRequest, ContributeGraphResult } from '../../../../../../shared/agent-api.js'

class Fixture
{
    public readonly calls: { target: TargetRef; graphName: string; solutionName: string; packages: ContributedPackage[] }[] = []
    public readonly replies: ContributeGraphResult[] = []
    public readonly released: string[] = []
    public card: ConfirmActionCard | undefined
    public solutionName: string | undefined = 'Acme'
    public buildThrows = false
    public contributeThrows = false
    public replyRejects = false
    public builds = 0
    public buildResult: ContributedPackage[] = [{ id: 'a', version: '1.0.0', modelJson: '{}' }]
    public outcome: GraphContributeResult = { GraphName: 'g1', PackageCount: 2 } as GraphContributeResult

    public Handle(req: ContributeGraphRequest): void
    {
        const handler = new ContributeGraphHandler(
            {
                ActiveSolutionName: () => this.solutionName,
                BuildPackages: () =>
                {
                    this.builds += 1
                    return this.buildThrows ? Promise.reject(new Error('build boom')) : Promise.resolve(this.buildResult)
                },
                Contribute: (target, graphName, solutionName, packages) =>
                {
                    this.calls.push({ target, graphName, solutionName, packages })
                    return this.contributeThrows ? Promise.reject(new Error('relay boom')) : Promise.resolve(this.outcome)
                },
            },
            { contributeGraphResult: (r: ContributeGraphResult) => { this.replies.push(r); return this.replyRejects ? Promise.reject(new Error('ipc')) : Promise.resolve() } },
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

const Req: ContributeGraphRequest = { id: 'c1', graphName: 'g1', environment: 'dev', source: TargetSource.Console }

describe('ContributeGraphHandler', () => {
    it('card states the graph and environment in the consequence', () => {
        const f = new Fixture()
        f.Handle(Req)
        expect(f.card!.Title).toBe('Contribute to graph')
        expect(f.card!.Consequence).toContain('graph g1')
        expect(f.card!.Consequence).toContain('on dev')
    })

    it('Accept builds packages, contributes, replies contributed and releases', async () => {
        const f = new Fixture()
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.calls).toEqual([{ target: { Name: 'dev', Source: TargetSource.Console }, graphName: 'g1', solutionName: 'Acme', packages: [{ id: 'a', version: '1.0.0', modelJson: '{}' }] }])
        expect(f.replies).toEqual([{ id: 'c1', contributed: true, graphName: 'g1', packageCount: 2 }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['c1'])
    })

    it('Reject replies cancelled, builds and contributes nothing, releases', async () => {
        const f = new Fixture()
        f.Handle(Req)
        await f.Press('RejectCommand')
        expect(f.replies).toEqual([{ id: 'c1', contributed: false, cancelled: true }])
        expect(f.builds).toBe(0)
        expect(f.calls).toEqual([])
        expect(f.card!.IsRejected).toBe(true)
        expect(f.released).toEqual(['c1'])
    })

    it('a thrown build replies with the error and never leaves the card pending', async () => {
        const f = new Fixture()
        f.buildThrows = true
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'c1', contributed: false, error: 'build boom' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.card!.ResultText).toBe('build boom')
        expect(f.released).toEqual(['c1'])
    })

    it('a thrown relay replies with the error and releases', async () => {
        const f = new Fixture()
        f.contributeThrows = true
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'c1', contributed: false, error: 'relay boom' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['c1'])
    })

    it('no active solution replies an error without building', async () => {
        const f = new Fixture()
        f.solutionName = undefined
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'c1', contributed: false, error: 'No active solution to contribute.' }])
        expect(f.builds).toBe(0)
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['c1'])
    })

    it('zero built packages replies contributed:false without calling the relay, and releases', async () => {
        const f = new Fixture()
        f.buildResult = []
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.builds).toBe(1)
        expect(f.calls).toEqual([])
        expect(f.replies).toEqual([{ id: 'c1', contributed: false, error: 'No packages to contribute.' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.card!.ResultText).toBe('No packages to contribute.')
        expect(f.released).toEqual(['c1'])
    })

    it('a rejecting reply still completes the card on Accept and on Reject', async () => {
        const a = new Fixture()
        a.replyRejects = true
        a.Handle(Req)
        await a.Press('AcceptCommand')
        expect(a.card!.IsDone).toBe(true)
        expect(a.released).toEqual(['c1'])
        const r = new Fixture()
        r.replyRejects = true
        r.Handle(Req)
        await r.Press('RejectCommand')
        expect(r.card!.IsRejected).toBe(true)
        expect(r.released).toEqual(['c1'])
    })
})
