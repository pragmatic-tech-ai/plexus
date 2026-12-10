import { describe, it, expect } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { DialogService } from '@pragmatic-tech-ai/mural/framework'
import { Observable } from '@pragmatic-tech-ai/todl-runtime'
import { PROJECT_MANIFEST_FILENAME } from '@pragmatic-tech-ai/todl'
import { PublishedBasesKey } from '../../../../projects/index.js'
import { SolutionManagerService, Solution } from '@pragmatic-tech-ai/todl'
import { OpenProjectsStore } from '../../../../projects/open-projects-store.js'
import { RecentProjectsService } from '../../../../projects/recent-projects-service.js'
import { StorageService } from '../../../storage/index.js'
import { SolutionServices, type ISolutionServices } from '../../../solution-seams/index.js'
import { ProjectCommandsService } from '../project-commands-service.js'
import { AccountServiceKey } from '../../../account/account-service.js'
import { EnvSolutionListerKey } from '../../../env-solutions/index.js'
import { DevStorageSessionKeys } from '../../../storage/dev-storage-session-key.js'
import { SolutionOriginRegistry } from '../solution-origin-registry.js'
import { NewProjectDialogModel, ProjectTypeChoice } from '../../../../projects/new-project-dialog-model.js'
import { TargetSource, TargetStatus, type AccountTargets, type TargetRef } from '../../../../../shared/account-api.js'

// A SolutionManagerService stand-in: records the locations it is asked to open and swaps the active
// solution so OpenSolutionByRef can see it change.
class FakeSolutionManager extends Observable
{
    public readonly OpenedLocations: string[] = []
    private active: Solution | undefined = undefined

    public get ActiveSolution(): Solution | undefined { return this.active }

    public async OpenSolution(location: string): Promise<void>
    {
        this.OpenedLocations.push(location)
        const old = this.active
        this.active = new Solution(location)
        this.RaisePropertyChanged('ActiveSolution', old, this.active)
    }

    public async CloseSolution(): Promise<void>
    {
        const old = this.active
        this.active = undefined
        this.RaisePropertyChanged('ActiveSolution', old, undefined)
    }
}

// The held dev session the open-from-environment flow drives: records the target it was bound to.
class FakeHeldSession
{
    public readonly OpenedWith: TargetRef[] = []

    public async Open(target: TargetRef): Promise<void> { this.OpenedWith.push(target) }
    public async Close(): Promise<void> {}
    public async SelectAuthoring(_id: string): Promise<unknown> { return undefined }
}

// An account seam offering one running Development environment, so a dev-environment ref's source resolves.
class FakeAccount
{
    public constructor(private readonly targets: AccountTargets) {}
    public async Targets(): Promise<AccountTargets> { return this.targets }
}

// A solution storage double: a flat path -> content map, recording every Exists probe.
class FakeMemoryStorage
{
    public readonly Files = new Map<string, string>()
    public readonly ExistsProbes: string[] = []
    public get Root(): string { return 'remote://sol' }
    public async Exists(path: string): Promise<boolean> { this.ExistsProbes.push(path); return this.Files.has(path) }
    public async WriteText(path: string, content: string): Promise<void> { this.Files.set(path, content) }
    public async CreateDirectory(_path: string): Promise<void> {}
}

// The create-project harness: a titled active solution over a fake (remote-shaped) storage, a fake
// project factory that writes a manifest into whatever storage it is handed, and a local storage
// registry that records every CreateStorage / explicit-backend Create. Observe WHERE the project lands.
class CreateHarness
{
    public readonly Provider = new ServiceProvider()
    public readonly Remote = new FakeMemoryStorage()
    public readonly LocalCreated: string[] = []
    public readonly ExplicitBackendCreates: string[] = []
    public readonly LocalOpened: string[] = []
    public readonly Solution: object

