import { describe, it, expect } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { ContentHostService, DialogService, DocumentTypeRegistry, SaveOnCloseGuard, SavePromptResult, type IDocument } from '@pragmatic-tech-ai/mural/framework'
import { FakeStorage } from '@pragmatic-tech-ai/todl-runtime'
import { Solution, ProjectFactoryRegistryKey, ProjectNodeKind, SolutionMemberStatus, type SolutionMember } from '@pragmatic-tech-ai/todl'
import { SolutionServices, type ISolutionServices } from '../../../solution-seams/index.js'
import { LiveValidationKey, ProblemsDockKey } from '../../../../projects/index.js'
import { OpenProjectsStore } from '../../../../projects/open-projects-store.js'
import { SolutionOriginRegistry } from '../solution-origin-registry.js'
import { TargetSource } from '../../../../../shared/account-api.js'
import { SolutionWorkspaceService, MemberNewFileParticipantKey, type IMemberNewFileParticipant } from '../solution-workspace-service.js'

// A tracked document: the factory returns one of these per open so a test can assert
// its Path re-points after a rename, or flip IsDirty to drive the close guard.
class FakeDoc
{
    public IsDirty = false
    constructor(public Id: string, public Title: string, public Path: string) {}
}

// The one editor the fake DocumentTypeRegistry resolves (for '.todl'): writes empty
// files, hands back a tracked FakeDoc, and can re-point an open doc (relocatable).
class FakeDocFactory
{
    public readonly opened: FakeDoc[] = []
    constructor(private readonly store: FakeStorage) {}

    public async openFile(_storage: unknown, path: string): Promise<IDocument>
    {
        const doc = new FakeDoc(`doc:${path}`, path, path)
        this.opened.push(doc)
        return doc as unknown as IDocument
    }

    public async saveFile(_doc: IDocument): Promise<void> {}

    public async newFile(storage: FakeStorage, name: string): Promise<string>
    {
        await storage.WriteText(name, '')
        return name
    }

    public relocateOpenFile(doc: IDocument, newPath: string): void
    {
        (doc as unknown as FakeDoc).Path = newPath
    }
}

// Records the order of confirm / tab-close / disk-delete so a test can prove the
// ordering, and stands in for ContentHostService + the close guard's host surface.
class FakeHost
{
    public readonly open: IDocument[] = []
    constructor(private readonly log: string[]) {}

    public readonly previewed: IDocument[] = []
    public get OpenDocuments(): { ToArray(): IDocument[] } { return { ToArray: () => this.open } }
    public Open(doc: IDocument): void { if (!this.open.includes(doc)) this.open.push(doc) }
    public OpenPreview(doc: IDocument): void { if (!this.open.includes(doc)) this.open.push(doc); this.previewed.push(doc) }
    public Promote(_doc: IDocument): void {}
    public guard: SaveOnCloseGuard | undefined
    public async TryClose(doc: IDocument): Promise<boolean>
    {
        if (this.guard !== undefined && !(await this.guard.TryClose(doc))) return false
        this.Close(doc)
        return true
    }
    public Close(doc: IDocument): void { const i = this.open.indexOf(doc); if (i >= 0) this.open.splice(i, 1); this.log.push('close') }
    public Save(doc: IDocument): void { (doc as unknown as FakeDoc).IsDirty = false }
}

interface HarnessOpts
{
    dialogResult?: unknown
    promptResult?: SavePromptResult
    participant?: IMemberNewFileParticipant
    closeProject?: (m: SolutionMember) => void
    calls?: string[]
    versioned?: boolean
    remote?: boolean
}

