import { describe, test, expect } from 'vitest'
import { PlexusMcpServer } from '../plexus-mcp-server.js'
import {
    AgentEventKind, DiagnosticsMode, ProblemSeverity,
    type AgentEvent, type GetProblemsEvent, type RefreshProjectEvent,
} from '../../../shared/agent-api.js'

describe('diagnostics tool', () =>
{
    test('diagnostics mode=refresh emits a RefreshProject event; mode=problems emits GetProblems', async () =>
    {
        const server = new PlexusMcpServer()
        const events: AgentEvent[] = []
        server.setSink((t) => events.push(t.Event))
        const p1 = server.requestDiagnostics('', DiagnosticsMode.Refresh, '/p/a')
        expect(events.at(-1)!.Kind).toBe(AgentEventKind.RefreshProject)
        const p2 = server.requestDiagnostics('', DiagnosticsMode.Problems, '/p/a', ProblemSeverity.Error)
        expect(events.at(-1)!.Kind).toBe(AgentEventKind.GetProblems)
        server.resolveRefresh({ id: (events[0] as RefreshProjectEvent).Request.id, projects: [] })
        server.resolveProblems({ id: (events[1] as GetProblemsEvent).Request.id, problems: [], errorCount: 0, warningCount: 0, total: 0, truncated: false })
        expect((events[0] as RefreshProjectEvent).Request.path).toBe('/p/a')
        expect((events[1] as GetProblemsEvent).Request.path).toBe('/p/a')
        expect((events[1] as GetProblemsEvent).Request.severity).toBe(ProblemSeverity.Error)
        await Promise.all([p1, p2])
    })
})
