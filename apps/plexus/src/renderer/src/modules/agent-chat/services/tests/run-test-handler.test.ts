import { describe, it, expect } from 'vitest'
import type { ICommand } from '@pragmatic-tech-ai/mural/runtime'
import { TargetSource, type TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import { EnvironmentPublishStatus } from '@pragmatic-tech-ai/plexus-core/renderer/modules/environment-publish'
import type { RunTestResult as RunTestOutcome } from '@pragmatic-tech-ai/plexus-core/renderer/modules/environment-run-test'
import { RunTestHandler } from '../run-test-handler.js'
import type { ConfirmActionCard } from '../confirm-action-card.js'
import type { RunTestRequest, RunTestResult } from '../../../../../../shared/agent-api.js'

class Fixture
{
    public readonly runs: { target: TargetRef; outputDir: string }[] = []
    public readonly builds: string[] = []
    public readonly replies: RunTestResult[] = []
    public readonly released: string[] = []
    public card: ConfirmActionCard | undefined
    public buildOutcome: { outputDir?: string; error?: string } = { outputDir: '/p/build-remote' }
    public buildThrows = false
    public runThrows = false
    public replyRejects = false
    public outcome: RunTestOutcome = { Status: EnvironmentPublishStatus.Applied, AppName: 'app', AppVersion: '1.0.0', AppUrl: 'https://h/app/dev/app/' }

    public Handle(req: RunTestRequest): void
    {
        const handler = new RunTestHandler(
            { BuildRemoteFor: (ref: string) => { this.builds.push(ref); return this.buildThrows ? Promise.reject(new Error('build boom')) : Promise.resolve(this.buildOutcome) } },
            { Run: (target, outputDir) => { this.runs.push({ target, outputDir }); return this.runThrows ? Promise.reject(new Error('relay boom')) : Promise.resolve(this.outcome) } },
            { runTestResult: (r: RunTestResult) => { this.replies.push(r); return this.replyRejects ? Promise.reject(new Error('ipc')) : Promise.resolve() } },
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

const Req: RunTestRequest = { id: 'd1', ref: './app', environment: 'dev', source: TargetSource.Console }

describe('RunTestHandler', () => {
    it('card states the application and environment in the consequence', () => {
        const f = new Fixture()
        f.Handle(Req)
        expect(f.card!.Consequence).toContain('Builds ./app')
        expect(f.card!.Consequence).toContain("environment dev's runtime for testing")
    })

    it('Accept builds remote, runs the output dir, replies the mapped outcome and releases', async () => {
        const f = new Fixture()
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.builds).toEqual(['./app'])
        expect(f.runs).toEqual([{ target: { Name: 'dev', Source: TargetSource.Console }, outputDir: '/p/build-remote' }])
        expect(f.replies).toEqual([{ id: 'd1', ran: true, status: 'applied', appName: 'app', appVersion: '1.0.0', appUrl: 'https://h/app/dev/app/' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a non-applied status replies ran:false with the reason', async () => {
        const f = new Fixture()
        f.outcome = { Status: EnvironmentPublishStatus.Conflict, Reason: 'exists', AppName: 'app', AppVersion: '1.0.0', AppUrl: 'https://h/app/dev/app/' }
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'd1', ran: false, status: 'conflict', reason: 'exists', appName: 'app', appVersion: '1.0.0', appUrl: 'https://h/app/dev/app/' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('replies only the contracted fields (no extra backend field rides along) and omits a dangling version', async () => {
        const f = new Fixture()
        f.outcome = { Status: EnvironmentPublishStatus.Applied, AppName: 'app', AppVersion: '', AppUrl: 'https://h/app/dev/app/', token: 'secret' } as RunTestOutcome
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(JSON.stringify(f.replies)).not.toContain('secret')
        expect(f.replies[0].appUrl).toBe('https://h/app/dev/app/')
        expect(f.card!.IsDone).toBe(true)
        expect(f.card!.ResultText).not.toContain(' v')
    })

    it('Reject replies cancelled, neither builds nor runs, and releases', async () => {
        const f = new Fixture()
        f.Handle(Req)
        await f.Press('RejectCommand')
        expect(f.builds).toEqual([])
        expect(f.runs).toEqual([])
        expect(f.replies).toEqual([{ id: 'd1', ran: false, cancelled: true }])
        expect(f.card!.IsRejected).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a BuildRemoteFor error replies the sentence WITHOUT running, and releases', async () => {
        const f = new Fixture()
        f.buildOutcome = { error: 'Build failed: x' }
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.runs).toEqual([])
        expect(f.replies).toEqual([{ id: 'd1', ran: false, error: 'Build failed: x' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a build throw replies an error, does not run, and releases', async () => {
        const f = new Fixture()
        f.buildThrows = true
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.runs).toEqual([])
        expect(f.replies).toEqual([{ id: 'd1', ran: false, error: 'build boom' }])
        expect(f.card!.IsDone).toBe(true)
        expect(f.released).toEqual(['d1'])
    })

    it('a run throw replies an error and releases', async () => {
        const f = new Fixture()
        f.runThrows = true
        f.Handle(Req)
        await f.Press('AcceptCommand')
        expect(f.replies).toEqual([{ id: 'd1', ran: false, error: 'relay boom' }])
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
