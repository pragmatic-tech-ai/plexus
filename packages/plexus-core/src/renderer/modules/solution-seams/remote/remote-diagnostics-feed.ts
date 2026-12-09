import type { IDisposable } from '@pragmatic-tech-ai/todl-runtime'
import type { Solution } from '@pragmatic-tech-ai/todl'
import type { Signal } from '@pragmatic-tech-ai/todl-runtime'
import type { PublishDiagnosticsParams } from '@pragmatic-tech-ai/pragmatic-protocol'
import type { Diagnostic as LspDiagnostic } from 'vscode-languageserver-types'
import { DiagnosticSeverity, type Diagnostic } from '../../../diagnostics/diagnostic.js'
import type { DiagnosticsService } from '../../../diagnostics/diagnostics-service.js'

// Where a pushed diagnostics uri lands: the open project it belongs to and its project-relative path.
export interface IRemoteDiagnosticTarget
{
    readonly ProjectId: string
    readonly ProjectName: string
    readonly RelPath: string
}

// Maps a service uri (storage root + relpath, as the language service keys documents) to its project.
export interface IRemoteDiagnosticTargets
{
    Resolve(uri: string): IRemoteDiagnosticTarget | undefined
}

// The push source the feed listens to (RemoteLanguageService satisfies it).
export interface IDiagnosticsPushSource
{
    readonly DiagnosticsPublished: Signal<PublishDiagnosticsParams>
}

// Resolves uris over the active solution's resolved members by longest storage-root prefix (the same
// rule the language service uses to attribute a uri to a project). projectId is the member's storage
// root, which is the identity local diagnostics are published under.
export class SolutionDiagnosticTargets implements IRemoteDiagnosticTargets
{
    private static readonly Separator = '/'

    public constructor(private readonly activeSolution: () => Solution | undefined)
    {
    }

    public Resolve(uri: string): IRemoteDiagnosticTarget | undefined
    {
        let best: IRemoteDiagnosticTarget | undefined
        let bestLength = -1
        for (const member of this.activeSolution()?.Members.ToArray() ?? [])
        {
            const root = member.Storage?.Root
            if (root === undefined) continue
            const prefix = root.endsWith(SolutionDiagnosticTargets.Separator) ? root : root + SolutionDiagnosticTargets.Separator
            if (!uri.startsWith(prefix) || prefix.length <= bestLength) continue
            bestLength = prefix.length
            best = { ProjectId: root, ProjectName: member.Title, RelPath: uri.slice(prefix.length) }
        }
        return best
    }
}

// The store is resolved at use (a getter), so a late-registered DiagnosticsService is never silently
// skipped. Lifetime: one feed per RemoteSolutionServices, which OriginSelectedSolutionServices builds per
// open remote solution and disposes on close/replace, so byProject (cleared on dispose) never outlives
// its solution.
//
// Adopts the diagnostics a dev environment pushes (cached on RemoteLanguageService) into the
// DiagnosticsService, the same store local diagnostics land in, so every consumer (Problems dock,
// diagnostics/model/solutions tools) sees remote problems alongside local ones. Lives in plexus-core:
// it only subscribes to the engine-side signal; nothing calls back up.
export class RemoteDiagnosticsFeed implements IDisposable
{
    // Distinct from the local producer's owner so a local re-pull never clobbers the pushed slice.
    public static readonly Owner = 'todl-remote'

    private static readonly SeverityByLsp: Readonly<Record<number, DiagnosticSeverity>> = {
        1: DiagnosticSeverity.Error,
        2: DiagnosticSeverity.Warning,
        3: DiagnosticSeverity.Info,
        4: DiagnosticSeverity.Hint,
    }

    private readonly byProject = new Map<string, { name: string, files: Map<string, Diagnostic[]> }>()
    private readonly subscription: IDisposable

    public constructor(
        source: IDiagnosticsPushSource,
        private readonly store: () => DiagnosticsService,
        private readonly targets: IRemoteDiagnosticTargets,
    )
    {
        this.subscription = source.DiagnosticsPublished.subscribe(params => this.Adopt(params))
    }

    public dispose(): void
    {
        this.subscription.dispose()
        if (this.byProject.size === 0) return
        for (const projectId of this.byProject.keys()) this.store().Publish(RemoteDiagnosticsFeed.Owner, projectId, [])
        this.byProject.clear()
    }

    private Adopt(params: PublishDiagnosticsParams): void
    {
        const target = this.targets.Resolve(params.uri)
        if (target === undefined) return
        let project = this.byProject.get(target.ProjectId)
        if (project === undefined)
        {
            project = { name: target.ProjectName, files: new Map() }
            this.byProject.set(target.ProjectId, project)
        }
        project.files.set(target.RelPath, RemoteDiagnosticsFeed.ToCanonical(target, params.diagnostics as unknown as readonly LspDiagnostic[]))
        const flat: Diagnostic[] = []
        for (const list of project.files.values()) flat.push(...list)
        this.store().Publish(RemoteDiagnosticsFeed.Owner, target.ProjectId, flat)
    }

    // LSP (0-based, inclusive) to canonical (1-based, exclusive end), keyed to the project-relative path.
    private static ToCanonical(target: IRemoteDiagnosticTarget, lsp: readonly LspDiagnostic[]): Diagnostic[]
    {
        return lsp.map((d): Diagnostic => ({
            owner: RemoteDiagnosticsFeed.Owner,
            projectId: target.ProjectId,
            projectName: target.ProjectName,
            uri: target.RelPath,
            message: d.message,
            severity: RemoteDiagnosticsFeed.SeverityByLsp[d.severity ?? 1] ?? DiagnosticSeverity.Error,
            span: {
                startLine: d.range.start.line + 1, startColumn: d.range.start.character + 1,
                endLine: d.range.end.line + 1, endColumn: d.range.end.character + 1,
            },
        }))
    }
}
