// Renderer handler for the agent's `build_solution` tool (no confirmation card). Subscribes to
// the pushed agent event stream and, for each BuildSolution request, builds EVERY member of the
// active solution through the engine's local BuildService and reports a per-member outcome.
//
// Origin-agnostic: the SAME local BuildService builds both local and dev-environment members —
// there is no branch on origin. Per member it resolves the applicable build system + a default
// flavor the way BuildContributor's Build ▸ submenu does (BuildSystemRegistry.For over the member's
// manifest), honours an explicit req.flavor, runs EnsureMemberGenerated first (as
// BuildContributor.runBuild does), then Build(...). A member that fails (non-Ok result OR a thrown
// build error) is caught into its own outcome so one bad member never stops the others — the tool
// never throws to the agent. A member with no applicable build system / resolvable flavor is
// reported as `skipped` (ok, not a failure); a member whose storage exposes no local OS build
// path is reported as a failure (we won't share the default output root and risk clobbering).
//
// Two whole-solution errors are distinguished from per-member outcomes: no active solution, and a
// genuinely absent Build service / BuildSystemRegistry (a wiring/boot failure). The latter must NOT
// masquerade as "every member skipped, ok:true" — that would hide a broken build stack.
import { ServiceBase, ServiceKey, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import {
    BuildSystemRegistryKey, parseManifest, PROJECT_MANIFEST_FILENAME,
    type IBuildService,
} from '@pragmatic-tech-ai/todl'
import type { IStorage, ILocalFileAccess } from '@pragmatic-tech-ai/todl-runtime'
import { SolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams'
import { SolutionWorkspaceService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer'
import {
    AgentEventKind,
    type BuildMemberOutcome, type BuildSolutionRequest, type BuildSolutionResult, type IAgentApi,
} from '../../../../shared/agent-api.js'
import { ActiveSolutionMembers, type IResolvedProject } from '../solution/active-solution-members.js'

// The slice of the BuildSystemRegistry this service reads: For(manifest) yields the applicable
// build systems, each exposing its id and flavors. Kept structural so the engine's generic
// registry satisfies it without importing its context/manifest type parameters.
interface IBuildSystemRegistryView
{
    For(manifest: unknown): readonly { readonly Id: string; Flavors(): readonly { readonly Id: string }[] }[]
}

// The resolved (build-system, flavor) pair for one member.
interface IBuildTarget { systemId: string; flavorId: string }

export class BuildSolutionService extends ServiceBase
{
    public static readonly Key = new ServiceKey<BuildSolutionService>('BuildSolutionService')

    private static readonly NoBridge =
        'BuildSolutionService: window.api.agent is unavailable — the Electron preload bridge did not load.'
    private static readonly NothingOpen = 'No solution is open: there is nothing to build.'
    private static readonly NoBuildService = 'No build service is available: nothing was built.'
    private static readonly NoBuildRegistry = 'The build-system registry is unavailable: nothing was built.'
    private static readonly SkippedStatus = 'skipped'
    private static readonly FailedStatus = 'failed'
    private static readonly ErrorSeverity = 'error'
    private static readonly InfoSeverity = 'info'
    private static readonly SkippedNote =
        'This member has no applicable build system or resolvable default flavor; it was skipped.'
    private static readonly NoLocalOutput =
        'This member\'s storage exposes no local build path, so it cannot be built locally without clobbering the shared output root.'
    // Build output lands in the member's own build/ dir (mirrors BuildContributor.ProjectBuildDir),
    // so each member's output is isolated rather than clobbering a shared default output root.
    private static readonly BuildDir = 'build'

    private readonly agent: IAgentApi
    private readonly unsubscribe: () => void

    constructor(provider: IServiceProvider)
    {
        super(provider)
        const bridge = (globalThis as unknown as { api?: { agent?: IAgentApi } }).api
        if (bridge?.agent === undefined) throw new Error(BuildSolutionService.NoBridge)
        this.agent = bridge.agent
        this.unsubscribe = this.agent.onEvent(({ Event: event }) =>
        {
            if (event.Kind === AgentEventKind.BuildSolution) void this.handle(event.Request)
        })
    }

    public dispose(): void { this.unsubscribe() }

    private async handle(req: BuildSolutionRequest): Promise<void>
    {
        let result: BuildSolutionResult
        try
        {
            result = await this.execute(req)
        }
        catch (e)
        {
            result = { id: req.id, ok: false, members: [], error: e instanceof Error ? e.message : String(e) }
        }
        await this.agent.buildSolutionResult(result)
    }

    private async execute(req: BuildSolutionRequest): Promise<BuildSolutionResult>
    {
        const members = ActiveSolutionMembers.From(this.Provider)
        if (members.Active() === undefined) return { id: req.id, ok: false, members: [], error: BuildSolutionService.NothingOpen }
        const build = this.Provider.getRequired(SolutionServices.Key).Build
        if (build === undefined) return { id: req.id, ok: false, members: [], error: BuildSolutionService.NoBuildService }
        const registry = this.Provider.get(BuildSystemRegistryKey) as unknown as IBuildSystemRegistryView | undefined
        // An absent registry is a wiring/boot failure, not "nothing to build" — fail the whole
        // solution rather than reporting every member as a silent skip.
        if (registry === undefined) return { id: req.id, ok: false, members: [], error: BuildSolutionService.NoBuildRegistry }
        const workspace = this.Provider.get(SolutionWorkspaceService.Key)
        const outcomes: BuildMemberOutcome[] = []
        for (const resolved of members.Resolved())
        {
            outcomes.push(await this.BuildMember(resolved, req, build, registry, workspace))
        }
        return { id: req.id, ok: outcomes.every((m) => m.ok), members: outcomes }
    }

    // Build one member, mapping success/failure into its outcome and catching any per-member error
    // so the loop continues. NEVER throws.
    private async BuildMember(
        resolved: IResolvedProject,
        req: BuildSolutionRequest,
        build: IBuildService,
        registry: IBuildSystemRegistryView,
        workspace: SolutionWorkspaceService | undefined): Promise<BuildMemberOutcome>
    {
        const name = resolved.Name
        try
        {
            const target = await this.ResolveTarget(resolved.Storage, req.flavor, registry)
            if (target === undefined)
            {
                return { name, ok: true, status: BuildSolutionService.SkippedStatus, problems: [{ message: BuildSolutionService.SkippedNote, severity: BuildSolutionService.InfoSeverity }] }
            }
            // Each member builds into its own build/ dir so outputs never collide. A storage with no
            // local OS path can't get an isolated root, so we fail THIS member (isolated) rather than
            // fall back to the shared default root that another member would clobber.
            const outputRoot = this.ResolveOutputRoot(resolved.Storage)
            if (outputRoot === undefined)
            {
                return { name, ok: false, status: BuildSolutionService.FailedStatus, problems: [{ message: BuildSolutionService.NoLocalOutput, severity: BuildSolutionService.ErrorSeverity }] }
            }
            // Ensure generated content exists before the build requires it (as BuildContributor does).
            await workspace?.EnsureMemberGenerated(resolved.Member)
            const output = await build.Build(resolved.Storage, target.systemId, target.flavorId, undefined, { OutputRootOverride: outputRoot })
            const result = output.Result
            return {
                name,
                ok: result.Ok,
                status: result.Status,
                outputPath: result.OutputPath,
                artifacts: [...result.Artifacts],
                problems: result.Diagnostics.map((d) => ({ message: d.message, severity: d.severity })),
            }
        }
        catch (e)
        {
            return { name, ok: false, status: BuildSolutionService.FailedStatus, problems: [{ message: e instanceof Error ? e.message : String(e), severity: BuildSolutionService.ErrorSeverity }] }
        }
    }

    // Resolve the member's (build-system, flavor): read its manifest, ask the registry which build
    // systems apply, take the first applicable system, and pick req.flavor or its first flavor as
    // the default. req.flavor is honoured VERBATIM — it is passed through even when the resolved
    // system does not list it, so an explicit caller override always wins and the engine validates
    // it (an unknown flavor surfaces as that member's build failure, not a silent substitution).
    // undefined ⇒ no applicable system, or a system with no flavors and no override ⇒ skip.
    private async ResolveTarget(storage: IStorage, flavor: string | undefined, registry: IBuildSystemRegistryView): Promise<IBuildTarget | undefined>
    {
        const manifest = parseManifest(await storage.ReadText(PROJECT_MANIFEST_FILENAME))
        const [system] = registry.For(manifest)
        if (system === undefined) return undefined
        const [firstFlavor] = system.Flavors()
        const flavorId = flavor ?? firstFlavor?.Id
        if (flavorId === undefined) return undefined
        return { systemId: system.Id, flavorId }
    }

    // The member's own build/ dir (OS path), via the storage's local-file access — the per-project
    // output convention BuildContributor / HtmlAppContributor use. undefined when the storage has no
    // local OS path (a non-local storage), which the caller turns into that member's failure.
    private ResolveOutputRoot(storage: IStorage): string | undefined
    {
        const local = storage as unknown as ILocalFileAccess
        if (typeof local.ResolveOsPath !== 'function') return undefined
        return local.ResolveOsPath(BuildSolutionService.BuildDir)
    }
}

export default BuildSolutionService