async function harness(opts: HarnessOpts = {})
{
    const log: string[] = []
    const storage = new FakeStorage('mem://p')
    await storage.WriteText('project.plexus', JSON.stringify({ type: 'architecture', name: 'p' }))
    await storage.WriteText('a.todl', 'x')
    // Log every disk delete in order with the confirm/close events.
    const origDelete = storage.Delete.bind(storage)
    storage.Delete = async (path: string) => { log.push(`delete:${path}`); return origDelete(path) }

    const sol = new Solution('S')
    const member = sol.AddMember('./p', 'architecture')
    member.Status = SolutionMemberStatus.Resolved
    member.Storage = storage

    const provider = new ServiceProvider()
    const host = new FakeHost(log)
    const factory = new FakeDocFactory(storage)
    // Every dialog shown, captured by title + message (the VM's Message) so a test can assert
    // the right feedback surfaced.
    const shown: { title: string; message: string }[] = []
    provider.registerInstance(ContentHostService.Key, host as never)
    provider.registerInstance(DocumentTypeRegistry.Key, {
        GetByExtension: (ext: string) => (ext === '.todl' ? { Factory: FakeDocFactory } : undefined),
    } as never)
    provider.registerInstance(ServiceProvider.tokenFor(FakeDocFactory), factory as never)
    provider.registerInstance(DialogService.Key, {
        Show: async (opt: { Title: string; Content: { Message?: string } }) => {
            log.push('confirm')
            shown.push({ title: opt.Title, message: opt.Content?.Message ?? '' })
            return opts.dialogResult
        },
        Close: () => {},
    } as never)
    host.guard = new SaveOnCloseGuard(provider, async () => opts.promptResult ?? SavePromptResult.DontSave)
    const services: { -readonly [K in keyof ISolutionServices]?: unknown } = {
        Manager: {
            ActiveSolution: sol,
            CloseProject: async (m: SolutionMember) => { opts.closeProject?.(m) },
        },
    }
    provider.registerInstance(SolutionServices.Key, services as unknown as ISolutionServices)
    const removedFromSession: string[] = []
    provider.registerInstance(OpenProjectsStore.Key, {
        List: async () => [], Add: async () => {},
        Remove: async (f: string) => { removedFromSession.push(f) },
    } as never)
    if (opts.participant !== undefined) provider.registerInstance(MemberNewFileParticipantKey, opts.participant)
    if (opts.calls !== undefined)
    {
        const calls = opts.calls
        provider.registerInstance(ProjectFactoryRegistryKey, { factoryFor: () => (opts.versioned === true ? { getVersion: () => '1.0.0', setVersion: () => {} } : undefined) } as never)
        services.Language = {
            ConsumerIdOf: async () => 'consumer-id',
            Invalidate: (id: string) => { calls.push(`invalidate:${id}`) },
            SyncBuildState: async () => { calls.push('sync-build-state') },
        }
        if (opts.remote === true)
        {
            const registry = new SolutionOriginRegistry()
            registry.Register(sol, { Source: TargetSource.Cloud, Name: 'dev1' } as never, 'S')
            provider.registerInstance(SolutionOriginRegistry.Key, registry)
        }
        provider.registerInstance(LiveValidationKey, {
            ResyncProject: async (id: string) => { calls.push(`resync:${id}`) },
            RefreshBases: async () => { calls.push('validation-refresh') },
        } as never)
    }

    const service = new SolutionWorkspaceService(provider)
    return { service, member, storage, host, factory, log, sol, shown, removedFromSession, provider }
}

