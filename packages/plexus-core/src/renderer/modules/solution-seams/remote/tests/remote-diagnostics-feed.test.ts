import { describe, it, expect } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { Signal } from '@pragmatic-tech-ai/todl-runtime'
import type { PublishDiagnosticsParams } from '@pragmatic-tech-ai/pragmatic-protocol'
import { DiagnosticsService } from '../../../../diagnostics/diagnostics-service.js'
import { DiagnosticSeverity } from '../../../../diagnostics/diagnostic.js'
import { RemoteDiagnosticsFeed, SolutionDiagnosticTargets } from '../remote-diagnostics-feed.js'
import type { IRemoteDiagnosticTargets } from '../remote-diagnostics-feed.js'

class FeedHarness
{
    public static readonly Root = 'dev-environment://env/proj'
    public readonly Source = { DiagnosticsPublished: new Signal<PublishDiagnosticsParams>() }
    public readonly Store = new DiagnosticsService(new ServiceProvider())
    public readonly Targets: IRemoteDiagnosticTargets = {
        Resolve: uri => uri.startsWith(FeedHarness.Root + '/')
            ? { ProjectId: FeedHarness.Root, ProjectName: 'proj', RelPath: uri.slice(FeedHarness.Root.length + 1) }
            : undefined,
    }
    public readonly Feed = new RemoteDiagnosticsFeed(this.Source, () => this.Store, this.Targets)

    public Push(uri: string, messages: string[]): void
    {
        const diagnostics = messages.map(message => ({ message, severity: 2, range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } } }))
        this.Source.DiagnosticsPublished.emit({ uri, diagnostics } as unknown as PublishDiagnosticsParams)
    }
}

describe('RemoteDiagnosticsFeed', () =>
{
    it('a pushed remote diagnostic reaches DiagnosticsService.All as a canonical diagnostic', () =>
    {
        const h = new FeedHarness()
        h.Push(FeedHarness.Root + '/a.todl', ['bad thing'])
        const all = h.Store.All.ToArray()
        expect(all).toHaveLength(1)
        expect(all[0]).toMatchObject({ projectId: FeedHarness.Root, uri: 'a.todl', message: 'bad thing', severity: DiagnosticSeverity.Warning })
        expect(all[0]!.span).toEqual({ startLine: 1, startColumn: 2, endLine: 1, endColumn: 5 })
    })

    it('a re-push replaces that file only; an empty push clears it; unknown uris are ignored; dispose clears', () =>
    {
        const h = new FeedHarness()
        h.Push(FeedHarness.Root + '/a.todl', ['a1'])
        h.Push(FeedHarness.Root + '/b.todl', ['b1'])
        h.Push(FeedHarness.Root + '/a.todl', ['a2', 'a3'])
        expect(h.Store.All.ToArray().map(d => d.message).sort()).toEqual(['a2', 'a3', 'b1'])
        h.Push(FeedHarness.Root + '/a.todl', [])
        expect(h.Store.All.ToArray().map(d => d.message)).toEqual(['b1'])
        h.Push('elsewhere://x/c.todl', ['nope'])
        expect(h.Store.All.ToArray()).toHaveLength(1)
        h.Feed.dispose()
        expect(h.Store.All.ToArray()).toHaveLength(0)
        h.Push(FeedHarness.Root + '/a.todl', ['late'])
        expect(h.Store.All.ToArray()).toHaveLength(0)
    })
})

describe('SolutionDiagnosticTargets', () =>
{
    const Members = (roots: (string | undefined)[]) => ({
        Members: { ToArray: () => roots.map((root, i) => ({ Title: 'm' + i, Storage: root === undefined ? undefined : { Root: root } })) },
    }) as never

    it('picks the longest storage-root prefix and tolerates a trailing separator on the root', () =>
    {
        const targets = new SolutionDiagnosticTargets(() => Members(['env://a', 'env://a/nested/', undefined]))
        expect(targets.Resolve('env://a/x.todl')).toEqual({ ProjectId: 'env://a', ProjectName: 'm0', RelPath: 'x.todl' })
        expect(targets.Resolve('env://a/nested/y.todl')).toEqual({ ProjectId: 'env://a/nested/', ProjectName: 'm1', RelPath: 'y.todl' })
    })

    it('does not match a sibling that merely shares a string prefix, nor with no solution', () =>
    {
        expect(new SolutionDiagnosticTargets(() => Members(['env://a'])).Resolve('env://ab/x.todl')).toBeUndefined()
        expect(new SolutionDiagnosticTargets(() => undefined).Resolve('env://a/x.todl')).toBeUndefined()
    })
})
