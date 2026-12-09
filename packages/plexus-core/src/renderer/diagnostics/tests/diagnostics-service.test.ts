import { describe, it, expect } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { DiagnosticsService } from '../diagnostics-service.js'
import { DiagnosticSeverity } from '../diagnostic.js'
import type { Diagnostic } from '../diagnostic.js'

class DiagnosticsHarness
{
    public static readonly Owner = 'todl'
    public static readonly ProjectId = 'proj'
    public readonly Store = new DiagnosticsService(new ServiceProvider())
    public Notifications = 0

    constructor()
    {
        this.Store.Subscribe(() => { this.Notifications++ })
    }

    public static Sample(): Diagnostic
    {
        return {
            owner: DiagnosticsHarness.Owner,
            projectId: DiagnosticsHarness.ProjectId,
            projectName: 'proj',
            uri: 'a.todl',
            message: 'bad',
            severity: DiagnosticSeverity.Error,
            span: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 },
        } as unknown as Diagnostic
    }
}

describe('DiagnosticsService.Publish', () =>
{
    it('clearing a slice that was never set does not rebuild or notify', () =>
    {
        const h = new DiagnosticsHarness()
        h.Store.Publish(DiagnosticsHarness.Owner, DiagnosticsHarness.ProjectId, [])
        expect(h.Notifications).toBe(0)
        expect(h.Store.All.ToArray()).toHaveLength(0)
    })

    it('setting a slice then really clearing it notifies both times', () =>
    {
        const h = new DiagnosticsHarness()
        h.Store.Publish(DiagnosticsHarness.Owner, DiagnosticsHarness.ProjectId, [DiagnosticsHarness.Sample()])
        expect(h.Notifications).toBe(1)
        expect(h.Store.All.ToArray()).toHaveLength(1)
        h.Store.Publish(DiagnosticsHarness.Owner, DiagnosticsHarness.ProjectId, [])
        expect(h.Notifications).toBe(2)
        expect(h.Store.All.ToArray()).toHaveLength(0)
    })
})
