import { describe, it, expect } from 'vitest'
import type { ICommand } from '@pragmatic-tech-ai/mural/runtime'
import { TargetSource, type TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import { EnvironmentPublishStatus, type EnvironmentPublishResult } from '@pragmatic-tech-ai/plexus-core/renderer/modules/environment-publish'
import { DeployApplicationHandler } from '../deploy-application-handler.js'
import type { ConfirmActionCard } from '../confirm-action-card.js'
import type { DeployApplicationRequest, DeployApplicationResult } from '../../../../../../shared/agent-api.js'

class Fixture
{
    public readonly deploys: { target: TargetRef; outputDir: string }[] = []
    public readonly builds: string[] = []
    public readonly replies: DeployApplicationResult[] = []
    public readonly released: string[] = []
    public card: ConfirmActionCard | undefined
    public buildOutcome: { outputDir?: string; error?: string } = { outputDir: '/p/build-remote' }
    public buildThrows = false
    public deployThrows = false
    public replyRejects = false
    public outcome: EnvironmentPublishResult = { Status: EnvironmentPublishStatus.Applied, AppName: 'app', AppVersion: '1.0.0' }

    public Handle(req: DeployApplicationRequest): void
    {
        const handler = new DeployApplicationHandler(
            { BuildRemoteFor: (ref: string) => { this.builds.push(ref); return this.buildThrows ? Promise.reject(new Error('build boom')) : Promise.resolve(this.buildOutcome) } },
            { Publish: (target, outputDir) => { this.deploys.push({ target, outputDir }); return this.deployThrows ? Promise.reject(new Error('relay boom')) : Promise.resolve(this.outcome) } },
            { deployApplicationResult: (r: DeployApplicationResult) => { this.replies.push(r); return this.replyRejects ? Promise.reject(new Error('ipc')) : Promise.resolve() } },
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

const Req: DeployApplicationRequest = { id: 'd1', ref: './app', environment: 'dev', source: TargetSource.Console }

describe('DeployApplicationHandler', () => {
    it('card states the application and environment in the consequence', () => {
        const f = new Fixture()
        f.Handle(Req)
        expect(f.card!.Consequence).toContain('running application ./app')
        expect(f.card!.Consequence).toContain('environment dev')
    })

    it('Accept builds remote, deploys the output dir, replies the mapped outcome and releases', async () => {
        const f = new Fixture()
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.builds).toEqual(['./app'])
        expect(f.deploys).toEqual([{ target: { Name: 'dev', Source: TargetSource.Console }, outputDir: '/p/build-remote' }])
        expect(f.replies).toEqual([{ id: 'd1', deployed: true, status: 'applied', appName: 'app', appVersion: '1.0.0' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a non-applied status replies deployed:false with the reason', async () => {
        const f = new Fixture()
        f.outcome = { Status: EnvironmentPublishStatus.Conflict, Reason: 'exists', AppName: 'app', AppVersion: '1.0.0' }
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'd1', deployed: false, status: 'conflict', reason: 'exists', appName: 'app', appVersion: '1.0.0' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('omits a dangling version when AppVersion is empty', async () => {
        const f = new Fixture()
        f.outcome = { Status: EnvironmentPublishStatus.Applied, AppName: 'app', AppVersion: '' }
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.card!.ResultText).not.toContain(' v')
    })

    it('Reject replies cancelled, neither builds nor deploys, and releases', async () => {
        const f = new Fixture()
        f.Handle(Req)
        await f.Press('RejectCommand')
        expect(f.builds).toEqual([])
        expect(f.deploys).toEqual([])
        expect(f.replies).toEqual([{ id: 'd1', deployed: false, cancelled: true }])
        expect(f.card!.IsRejected).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a BuildRemoteFor error replies the sentence WITHOUT deploying, and releases', async () => {
        const f = new Fixture()
        f.buildOutcome = { error: 'Build failed: x' }
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.deploys).toEqual([])
        expect(f.replies).toEqual([{ id: 'd1', deployed: false, error: 'Build failed: x' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a build throw replies an error, does not deploy, and releases', async () => {
        const f = new Fixture()
        f.buildThrows = true
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.deploys).toEqual([])
        expect(f.replies).toEqual([{ id: 'd1', deployed: false, error: 'build boom' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a deploy throw replies an error and releases', async () => {
        const f = new Fixture()
        f.deployThrows = true
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'd1', deployed: false, error: 'relay boom' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a reply failure still completes and releases the card (Accept and Reject)', async () => {
        const a = new Fixture()
        a.replyRejects = true
        a.Handle(Req)
        await a.Press('AcceptCommand')
        expect(a.card!.IsDone).toBe(true)
        expect(a.released).toEqual(['d1'])
        const r = new Fixture()
        r.replyRejects = true
        r.Handle(Req)
        await r.Press('RejectCommand')
        expect(r.card!.IsRejected).toBe(true)
        expect(r.released).toEqual(['d1'])
    })
})
