import { describe, expect, it } from 'vitest'
import { HostKind, ShellCompositionRoot } from '@pragmatic-tech-ai/mural/runtime'
import { Observable } from '@pragmatic-tech-ai/todl-runtime'
import { Solution, SolutionLanguageService, SolutionManagerService } from '@pragmatic-tech-ai/todl'
import type { BuildStateChangedPayload, PublishDiagnosticsParams, SolutionGraphChangePayload, StorageChangedPayload } from '@pragmatic-tech-ai/pragmatic-protocol'
import type { IOpenFromEnvManager } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/open-from-environment-flow.js'
import { ProjectCommandsService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/project-commands-service.js'
import { AccountServiceKey } from '@pragmatic-tech-ai/plexus-core/renderer/modules/account/account-service.js'
import { DialogService } from '@pragmatic-tech-ai/mural/framework'
import { SolutionOriginRegistry } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/solution-origin-registry.js'
import { SolutionOriginKind, SolutionOrigins } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/solution-origin.js'
import { OriginSelectedSolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams/origin-selected-solution-services.js'
import { IntegratedSolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams/integrated-solution-services.js'
import { RemoteSolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams/remote/remote-solution-services.js'
import { RemoteLanguageService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams/remote/remote-language-service.js'
import { IpcDevSession } from '@pragmatic-tech-ai/plexus-core/renderer/modules/dev-session/ipc-dev-session.js'
import type { IDevSessionBridge } from '@pragmatic-tech-ai/plexus-core/renderer/modules/dev-session/dev-session-bridge.js'
import { DevStorageSessionKeys } from '@pragmatic-tech-ai/plexus-core/renderer/modules/storage/dev-storage-session-key.js'
import { DevEnvironmentLocation } from '@pragmatic-tech-ai/plexus-core/renderer/modules/storage/dev-environment-location.js'
import { RemoteFileStorage } from '@pragmatic-tech-ai/plexus-core/renderer/modules/storage/remote-file-storage.js'
import { StorageService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/storage/index.js'
import { TargetSource, TargetStatus, type TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'

// Drives open_solution's by-ref open (no picker) with real ProjectCommandsService.OpenSolutionByRef -> OpenFromEnvironmentFlow, IpcDevSession,
// RemoteFileStorage, SolutionOriginRegistry/SolutionOrigins, OriginSelectedSolutionServices and
// RemoteSolutionServices/RemoteLanguageService. Two stand-ins: FakeEnvBridge plays the Electron preload
// bridge AND the environment's dev host in one (it answers the RelayReply envelopes the main process
// would relay, keeps the environment's source in memory, records each storage write, and pushes
// GraphChanged after it "recomposes"); FakeManager plays the engine's SolutionManagerService (opening
// a solution rooted in the remote storage). Electron and the socket are not booted.

class Fixture
{
    public static readonly EnvName = 'dev'
    public static readonly SolutionName = 'orders'
    public static readonly ManifestPath = 'orders.pksln'
    public static readonly ManifestText = 'manifest'
    public static readonly MemberPath = 'app/model.todl'
    public static readonly OriginalText = 'entity A;'
    public static readonly EditedText = 'entity A; entity B;'
    public static readonly OpenLog = 'open:'
    public static readonly CloseLog = 'close'
    public static readonly SelectLog = 'select:'
    public static readonly MissingPrefix = 'missing '
    public static readonly ActiveSolutionProperty = 'ActiveSolution'
    public static readonly HostName = 'origin-selected-integration'
    public static readonly RecomposedMember = 'app'
    public static readonly RecomposedFile = 'app/model.todl'
    public static readonly Location = DevEnvironmentLocation.Build(Fixture.EnvName, Fixture.SolutionName)
    public static readonly LocalFolder = '/projects/acme'
    public static readonly Ref: TargetRef = { Name: Fixture.EnvName, Source: TargetSource.Platform }
}

class FakeEnvBridge
{
    public readonly Log: string[] = []
    public readonly Writes: Array<{ Path: string; Content: string }> = []
    public readonly Files = new Map<string, string>([[Fixture.ManifestPath, Fixture.ManifestText], [Fixture.MemberPath, Fixture.OriginalText]])
    public Authoring: string | undefined
    private readonly graph: Array<(c: SolutionGraphChangePayload) => void> = []

    public Open(target: TargetRef): Promise<unknown> { this.Log.push(Fixture.OpenLog + target.Name); return FakeEnvBridge.Ok(undefined) }
    public Close(): Promise<unknown> { this.Log.push(Fixture.CloseLog); return FakeEnvBridge.Ok(undefined) }

    public SelectAuthoring(id: string): Promise<unknown>
    {
        this.Log.push(Fixture.SelectLog + id)
        this.Authoring = id
        return FakeEnvBridge.Ok({ solutionId: id })
    }

    public ReadText(path: string): Promise<unknown>
    {
        const text = this.Files.get(path)
        return Promise.resolve(text === undefined ? { Ok: false, Error: { Message: Fixture.MissingPrefix + path } } : { Ok: true, Value: text })
    }

    public WriteText(path: string, content: string): Promise<unknown>
    {
        this.Writes.push({ Path: path, Content: content })
        this.Files.set(path, content)
        this.Recompose()
        return FakeEnvBridge.Ok(undefined)
    }

    public ActiveSolution(): Promise<unknown> { return FakeEnvBridge.Ok(null) }

    public OnGraphChanged(handler: (c: SolutionGraphChangePayload) => void): () => void
    {
        this.graph.push(handler)
        return () => { this.graph.splice(this.graph.indexOf(handler), 1) }
    }

    public OnBuildStateChanged(_h: (p: BuildStateChangedPayload) => void): () => void { return () => undefined }
    public OnDiagnostics(_h: (p: PublishDiagnosticsParams) => void): () => void { return () => undefined }
    public OnChanged(_h: (c: StorageChangedPayload) => void): () => void { return () => undefined }

    // The server recomposed the shared graph: every subscribed client is pushed the change.
    public Recompose(): void
    {
        for (const handler of [...this.graph]) handler({ memberIds: [Fixture.RecomposedMember], fileIds: [Fixture.RecomposedFile] })
    }

    public get Subscribers(): number { return this.graph.length }

    public AsBridge(): IDevSessionBridge { return this as unknown as IDevSessionBridge }

    private static Ok(value: unknown): Promise<unknown> { return Promise.resolve({ Ok: true, Value: value }) }
}

class FakeManager extends Observable implements IOpenFromEnvManager
{
    public Manifest: string | undefined
    private active: Solution | undefined

    public constructor(private readonly session: IpcDevSession)
    {
        super()
    }

    public get ActiveSolution(): Solution | undefined { return this.active }

    public readonly OpenedLocations: string[] = []

    public async OpenSolution(location: string): Promise<void>
    {
        this.OpenedLocations.push(location)
        let next: Solution
        if (DevEnvironmentLocation.Is(location))
        {
            const root = DevEnvironmentLocation.RootOf(location)
            const storage = new RemoteFileStorage(this.session, root)
            this.Manifest = await storage.ReadText(Fixture.ManifestPath)
            next = new Solution(root, storage)
        }
        else
        {
            next = new Solution(location)
        }
        const old = this.active
        this.active = next
        this.RaisePropertyChanged(Fixture.ActiveSolutionProperty, old, next)
    }

    public async CloseSolution(): Promise<void>
    {
        const old = this.active
        this.active = undefined
        this.RaisePropertyChanged(Fixture.ActiveSolutionProperty, old, undefined)
    }
}

class AccountStub
{
    public async Targets(): Promise<unknown>
    {
        return { Contribute: [{ Id: 'platform:dev', Name: Fixture.EnvName, Status: TargetStatus.Running, Source: TargetSource.Platform }], Publish: [] }
    }
}

class Rig
{
    public readonly Server = new FakeEnvBridge()
    public readonly Session = new IpcDevSession(this.Server.AsBridge())
    public readonly Manager = new FakeManager(this.Session)
    public readonly Registry = new SolutionOriginRegistry()
    public readonly Provider = new ShellCompositionRoot(new HostKind(Fixture.HostName)).Provider
    public readonly Services: OriginSelectedSolutionServices
    public readonly Commands: ProjectCommandsService
    public readonly LocalLanguage = {}

    public constructor()
    {
        this.Provider.registerInstance(SolutionManagerService.Key, this.Manager as unknown as SolutionManagerService)
        this.Provider.registerInstance(SolutionLanguageService.Key, this.LocalLanguage as unknown as SolutionLanguageService)
        // Intentionally inert: this path never touches the local StorageService (Remote storage comes from the session).
        this.Provider.registerInstance(StorageService.Key, {} as unknown as StorageService)
        this.Provider.registerInstance(DevStorageSessionKeys.Session, this.Session)
        this.Provider.registerInstance(SolutionOriginRegistry.Key, this.Registry)
        this.Provider.registerInstance(DialogService.Key, {} as never)
        this.Provider.registerInstance(AccountServiceKey, new AccountStub() as never)
        this.Services = new OriginSelectedSolutionServices(this.Provider)
        this.Commands = new ProjectCommandsService(this.Provider)
    }
}

describe('open_solution by-ref integration (ProjectCommandsService.OpenSolutionByRef -> flow -> IpcDevSession -> fake environment)', () =>
{
    it('opens a dev-environment ref through the held session: bind, select authoring, switch to remote storage', async () =>
    {
        const rig = new Rig()
        expect(rig.Services.Current).toBeInstanceOf(IntegratedSolutionServices)
        const before = rig.Manager.ActiveSolution
        const outcome = await rig.Commands.OpenSolutionByRef(Fixture.Location)
        expect(outcome).toEqual({ opened: true })
        expect(rig.Server.Log).toEqual([Fixture.OpenLog + Fixture.EnvName, Fixture.SelectLog + Fixture.SolutionName])
        expect(rig.Manager.ActiveSolution).not.toBe(before)
        expect(rig.Manager.ActiveSolution!.Storage).toBeInstanceOf(RemoteFileStorage)
        expect(rig.Manager.Manifest).toBe(Fixture.ManifestText)
        expect(rig.Services.Current).toBeInstanceOf(RemoteSolutionServices)
        expect(rig.Services.Language).toBeInstanceOf(RemoteLanguageService)
    })

    it('opens a local folder ref straight through the manager with no session bind', async () =>
    {
        const rig = new Rig()
        const outcome = await rig.Commands.OpenSolutionByRef(Fixture.LocalFolder)
        expect(outcome).toEqual({ opened: true })
        expect(rig.Manager.OpenedLocations).toEqual([Fixture.LocalFolder])
        expect(rig.Server.Log).toEqual([])
        expect(rig.Services.Current).toBeInstanceOf(IntegratedSolutionServices)
    })
})
