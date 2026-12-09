import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { SolutionManagerService, BuildSystemRegistryKey, type IBuildService, type SolutionMember } from '@pragmatic-tech-ai/todl'
import { SolutionServices, type ISolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams'
import { SolutionWorkspaceService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer'
import { BuildSolutionService } from '../build-solution-service.js'
import { FakeSolutionManager } from '../../solution/tests/fake-solution-manager.js'
import {
    AgentEventKind,
    type AgentEvent, type BuildSolutionRequest, type BuildSolutionResult, type TaggedAgentEvent,
} from '../../../../../shared/agent-api.js'

// One recorded Build call (the storage identity + the resolved system/flavor/options the service picked).
interface BuildCall { storage: unknown; systemId: string; flavorId?: string; options?: { OutputRootOverride?: string } }

// A fake IBuildService: records each call and returns a scripted ProjectBuildOutput, or throws when
// the storage is in `throwFor`.
class FakeBuildService
{
    public readonly calls: BuildCall[] = []
    public readonly order: string[] = []
    // Per-storage scripted Result.Ok (default true); a storage in `throwFor` throws instead.
    public readonly okFor = new Map<unknown, boolean>()
    public readonly throwFor = new Set<unknown>()

    public Build(storage: unknown, systemId: string, flavorId?: string, _progress?: unknown, options?: { OutputRootOverride?: string }): Promise<unknown>
    {
        this.calls.push({ storage, systemId, flavorId, options })
        this.order.push('build')
        if (this.throwFor.has(storage)) throw new Error('kaboom')
        const ok = this.okFor.get(storage) ?? true
        return Promise.resolve({
            Result: {
                Ok: ok,
                Status: ok ? 'succeeded' : 'failed',
                Actions: [],
                Diagnostics: ok ? [] : [{ severity: 'error', message: 'bad build' }],
                Artifacts: ok ? ['dist/app.js'] : [],
                OutputPath: ok ? '/os/build' : undefined,
                DurationMs: 1,
            },
            Artifacts: {},
        })
    }
}

// A fake IContentMutations (only EnsureMemberGenerated is exercised), recording ordering vs Build.
class FakeWorkspace
{
    public readonly generated: string[] = []
    constructor(private readonly order: string[]) {}
    public EnsureMemberGenerated(member: SolutionMember): Promise<void>
    {
        this.generated.push((member.Project as { Name: string }).Name)
        this.order.push('gen')
        return Promise.resolve()
    }
}

// A fake BuildSystemRegistry: For() yields the configured (system, flavors) regardless of manifest.
class FakeRegistry
{
    constructor(private readonly systems: readonly { Id: string; flavors: readonly string[] }[]) {}
    public For(): readonly unknown[]
    {
        return this.systems.map((s) => ({
            Id: s.Id,
            DisplayName: s.Id,
            AppliesTo: () => true,
            Flavors: () => s.flavors.map((f) => ({ Id: f, DisplayName: f, OutputName: f, Requires: [], Actions: () => [] })),
        }))
    }
}

class BuildHarness
{
    public readonly provider = new ServiceProvider()
    public readonly results: BuildSolutionResult[] = []
    public readonly manager = new FakeSolutionManager()
    public readonly build = new FakeBuildService()
    public readonly workspace: FakeWorkspace
    private handler: ((m: TaggedAgentEvent) => void) | undefined

    constructor(
        open = true,
        systems: readonly { Id: string; flavors: readonly string[] }[] = [{ Id: 'todl', flavors: ['default', 'release'] }],
        withRegistry = true)
    {
        this.workspace = new FakeWorkspace(this.build.order)
        ;(globalThis as unknown as { api: unknown }).api = {
            agent: {
                onEvent: (h: (m: TaggedAgentEvent) => void) => { this.handler = h; return () => { this.handler = undefined } },
                buildSolutionResult: (r: BuildSolutionResult) => { this.results.push(r); return Promise.resolve() },
            },
        }
        if (!open) this.manager.ActiveSolution = undefined
        this.provider.registerInstance(SolutionManagerService.Key, this.manager as unknown as SolutionManagerService)
        const facade = { Manager: this.manager, Build: this.build as unknown as IBuildService } as unknown as ISolutionServices
        this.provider.registerInstance(SolutionServices.Key, facade)
        if (withRegistry) this.provider.registerInstance(BuildSystemRegistryKey, new FakeRegistry(systems) as never)
        this.provider.registerInstance(SolutionWorkspaceService.Key, this.workspace as unknown as SolutionWorkspaceService)
    }

    // A resolved member whose storage reads back a manifest and resolves an OS build path. `badManifest`
    // makes its ReadText reject (manifest read/parse failure); `noOsPath` omits ResolveOsPath (a
    // non-local storage).
    public AddMember(name: string, opts: { badManifest?: boolean; noOsPath?: boolean } = {}): unknown
    {
        const storage: Record<string, unknown> = {
            ReadText: opts.badManifest
                ? () => Promise.reject(new Error('no manifest'))
                : () => Promise.resolve(JSON.stringify({ type: 'architecture', name, version: 1 })),
        }
        if (opts.noOsPath !== true) storage.ResolveOsPath = (p: string) => `/os/${name}/${p}`
        this.manager.AddResolved({ RootPath: `/p/${name}`, Name: name }, storage)
        return storage
    }

    public async Ask(req: Partial<BuildSolutionRequest> = {}): Promise<BuildSolutionResult>
    {
        new BuildSolutionService(this.provider)
        const event: AgentEvent = { Kind: AgentEventKind.BuildSolution, Request: { id: 'b1', ...req } }
        this.handler?.({ SessionId: '', Event: event })
        await new Promise((r) => setTimeout(r, 0))
        return this.results[0]!
    }
}

describe('BuildSolutionService', () => {
    beforeEach(() => { delete (globalThis as unknown as { api?: unknown }).api })
    afterEach(() => { delete (globalThis as unknown as { api?: unknown }).api })

    test('builds every member and replies ok:true with per-member outcomes', async () => {
        const h = new BuildHarness()
        const sa = h.AddMember('A')
        const sb = h.AddMember('B')
        const r = await h.Ask()
        expect(r.ok).toBe(true)
        expect(r.members.map((m) => m.name)).toEqual(['A', 'B'])
        expect(r.members.every((m) => m.ok && m.status === 'succeeded')).toBe(true)
        expect(r.members[0]!.artifacts).toEqual(['dist/app.js'])
        expect(r.members[0]!.outputPath).toBe('/os/build')
        // Build called per member with the resolved system + default (first) flavor, and each with
        // its own isolated OutputRootOverride (the member's build/ dir).
        expect(h.build.calls.map((c) => c.storage)).toEqual([sa, sb])
        expect(h.build.calls.every((c) => c.systemId === 'todl' && c.flavorId === 'default')).toBe(true)
        expect(h.build.calls[0]!.options?.OutputRootOverride).toBe('/os/A/build')
        expect(h.build.calls[1]!.options?.OutputRootOverride).toBe('/os/B/build')
        // EnsureMemberGenerated ran, and before the first Build.
        expect(h.workspace.generated).toEqual(['A', 'B'])
        expect(h.build.order[0]).toBe('gen')
    })

    test('a member whose Build result is not Ok fails that member only; the solution aggregates ok:false', async () => {
        const h = new BuildHarness()
        const sa = h.AddMember('A')
        h.AddMember('B')
        h.build.okFor.set(sa, false)
        const r = await h.Ask()
        expect(r.ok).toBe(false)
        expect(r.members[0]).toMatchObject({ name: 'A', ok: false })
        expect(r.members[0]!.problems.some((p) => p.severity === 'error')).toBe(true)
        expect(r.members[1]).toMatchObject({ name: 'B', ok: true })
        // The other member still built (two calls, no throw escaped).
        expect(h.build.calls.length).toBe(2)
    })

    test('a member whose Build throws is caught into ok:false; the other members still build', async () => {
        const h = new BuildHarness()
        const sa = h.AddMember('A')
        h.AddMember('B')
        h.build.throwFor.add(sa)
        const r = await h.Ask()
        expect(r.ok).toBe(false)
        expect(r.members[0]).toMatchObject({ name: 'A', ok: false })
        expect(r.members[0]!.problems.length).toBeGreaterThan(0)
        expect(r.members[1]).toMatchObject({ name: 'B', ok: true })
        expect(h.build.calls.length).toBe(2)
    })

    test('no active solution replies ok:false with a clean error (no throw)', async () => {
        const h = new BuildHarness(false)
        const r = await h.Ask()
        expect(r.ok).toBe(false)
        expect(r.error).toBeDefined()
        expect(r.members).toEqual([])
    })

    test('req.flavor overrides the default flavor at the Build call', async () => {
        const h = new BuildHarness()
        h.AddMember('A')
        const r = await h.Ask({ flavor: 'release' })
        expect(r.ok).toBe(true)
        expect(h.build.calls[0]!.flavorId).toBe('release')
    })

    test('a member with no applicable build system is skipped (ok:true), not failed', async () => {
        const h = new BuildHarness(true, [])
        h.AddMember('A')
        const r = await h.Ask()
        expect(r.ok).toBe(true)
        expect(r.members[0]).toMatchObject({ name: 'A', ok: true, status: 'skipped' })
        expect(h.build.calls.length).toBe(0)
    })

    test('an absent build-system registry fails the whole solution (NOT a silent skip-all)', async () => {
        const h = new BuildHarness(true, [], false)
        h.AddMember('A')
        const r = await h.Ask()
        expect(r.ok).toBe(false)
        expect(r.error).toBeDefined()
        expect(r.members).toEqual([])
        // Nothing was built — the failure is surfaced, not masked as "every member skipped".
        expect(h.build.calls.length).toBe(0)
    })

    test('req.flavor is honoured verbatim even when the resolved system does not offer it', async () => {
        const h = new BuildHarness(true, [{ Id: 'todl', flavors: ['default'] }])
        h.AddMember('A')
        const r = await h.Ask({ flavor: 'ghost' })
        // Deliberate passthrough: the explicit override wins and is handed to Build as-is (the engine
        // validates it); it is NOT silently substituted back to the default.
        expect(h.build.calls[0]!.flavorId).toBe('ghost')
        expect(r.members[0]!.name).toBe('A')
    })

    test('a member whose manifest read/parse fails is isolated; the other members still build', async () => {
        const h = new BuildHarness()
        h.AddMember('A', { badManifest: true })
        h.AddMember('B')
        const r = await h.Ask()
        expect(r.ok).toBe(false)
        expect(r.members[0]).toMatchObject({ name: 'A', ok: false })
        expect(r.members[0]!.problems.length).toBeGreaterThan(0)
        expect(r.members[1]).toMatchObject({ name: 'B', ok: true })
        // Only B built (A failed during manifest resolution, before Build).
        expect(h.build.calls.length).toBe(1)
        expect(h.build.calls[0]!.storage).not.toBeUndefined()
    })

    test('a member whose storage has no local build path fails (isolated); others still build', async () => {
        const h = new BuildHarness()
        h.AddMember('A', { noOsPath: true })
        h.AddMember('B')
        const r = await h.Ask()
        expect(r.ok).toBe(false)
        expect(r.members[0]).toMatchObject({ name: 'A', ok: false, status: 'failed' })
        expect(r.members[0]!.problems.length).toBeGreaterThan(0)
        expect(r.members[1]).toMatchObject({ name: 'B', ok: true })
        // A never reached Build (no isolated output root); B did.
        expect(h.build.calls.length).toBe(1)
    })
})