    public constructor(remoteOrigin: boolean)
    {
        const remote = this.Remote
        this.Solution = {
            HasLocation: true,
            Storage: remote,
            AddMember: (name: string, type: string) => ({ Ref: { path: name, type }, IsResolved: false, Storage: undefined as unknown }),
            OpenOne: async (member: { IsResolved: boolean }) => { member.IsResolved = true },
        }
        const manager = {
            ActiveSolution: this.Solution,
            Save: async () => {},
            OpenProject: async (folder: string) => { this.LocalOpened.push(folder); return { IsResolved: true, Ref: { path: folder }, Storage: undefined } },
        }
        const storages = {
            CreateStorage: (loc: string) => { this.LocalCreated.push(loc); return { Exists: async () => false, CreateDirectory: async () => {}, WriteText: async () => {} } },
            Create: (id: string) => { this.ExplicitBackendCreates.push(id); return { Exists: async () => false } },
        }
        const factory = { createProject: async (storage: { WriteText(p: string, c: string): Promise<void> }) => { await storage.WriteText(PROJECT_MANIFEST_FILENAME, '{}') } }
        this.Provider.registerInstance(SolutionServices.Key, { Storage: storages, Manager: manager } as unknown as ISolutionServices)
        this.Provider.registerInstance(SolutionManagerService.Key, manager as never)
        this.Provider.registerInstance(SolutionManagerService.StorageRegistryKey, storages as never)
        this.Provider.registerInstance(SolutionManagerService.ProjectFactoryRegistryKey, { factoryFor: () => factory } as never)
        this.Provider.registerInstance(OpenProjectsStore.Key, { List: async () => [], Add: async () => {}, Remove: async () => {} } as never)
        this.Provider.registerInstance(RecentProjectsService.Key, { Add: async () => {} } as never)
        const origins = new SolutionOriginRegistry()
        if (remoteOrigin) origins.Register(this.Solution as never, { Name: 'prod', Source: TargetSource.Console }, 'billing')
        this.Provider.registerInstance(SolutionOriginRegistry.Key, origins)
    }

    public Service(): ProjectCommandsService { return new ProjectCommandsService(this.Provider) }
}

