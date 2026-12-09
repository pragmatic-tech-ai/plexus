import { describe, it, expect } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { SolutionManagerService, Solution, type SolutionMember } from '@pragmatic-tech-ai/todl'
import { SolutionServices, type ISolutionServices } from '../../../solution-seams/index.js'
import { SolutionWorkspaceService } from '../solution-workspace-service.js'
import { ProjectCommandsService } from '../project-commands-service.js'

// Records every IBuildService.Build call (system / flavor / options) and returns a scripted result,
// mirroring the FakeBuildService the publish/run contributor tests use so BuildRemoteFor is proven
// to make the SAME remote build call.
class FakeBuildService
{
    public Calls: Array<{ systemId: string; flavorId: string | undefined; options: any }> = []

    constructor(private readonly result: unknown)
    {
    }

    public Build(_storage: unknown, systemId: string, flavorId?: string, _progress?: unknown, options?: any): Promise<unknown>
    {
        this.Calls.push({ systemId, flavorId, options })
        return Promise.resolve(this.result)
    }
}

// Builds a provider wired with the active solution (one member at ./p), a build seam and the
// content-mutations façade, so BuildRemoteFor can resolve the member by ref and build it.
class BuildRemoteHarness
{
    public readonly EnsuredGenerated: SolutionMember[] = []
    public readonly Build: FakeBuildService
    public readonly Service: ProjectCommandsService

    constructor(buildResult: unknown, withMember = true)
    {
        this.Build = new FakeBuildService(buildResult)
        const provider = new ServiceProvider()
        const solution = new Solution('S')
        if (withMember)
        {
            const member = solution.AddMember('./p', 'architecture')
            member.Storage = {
                ResolveOsPath: (r: string) => `/proj/${r}`,
                ReadText: () => Promise.resolve(JSON.stringify({ type: 'architecture', name: 'my-arch', id: 'orders', version: 1 })),
            } as never
        }
        provider.registerInstance(SolutionManagerService.Key, { ActiveSolution: solution } as never)
        provider.registerInstance(SolutionServices.Key, { Build: this.Build } as unknown as ISolutionServices)
        provider.registerInstance(SolutionWorkspaceService.Key, {
            EnsureMemberGenerated: (m: SolutionMember) => { this.EnsuredGenerated.push(m); return Promise.resolve() },
        } as never)
        this.Service = new ProjectCommandsService(provider)
    }
}

describe('ProjectCommandsService.BuildRemoteFor', () =>
{
    it('builds the html-bundle-remote flavor of the member into build-remote and returns its output dir', async () =>
    {
        const h = new BuildRemoteHarness({ Result: { Ok: true, OutputPath: '/out', Diagnostics: [] } })
        const outcome = await h.Service.BuildRemoteFor('./p')
        expect(outcome.error).toBeUndefined()
        expect(outcome.outputDir).toBe('/out')
        expect(h.EnsuredGenerated).toHaveLength(1)
        expect(h.Build.Calls).toHaveLength(1)
        expect(h.Build.Calls[0]!.systemId).toBe('html-bundle')
        expect(h.Build.Calls[0]!.flavorId).toBe('html-bundle-remote')
        expect(h.Build.Calls[0]!.options.OutputRootOverride).toBe('/proj/build-remote')
        expect(h.Build.Calls[0]!.options.Remote).toEqual({ AppName: 'orders' })
    })

    it('returns an error (never throws, never publishes) when the build fails', async () =>
    {
        const h = new BuildRemoteHarness({ Result: { Ok: false, OutputPath: '/x', Diagnostics: [{ severity: 'error', message: 'boom' }] } })
        const outcome = await h.Service.BuildRemoteFor('./p')
        expect(outcome.outputDir).toBeUndefined()
        expect(outcome.error).toContain('boom')
    })

    it('returns an error when no member in the active solution matches the ref', async () =>
    {
        const h = new BuildRemoteHarness({ Result: { Ok: true, OutputPath: '/out', Diagnostics: [] } }, false)
        const outcome = await h.Service.BuildRemoteFor('./missing')
        expect(outcome.outputDir).toBeUndefined()
        expect(outcome.error).toBeDefined()
        expect(h.Build.Calls).toHaveLength(0)
    })
})