describe('SolutionWorkspaceService', () =>
{
    it('PublishMember falls back to a new BuildService when the facade resolves but Build is undefined', async () =>
    {
        const { service, member, provider } = await harness({ calls: [], versioned: true })
        let expanded = 0
        provider.registerInstance(ProblemsDockKey, { Expand: () => { expanded++ } } as never)
        await expect(service.PublishMember(member)).resolves.toBeUndefined()
        expect(expanded).toBe(1)   // the fallback BuildService ran (fake project fails to publish) and reported
    })

    it('OpenMemberFile(preview) routes through the host preview slot; permanent routes through Open', async () =>
    {
        const { service, member, host } = await harness()
        await service.OpenMemberFile(member, 'a.todl', ProjectNodeKind.Todl, true)
        expect(host.previewed).toHaveLength(1)   // single-click / keyboard → ephemeral preview tab
        expect(host.open).toHaveLength(1)

        // Re-opening the same file permanently (double-click) does NOT preview it again.
        await service.OpenMemberFile(member, 'a.todl', ProjectNodeKind.Todl, false)
        expect(host.previewed).toHaveLength(1)
        expect(host.open).toHaveLength(1)
    })

    it('a folder open is a no-op regardless of the preview flag', async () =>
    {
        const { service, member, host } = await harness()
        await service.OpenMemberFile(member, 'sub', ProjectNodeKind.Folder, true)
        expect(host.previewed).toHaveLength(0)
        expect(host.open).toHaveLength(0)
    })

    it('Delete confirms, then closes the open tab BEFORE the engine deletes (CanRemove ordering)', async () =>
    {
        const { service, member, storage, log } = await harness({ dialogResult: true })
        await service.OpenPath(member, 'a.todl')   // open a tab for the file
        log.length = 0                              // ignore the open; track the delete flow
        await service.DeleteMemberFiles(member, ['a.todl'])
        expect(log).toEqual(['confirm', 'close', 'delete:a.todl'])
        expect(await storage.Exists('a.todl')).toBe(false)
    })

    it('Delete declined at the confirm leaves the file (engine never runs)', async () =>
    {
        const { service, member, storage, log } = await harness({ dialogResult: false })
        await service.DeleteMemberFiles(member, ['a.todl'])
        expect(log).toEqual(['confirm'])
        expect(await storage.Exists('a.todl')).toBe(true)
    })

    it('Rename re-points the open tab via OnMoved', async () =>
    {
        const { service, member, storage } = await harness()
        const doc = (await service.OpenPath(member, 'a.todl')) as unknown as FakeDoc
        await service.RenameMemberFile(member, 'a.todl', 'b.todl')
        expect(await storage.Exists('b.todl')).toBe(true)
        expect(await storage.Exists('a.todl')).toBe(false)
        expect(doc.Path).toBe('b.todl')
    })

    it('NewFile runs the participant; a veto deletes the just-created file and opens no tab', async () =>
    {
        const vetoer: IMemberNewFileParticipant = { OnCreated: async () => false }
        const { service, member, storage, host } = await harness({ participant: vetoer })
        await service.NewFileForMember(member, '', { extension: '.todl', kind: 'model', displayName: 'Model' })
        expect(await storage.Exists('model.todl')).toBe(false)
        expect(host.open.length).toBe(0)
    })

    it('NewFile keeps the file and opens a tab when the participant approves', async () =>
    {
        const keeper: IMemberNewFileParticipant = { OnCreated: async () => true }
        const { service, member, storage, host } = await harness({ participant: keeper })
        await service.NewFileForMember(member, '', { extension: '.todl', kind: 'model', displayName: 'Model' })
        expect(await storage.Exists('model.todl')).toBe(true)
        expect(host.open.length).toBe(1)
    })

    it('CloseMember runs the dirty guard; a Cancel vetoes the whole close', async () =>
    {
        let closed = false
        const { service, member } = await harness({
            promptResult: SavePromptResult.Cancel,
            closeProject: () => { closed = true },
        })
        const doc = (await service.OpenPath(member, 'a.todl')) as unknown as FakeDoc
        doc.IsDirty = true
        await service.CloseMember(member)
        expect(closed).toBe(false)   // the engine close never ran — CanClose vetoed
    })

    it('CloseMember proceeds when the dirty guard resolves (Don\'t Save)', async () =>
    {
        let closed = false
        const { service, member } = await harness({
            promptResult: SavePromptResult.DontSave,
            closeProject: () => { closed = true },
        })
        const doc = (await service.OpenPath(member, 'a.todl')) as unknown as FakeDoc
        doc.IsDirty = true
        await service.CloseMember(member)
        expect(closed).toBe(true)
    })

    it('CloseMember drops the project from the persisted open-projects session', async () =>
    {
        const { service, member, removedFromSession } = await harness()
        await service.CloseMember(member)
        expect(removedFromSession).toHaveLength(1)
    })

    it('Rename to an existing name surfaces a collision message (not a silent no-op)', async () =>
    {
        const { service, member, storage, shown } = await harness()
        await storage.WriteText('b.todl', 'y')
        await service.RenameMemberFile(member, 'a.todl', 'b.todl')
        expect(shown).toContainEqual({ title: 'Rename', message: '"b.todl" already exists.' })
        expect(await storage.Exists('a.todl')).toBe(true)   // not renamed away
    })

    it('Rename to an invalid name surfaces feedback', async () =>
    {
        const { service, member, shown } = await harness()
        await service.RenameMemberFile(member, 'a.todl', 'x/y')
        expect(shown).toContainEqual({ title: 'Rename', message: "That name isn't valid." })
    })

    it('Move reports skipped items when the destination already has the name', async () =>
    {
        const { service, member, storage, shown } = await harness()
        await storage.CreateDirectory('dest')
        await storage.WriteText('dest/a.todl', 'z')
        await service.MoveMemberNodes(member, ['a.todl'], 'dest')
        expect(shown.some((s) => s.title === 'Move' && s.message.includes('1 item'))).toBe(true)
    })

    it('Delete confirm count collapses a folder + a file inside it to the one root deleted', async () =>
    {
        const { service, member, storage, shown } = await harness({ dialogResult: false })
        await storage.CreateDirectory('dir')
        await storage.WriteText('dir/x.todl', 'q')
        await service.DeleteMemberFiles(member, ['dir', 'dir/x.todl'])
        expect(shown[0]!.message).toContain('folder "dir"')          // single-root wording
        expect(shown[0]!.message).not.toContain('these 2 items')     // not a 2-item batch
    })

    it('RefreshFolders invalidates the member bases then resyncs + refreshes validation; unknown folders are skipped', async () =>
    {
        const calls: string[] = []
        const { service } = await harness({ calls })
        await service.RefreshFolders(['mem://p', 'mem://nope'])
        expect(calls[0]).toBe('invalidate:consumer-id')
        expect(calls.filter((c) => c.startsWith('resync:'))).toHaveLength(1)
        expect(calls.filter((c) => c === 'validation-refresh')).toHaveLength(1)
    })

    it('RefreshFolders on a REMOTE member skips the local refresh path and syncs build state instead', async () =>
    {
        const calls: string[] = []
        const { service } = await harness({ calls, remote: true })
        await service.RefreshFolders(['mem://p', 'mem://nope'])
        expect(calls).toEqual(['sync-build-state'])
    })

    it('RefreshFolders on a remote solution re-syncs build state once however many folders match', async () =>
    {
        const calls: string[] = []
        const { service } = await harness({ calls, remote: true })
        await service.RefreshFolders(['mem://p', 'mem://p'])
        expect(calls).toEqual(['sync-build-state'])
    })
})