describe('ProjectCommandsService', () =>
{
    it('CreateProject into a remote-origin active solution calls the engine with no location', async () =>
    {
        const h = new CreateHarness(true)
        const outcome = await h.Service().CreateProject({ type: 'architecture', name: 'p', location: '/ignored/local' })
        expect(outcome.created).toBe(true)
        // Created inside the solution's own remote store, scoped by name; never via a local folder.
        expect(h.Remote.Files.has(`p/${PROJECT_MANIFEST_FILENAME}`)).toBe(true)
        expect(h.LocalCreated).toEqual([])
        expect(h.LocalOpened).toEqual([])
        expect(h.ExplicitBackendCreates).toEqual([])
    })

    it('CreateProject treats a remote-origin solution with no storage as local', async () =>
    {
        const h = new CreateHarness(true)
        ;(h.Solution as { Storage?: unknown }).Storage = undefined
        const outcome = await h.Service().CreateProject({ type: 'architecture', name: 'p', location: '/work' })
        expect(outcome.created).toBe(true)
        expect(h.Remote.Files.size).toBe(0)
        expect(h.LocalOpened).toEqual(['/work/p'])
    })

    it('CreateProject local still passes the chosen location', async () =>
    {
        const h = new CreateHarness(false)
        const outcome = await h.Service().CreateProject({ type: 'architecture', name: 'p', location: '/work' })
        expect(outcome.created).toBe(true)
        expect(h.LocalOpened).toEqual(['/work/p'])
        expect(h.LocalCreated).toContain('/work/p')
        expect(h.Remote.Files.size).toBe(0)
        expect(h.Remote.ExistsProbes).toEqual([])
    })

    it("ValidateNewProject uses the active solution's remote storage for a remote solution", async () =>
    {
        const h = new CreateHarness(true)
        const error = await (h.Service() as never as { ValidateNewProject(r: unknown): Promise<string | null> })
            .ValidateNewProject({ type: 'architecture', name: ' p ', location: '/ignored/local' })
        expect(error).toBeNull()
        expect(h.Remote.ExistsProbes).toEqual([`p/${PROJECT_MANIFEST_FILENAME}`])
        expect(h.ExplicitBackendCreates).toEqual([])
        expect(h.LocalCreated).toEqual([])
    })

    it('ValidateNewProject flags an existing remote member name', async () =>
    {
        const h = new CreateHarness(true)
        h.Remote.Files.set(`p/${PROJECT_MANIFEST_FILENAME}`, '{}')
        const outcome = await h.Service().CreateProject({ type: 'architecture', name: 'p', location: '/ignored/local' })
        expect(outcome.created).toBe(false)
        expect(outcome.error).toBe('That folder already contains a project.')
        // Only the validation probe ran: the engine was never reached.
        expect(h.Remote.ExistsProbes).toEqual([`p/${PROJECT_MANIFEST_FILENAME}`])
    })

    it('exposes the Open / New project commands the command bar binds to', () =>
    {
        const svc = new ProjectCommandsService(new ServiceProvider())
        expect(svc.OpenProjectCommand).toBeDefined()
        expect(svc.NewProjectCommand).toBeDefined()
    })

    it('enables Open from dev environment only when the account, lister, held session and origin registry are all registered', () =>
    {
        const empty = new ProjectCommandsService(new ServiceProvider())
        expect(empty.OpenFromEnvironmentCommand.CanExecute()).toBe(false)
        expect(empty.NewInEnvironmentCommand.CanExecute()).toBe(false)
        const provider = new ServiceProvider()
        provider.registerInstance(AccountServiceKey, {} as never)
        provider.registerInstance(EnvSolutionListerKey, {} as never)
        provider.registerInstance(DevStorageSessionKeys.Session, {} as never)
        const partial = new ProjectCommandsService(provider)
        expect(partial.OpenFromEnvironmentCommand.CanExecute()).toBe(false)
        expect(partial.NewInEnvironmentCommand.CanExecute()).toBe(false)
        provider.registerInstance(SolutionOriginRegistry.Key, new SolutionOriginRegistry())
        expect(partial.OpenFromEnvironmentCommand.CanExecute()).toBe(true)
        expect(partial.NewInEnvironmentCommand.CanExecute()).toBe(true)
    })

    it('CreateProject refuses a folder that already holds a project (no engine call)', async () =>
    {
        const provider = new ServiceProvider()
        provider.registerInstance(SolutionServices.Key, { Storage: { CreateStorage: () => ({ Exists: async () => true }) } } as unknown as ISolutionServices)
        provider.registerInstance(SolutionManagerService.Key, new FakeSolutionManager() as never)
        provider.registerInstance(PublishedBasesKey, { ListMetaModels: async () => [], ListLibraries: async () => [] } as never)
        const svc = new ProjectCommandsService(provider)
        const outcome = await svc.CreateProject({ type: 'architecture', name: 'p', location: '/work' })
        expect(outcome.created).toBe(false)
        expect(outcome.error).toBe('That folder already contains a project.')
    })

    it('RestoreSession reopens every folder in the session store via the engine lifecycle', async () =>
    {
        const opened: string[] = []
        const provider = new ServiceProvider()
        provider.registerInstance(OpenProjectsStore.Key, {
            List: async () => ['/work/a', '/work/b'], Add: async () => {}, Remove: async () => {},
        } as never)
        provider.registerInstance(RecentProjectsService.Key, { Add: async () => {} } as never)
        provider.registerInstance(SolutionManagerService.StorageRegistryKey, {
            CreateStorage: () => ({ Exists: async () => true }),
        } as never)
        provider.registerInstance(SolutionServices.Key, {
            Manager: { OpenProject: async (folder: string) => { opened.push(folder); return {} } },
        } as unknown as ISolutionServices)
        await new ProjectCommandsService(provider).RestoreSession()
        expect(opened).toEqual(['/work/a', '/work/b'])
    })

    it('ApplyPrefill sets name/location and selects the matching type', () =>
    {
        const form = ProjectCommandsServiceTestForms.Plain(['board', 'library'])
        ProjectCommandsService.ApplyPrefill(form, { name: 'Acme', location: 'C:/acme', type: 'library' })
        expect(form.Name).toBe('Acme')
        expect(form.Location).toBe('C:/acme')
        expect(form.SelectedType?.Type).toBe('library')
    })

    it('ApplyPrefill ignores an unknown type and missing fields', () =>
    {
        const form = ProjectCommandsServiceTestForms.Plain(['board'])
        ProjectCommandsService.ApplyPrefill(form, { type: 'nope' })
        expect(form.SelectedType?.Type).toBe('board')
        expect(form.Name).toBe('')
    })

    it('ApplyPrefill selects the prefilled meta-model and checks the prefilled libraries', () =>
    {
        const form = ProjectCommandsServiceTestForms.Arch()
        ProjectCommandsService.ApplyPrefill(form, {
            type: 'architecture',
            metaModels: [{ id: 'tech-architecture', version: '0.1.0' }],
            libraries: [{ id: 'microsoft', version: '0.1.0' }],
        })
        expect(form.SelectedMetaModels).toEqual([{ id: 'tech-architecture', version: '0.1.0' }])
        expect(form.SelectedLibraries).toEqual([{ id: 'microsoft', version: '0.1.0' }])
    })

    it('ApplyPrefill ignores meta-model/library refs not among the published choices', () =>
    {
        const form = ProjectCommandsServiceTestForms.Arch()
        ProjectCommandsService.ApplyPrefill(form, {
            type: 'architecture',
            metaModels: [{ id: 'nope', version: '9' }],
            libraries: [{ id: 'ghost', version: '1' }],
        })
        expect(form.SelectedMetaModels).toEqual([])
        expect(form.SelectedLibraries).toEqual([])
    })

    it('OpenSolutionByRef opens a local folder ref straight through the manager', async () =>
    {
        const provider = new ServiceProvider()
        const manager = new FakeSolutionManager()
        provider.registerInstance(SolutionManagerService.Key, manager as never)
        const outcome = await new ProjectCommandsService(provider).OpenSolutionByRef('/local/path')
        expect(manager.OpenedLocations).toEqual(['/local/path'])
        expect(outcome.opened).toBe(true)
        expect(outcome.error).toBeUndefined()
    })

    it('OpenSolutionByRef resolves a dev-environment ref to a TargetRef and opens it through the flow', async () =>
    {
        const provider = new ServiceProvider()
        const manager = new FakeSolutionManager()
        const session = new FakeHeldSession()
        provider.registerInstance(SolutionManagerService.Key, manager as never)
        provider.registerInstance(DevStorageSessionKeys.Session, session as never)
        provider.registerInstance(SolutionOriginRegistry.Key, new SolutionOriginRegistry())
        provider.registerInstance(DialogService.Key, {} as never)
        // No EnvSolutionLister / PromptService registered: the by-ref path must not resolve them
        // (regression guard — eager resolution in the shared flow factory would throw here).
        provider.registerInstance(AccountServiceKey, new FakeAccount({
            Contribute: [{ Id: 'console:prod', Name: 'prod', Status: TargetStatus.Running, Source: TargetSource.Console }],
            Publish: [],
        }) as never)
        const outcome = await new ProjectCommandsService(provider).OpenSolutionByRef('dev-environment://prod/billing')
        expect(session.OpenedWith).toEqual([{ Name: 'prod', Source: TargetSource.Console }])
        expect(manager.OpenedLocations).toEqual(['dev-environment://prod/billing'])
        expect(outcome.opened).toBe(true)
    })

    it('OpenSolutionByRef reports an error when a dev-environment ref names an unknown environment', async () =>
    {
        const provider = new ServiceProvider()
        provider.registerInstance(SolutionManagerService.Key, new FakeSolutionManager() as never)
        provider.registerInstance(DevStorageSessionKeys.Session, new FakeHeldSession() as never)
        provider.registerInstance(SolutionOriginRegistry.Key, new SolutionOriginRegistry())
        provider.registerInstance(DialogService.Key, {} as never)
        provider.registerInstance(AccountServiceKey, new FakeAccount({ Contribute: [], Publish: [] }) as never)
        const outcome = await new ProjectCommandsService(provider).OpenSolutionByRef('dev-environment://prod/billing')
        expect(outcome.opened).toBe(false)
        expect(outcome.error).toBeDefined()
    })
})

// Inert-stub New Project forms (fs/validate/close are unused by ApplyPrefill).
class ProjectCommandsServiceTestForms
{
    public static Plain(types: string[]): NewProjectDialogModel
    {
        const choices = types.map((t) => new ProjectTypeChoice(t, t, `${t} project`))
        return new NewProjectDialogModel(choices, {} as never, async () => null, () => {})
    }

    public static Arch(): NewProjectDialogModel
    {
        const choices = [new ProjectTypeChoice('architecture', 'Architecture', 'arch project', true, true)]
        const metaModels = [{ id: 'tech-architecture', version: '0.1.0' }]
        const libraries = [{ id: 'microsoft', version: '0.1.0' }, { id: 'aws', version: '0.2.0' }]
        return new NewProjectDialogModel(choices, {} as never, async () => null, () => {}, metaModels, libraries)
    }
}
