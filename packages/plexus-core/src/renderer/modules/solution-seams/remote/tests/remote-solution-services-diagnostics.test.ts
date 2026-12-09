import { describe, it, expect } from 'vitest'
import { HostKind, ShellCompositionRoot } from '@pragmatic-tech-ai/mural/runtime'
import { SolutionManagerService } from '@pragmatic-tech-ai/todl'
import type { Solution } from '@pragmatic-tech-ai/todl'
import { DiagnosticsService } from '../../../../diagnostics/diagnostics-service.js'
import { RemoteSolutionServices } from '../remote-solution-services.js'
import type { ILocalBaseResolution, IRemoteLanguageSession } from '../remote-language-service.js'

describe('RemoteSolutionServices diagnostics wiring', () =>
{
    it('a diagnostic pushed over the session reaches DiagnosticsService.All, and dispose clears it', () =>
    {
        const provider = new ShellCompositionRoot(new HostKind('remote-diag-wiring')).Provider
        const root = 'dev-environment://env/proj'
        const solution = { Members: { ToArray: () => [{ Title: 'proj', Storage: { Root: root } }] } } as unknown as Solution
        provider.registerInstance(SolutionManagerService.Key, { ActiveSolution: solution } as unknown as SolutionManagerService)
        const store = new DiagnosticsService(provider)
        // Resolved lazily at publish time, not at construction.
        provider.registerInstance(DiagnosticsService.Key, store)
        let push: ((p: { uri: string, diagnostics: unknown[] }) => void) | undefined
        const session = {
            OnGraphChanged: () => () => undefined,
            OnBuildStateChanged: () => () => undefined,
            OnDiagnostics: (h: typeof push) => { push = h; return () => undefined },
            ActiveSolution: () => Promise.resolve(null),
        } as unknown as IRemoteLanguageSession
        const services = new RemoteSolutionServices(provider, session, { StaleMembers: new Set() } as unknown as ILocalBaseResolution)
        push!({ uri: root + '/a.todl', diagnostics: [{ message: 'remote boom', severity: 1, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] })
        expect(store.All.ToArray().map(d => d.message)).toEqual(['remote boom'])
        services.dispose()
        expect(store.All.ToArray()).toHaveLength(0)
    })
})
