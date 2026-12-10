// project-commands-service.ts — the Open / New project commands the Solution Explorer's
// command bar binds to, plus the New Project form builder (NewProjectFormFor / ApplyPrefill)
// and the single CreateProject entry the agent's create card shares. Built over the todl
// engine's ProjectLifecycle (create / open as typed outcomes + recents tracking); this class
// adds only the UI: the Open Project / New Project dialogs and failure feedback.
import { ServiceBase, ServiceKey, RelayCommand, type ICommand, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { DialogService } from '@pragmatic-tech-ai/mural/framework'
import {
    PROJECT_MANIFEST_FILENAME,
} from '@pragmatic-tech-ai/todl'
import { ProjectFactoryRegistryKey } from '../../../projects/project-factory.js'
import { PublishedBasesKey } from '../../../projects/index.js'
import type { BaseRef } from '../../../projects/base-binding.js'
import type { ReferenceNode } from '../../../projects/reference-node.js'
import { RecentProjectsService } from '../../../projects/recent-projects-service.js'
import { OpenProjectsStore } from '../../../projects/open-projects-store.js'
import {
    NewProjectDialogModel, ProjectTypeChoice, type NewProjectResult,
} from '../../../projects/new-project-dialog-model.js'
import { OpenProjectDialogModel, type OpenProjectResult } from '../../../projects/open-project-dialog-model.js'
import { FileSystemService, StorageService } from '../../storage/index.js'
import { DevEnvironmentLocation } from '../../storage/dev-environment-location.js'
import { SolutionServices } from '../../solution-seams/index.js'
import { SolutionManagerService, type Solution, type SolutionMember } from '@pragmatic-tech-ai/todl'
import { ScopedStorage } from '@pragmatic-tech-ai/todl-runtime'
import type { AccountTargets, TargetRef } from '../../../../shared/account-api.js'
import type { IContentMutations } from './content-mutations.js'
import { SolutionWorkspaceService } from './solution-workspace-service.js'
import { RemoteFlavorBuilder } from './remote-flavor-builder.js'
import { SilentTaskProgress } from './build-progress-reporter.js'
import { AccountServiceKey } from '../../account/account-service.js'
import { EnvSolutionListerKey } from '../../env-solutions/index.js'
import { DevStorageSessionKeys } from '../../storage/dev-storage-session-key.js'
import { NewSolutionTargetDialog } from './new-solution-target-dialog.js'
import { OpenFromEnvDialog } from './open-from-env-dialog.js'
import { OpenFromEnvironmentFlow } from './open-from-environment-flow.js'
import { SolutionOriginRegistry } from './solution-origin-registry.js'
import type { CreateProjectPrefill, CreateProjectResult } from './project-create-contract.js'
import { InfoDialog } from './info-dialog.js'
import { ProjectLifecycle, CreateError, OpenError } from './todl-engine-ops.js'

// The result of CreateProject — the tool outcome minus its correlation id.
export type CreateOutcome = Omit<CreateProjectResult, 'id'>

// The result of OpenSolutionByRef: whether the active solution actually changed, and the failure
// sentence when it did not (a data shape the Task 6 open_solution card reports back).
export interface OpenSolutionOutcome
{
    opened: boolean;
    error?: string;
}

// The result of BuildRemoteFor: the remote build's output dir, or the failure sentence when the
// member could not be resolved / had no build seam / the build failed (a data shape the Task 6/7
// deploy + run cards report back). Non-interactive — BuildRemoteFor never throws to its caller.
export interface BuildRemoteOutcome
{
    outputDir?: string;
    error?: string;
}

export class ProjectCommandsService extends ServiceBase
{
    public static readonly Key = new ServiceKey<ProjectCommandsService>('ProjectCommandsService')

    private static readonly OpenTitle = 'Open Project'
    private static readonly NewTitle = 'New Project'
    private static readonly OpenWidth = 720
    private static readonly NewWidth = 520
    private static readonly NoFactoryMessage = 'No project factory registered.'
    private static readonly FolderHasProject = 'That folder already contains a project.'
    private static readonly AlreadyOpenMessage = 'That project is already open.'
    private static readonly OpenNoFactoryMessage = 'No factory is registered for that project type.'
    private static readonly OpenFailedMessage = 'The project could not be opened.'
    private static readonly CreateInvalidMessage = 'Could not create the project in that location.'
    private static readonly NoActiveSolutionMessage = 'There is no open solution to create the project in.'
    private static readonly CreateUnresolvedMessage = 'The project was created but did not open.'
    private static readonly UnixSeparator = '/'
    private static readonly WindowsSeparator = '\\'
    private static readonly InvalidDevRefMessage = 'That is not a valid dev-environment reference.'
    private static readonly UnknownEnvironmentMessage = 'No environment with that name is available for this account.'
    private static readonly NoBuildServiceMessage = 'No build service is available for this solution.'
    private static readonly UnknownMemberMessage = 'No project with that reference is in the active solution.'
    private static readonly UnresolvedMemberMessage = 'That project is not open (it has no storage to build).'

    private readonly _openProjectCommand: ICommand
    private readonly _newProjectCommand: ICommand
    private readonly _openFromEnvironmentCommand: ICommand
    private readonly _newInEnvironmentCommand: ICommand
    private lifecycle: ProjectLifecycle | undefined
    private openFromEnvironment: OpenFromEnvironmentFlow | undefined

    constructor(provider: IServiceProvider)
    {
        super(provider)
        this._openProjectCommand = new RelayCommand(() => void this.OpenProject())
        this._newProjectCommand = new RelayCommand(() => void this.NewProject())
        this._openFromEnvironmentCommand = new RelayCommand(() => void this.OpenFromEnvironment(), () => this.CanOpenFromEnvironment())
        this._newInEnvironmentCommand = new RelayCommand(() => void this.NewInEnvironment(), () => this.CanOpenFromEnvironment())
    }

    public get OpenProjectCommand(): ICommand { return this._openProjectCommand }
    public get NewProjectCommand(): ICommand { return this._newProjectCommand }
    public get OpenFromEnvironmentCommand(): ICommand { return this._openFromEnvironmentCommand }
    public get NewInEnvironmentCommand(): ICommand { return this._newInEnvironmentCommand }

    // Releases the open-from-environment flow's active-solution watcher with the service.
    public override dispose(): void
    {
        this.openFromEnvironment?.dispose()
        this.openFromEnvironment = undefined
        super.dispose()
    }

    private get dialogs(): DialogService { return this.Provider.getRequired(DialogService.Key) }
    private get fs(): FileSystemService { return this.Provider.getRequired(FileSystemService.Key) }
    private get storageRegistry(): StorageService { return this.Provider.getRequired(SolutionServices.Key).Storage }
    private get recents(): RecentProjectsService { return this.Provider.getRequired(RecentProjectsService.Key) }
    private get mutations(): IContentMutations { return this.Provider.getRequired(SolutionWorkspaceService.Key) }

    // Created lazily: the solution engine seams ProjectLifecycle needs are registered after
    // this service's ctor runs at mount. Recents and the open-projects session (persisted via
    // OpenProjectsStore) are both tracked by the lifecycle.
    private get projects(): ProjectLifecycle
    {
        return (this.lifecycle ??= new ProjectLifecycle(
            this.Provider, this.Provider.getRequired(SolutionServices.Key).Manager,
            this.Provider.getRequired(OpenProjectsStore.Key), this.recents))
    }

    // Reopen the previous session's projects (startup); prunes folders whose manifest is gone.
    public RestoreSession(): Promise<void>
    {
        return this.projects.RestoreSession()
    }

    // Open from dev environment needs the account, the environment's solution lister, the held dev session
    // and the origin registry (the desktop host registers them; a headless context has none).
    private CanOpenFromEnvironment(): boolean
    {
        return this.Provider.get(AccountServiceKey) !== undefined
            && this.Provider.get(EnvSolutionListerKey) !== undefined
            && this.Provider.get(DevStorageSessionKeys.Session) !== undefined
            && this.Provider.get(SolutionOriginRegistry.Key) !== undefined
    }

    // Open from dev environment: pick an environment + solution, then open it over the held dev session.
    public async OpenFromEnvironment(): Promise<void>
    {
        if (!this.CanOpenFromEnvironment()) return
        await this.OpenFromEnvironmentFlowInstance().Run()
    }

    // New solution in dev environment: pick an environment, name the solution, create it there and open it.
    public async NewInEnvironment(): Promise<void>
    {
        if (!this.CanOpenFromEnvironment()) return
        await this.OpenFromEnvironmentFlowInstance().RunNew()
    }

    // One flow for the service life: it guards re-entry and watches the active solution to release the
    // session. Shared by the interactive OpenFromEnvironment and the non-interactive OpenSolutionByRef.
    private OpenFromEnvironmentFlowInstance(): OpenFromEnvironmentFlow
    {
        return (this.openFromEnvironment ??= new OpenFromEnvironmentFlow(
            () => new OpenFromEnvDialog(this.Provider.getRequired(AccountServiceKey), this.Provider.getRequired(EnvSolutionListerKey), this.dialogs),
            this.Provider.getRequired(DevStorageSessionKeys.Session),
            this.Provider.getRequired(SolutionManagerService.Key),
            this.Provider.getRequired(SolutionOriginRegistry.Key),
            this.dialogs,
            () => new NewSolutionTargetDialog(this.Provider.getRequired(AccountServiceKey), this.dialogs),
            () => this.Provider.getRequired(EnvSolutionListerKey),
            () => this.Provider.getRequired(SolutionManagerService.PromptServiceKey)))
    }

    // Open a solution by reference, non-interactively (the engine's discard prompt for a dirty current
    // solution still fires inside OpenSolution). A local folder path opens straight through the engine,
    // exactly as the Open command does after its folder picker; a dev-environment:// locator resolves
    // its environment's source from the account targets, then opens over the held dev session through
    // the same flow the toolbar uses. `opened` reports whether the active solution actually changed;
    // any failure is caught and returned as its sentence.
    public async OpenSolutionByRef(ref: string): Promise<OpenSolutionOutcome>
    {
        const manager = this.Provider.getRequired(SolutionManagerService.Key)
        const before = manager.ActiveSolution
        try
        {
            if (DevEnvironmentLocation.Is(ref))
            {
                const parsed = DevEnvironmentLocation.Parse(ref)
                if (parsed === undefined) throw new Error(ProjectCommandsService.InvalidDevRefMessage)
                const target = await this.ResolveEnvironmentRef(parsed.EnvironmentName)
                await this.OpenFromEnvironmentFlowInstance().OpenByRef(target, parsed.SolutionName)
            }
            else
            {
                await manager.OpenSolution(ref)
            }
        }
        catch (e)
        {
            return { opened: false, error: e instanceof Error ? e.message : String(e) }
        }
        return { opened: manager.ActiveSolution !== before }
    }

    // Resolve a dev-environment locator's environment name to the TargetRef the flow needs: a locator
    // carries the name but no source, so the source is taken from the account's Development targets
    // (the same list the open-from-environment picker offers), matched by name.
    private async ResolveEnvironmentRef(environmentName: string): Promise<TargetRef>
    {
        const targets: AccountTargets = await this.Provider.getRequired(AccountServiceKey).Targets()
        const develop = targets.Develop ?? targets.Contribute
        const match = develop.find((t) => t.Name === environmentName)
        if (match === undefined) throw new Error(ProjectCommandsService.UnknownEnvironmentMessage)
        return { Name: match.Name, Source: match.Source }
    }

    // Build the remote flavor of the active solution's member identified by `ref` (its manifest
    // path, SolutionMember.Ref.path) into that member's build-remote dir, non-interactively, and
    // return the output dir. This is the non-interactive sibling of the Publish / Run-Test
    // contributors' interactive build: it ensures the member's generated content is present (as
    // they do) and then runs the SAME shared build body (RemoteFlavorBuilder.BuildRemote)
    // the contributors run — same html-bundle-remote flavor, same build-remote output root — so the
    // output lands exactly where the deploy gate expects it, only with the progress reporting
    // silenced (no task row). The Task 6/7 deploy + run cards call this. A missing member / absent
    // build seam / build failure is caught and returned as its sentence, never thrown to the caller.
    public async BuildRemoteFor(ref: string): Promise<BuildRemoteOutcome>
    {
        try
        {
            const build = this.Provider.getRequired(SolutionServices.Key).Build
            if (build === undefined) return { error: ProjectCommandsService.NoBuildServiceMessage }
            const member = this.MemberByRef(ref)
            if (member === undefined) return { error: ProjectCommandsService.UnknownMemberMessage }
            const storage = member.Storage
            if (storage === undefined) return { error: ProjectCommandsService.UnresolvedMemberMessage }
            await this.mutations.EnsureMemberGenerated(member)
            const outputDir = await RemoteFlavorBuilder.BuildRemote(build, storage, new SilentTaskProgress())
            return { outputDir }
        }
        catch (e)
        {
            return { error: e instanceof Error ? e.message : String(e) }
        }
    }

    // Resolve a member of the active solution by its ref (manifest path). Undefined when no
    // solution is open or no member carries that path.
    private MemberByRef(ref: string): SolutionMember | undefined
    {
        const solution = this.Provider.getRequired(SolutionManagerService.Key).ActiveSolution
        return solution?.Members.ToArray().find((m) => m.Ref.path === ref)
    }

    // Open Project: present the recents-or-Browse dialog; open whatever folder it resolves to.
    public async OpenProject(): Promise<void>
    {
        const recents = await this.recents.List()
        const vm = new OpenProjectDialogModel(recents, this.fs, (r) => this.dialogs.Close(r))
        const result = (await this.dialogs.Show({
            Title: ProjectCommandsService.OpenTitle, Content: vm, Width: ProjectCommandsService.OpenWidth,
        })) as OpenProjectResult | undefined
        if (result === undefined) return
        await this.OpenProjectAt(result.location)
    }

    // Open the project at `folder`; a failure (already open / no factory / error) is reported.
    public async OpenProjectAt(folder: string): Promise<void>
    {
        const outcome = await this.projects.OpenProjectAt(folder)
        if (outcome.opened) return
        await this.Inform(ProjectCommandsService.OpenTitle, ProjectCommandsService.OpenErrorMessage(outcome.error))
    }

    // New Project: present the full type-picker dialog; create in the chosen folder.
    public async NewProject(): Promise<void>
    {
        if (this.TypeChoices().length === 0)
        {
            await this.Inform(ProjectCommandsService.NewTitle, ProjectCommandsService.NoFactoryMessage)
            return
        }
        const vm = await this.NewProjectFormFor((r) => this.dialogs.Close(r))
        const result = (await this.dialogs.Show({
            Title: ProjectCommandsService.NewTitle, Content: vm, Width: ProjectCommandsService.NewWidth,
        })) as NewProjectResult | undefined
        if (result === undefined) return
        const outcome = await this.CreateProject(result)
        if (!outcome.created) await this.Inform(ProjectCommandsService.NewTitle, outcome.error ?? ProjectCommandsService.CreateInvalidMessage)
    }

    // Build a configured New Project form: the type choices, the published meta-models/libraries
    // pickers, and live validation — pre-filled from the agent's proposal. `close` is supplied by
    // the caller (the modal or the chat card).
    public async NewProjectFormFor(
        close: (result?: NewProjectResult) => void,
        prefill?: CreateProjectPrefill): Promise<NewProjectDialogModel>
    {
        const target = this.RemoteActiveSolution()
        const vm = new NewProjectDialogModel(
            this.TypeChoices(),
            this.fs,
            (r) => this.ValidateNewProject(r),
            close,
            await this.PublishedMetaModels(),
            await this.PublishedLibraries(),
            target?.Name,
        )
        ProjectCommandsService.ApplyPrefill(vm, prefill)
        return vm
    }

    // The single project creator: validate, create on disk via the engine lifecycle, open the
    // member, and return the outcome (which a void command cannot). Shared by the toolbar dialog
    // and the agent's create card. The project always lands in its own subfolder named after it.
    public async CreateProject(data: NewProjectResult): Promise<CreateOutcome>
    {
        const error = await this.ValidateNewProject(data)
        if (error !== null) return { created: false, error }
        const base = {
            type: data.type as never,
            name: data.name.trim(),
            bindings: { metaModels: data.metaModels, libraries: data.libraries },
        }
        // A remote-origin active solution: omit `location` so the engine creates the member INSIDE the
        // solution's own storage (the local folder is meaningless there).
        const spec = this.RemoteActiveSolution() !== undefined ? base : { ...base, location: data.location }
        const outcome = await this.projects.CreateProject(spec)
        if (!outcome.created) return { created: false, error: ProjectCommandsService.CreateErrorMessage(outcome.error) }
        return { created: true, folder: outcome.folder, name: outcome.name, type: data.type }
    }

    // Apply the agent's optional prefill onto a New Project form: set the name / location text
    // and select the matching type (unknown/missing values are ignored, leaving the defaults),
    // then carry the proposed base bindings into the References tree by id@version.
    public static ApplyPrefill(form: NewProjectDialogModel, prefill?: CreateProjectPrefill): void
    {
        if (prefill === undefined) return
        if (prefill.name !== undefined) form.Name = prefill.name
        if (prefill.location !== undefined) form.Location = prefill.location
        if (prefill.type !== undefined)
        {
            const match = form.Types.ToArray().find((t) => t.Type === prefill.type)
            if (match?.SelectCommand !== undefined) match.SelectCommand.Execute()
        }
        if (prefill.metaModels !== undefined) ProjectCommandsService.CheckLeaves(form.MetaModelNodes, prefill.metaModels)
        if (prefill.libraries !== undefined) ProjectCommandsService.CheckLeaves(form.LibraryNodes, prefill.libraries)
    }

    private static CheckLeaves(leaves: readonly ReferenceNode[], wanted: readonly BaseRef[]): void
    {
        const keys = new Set(wanted.map((r) => `${r.id}@${r.version}`))
        for (const leaf of leaves)
        {
            if (leaf.Ref !== undefined && keys.has(`${leaf.Ref.id}@${leaf.Ref.version}`)) leaf.IsSelected = true
        }
    }

    // One selectable choice per installed factory (self-describing: typeId / title /
    // description; requiresMetaModel / offersLibraries drive the pickers).
    private TypeChoices(): ProjectTypeChoice[]
    {
        return this.Provider.getRequired(ProjectFactoryRegistryKey)
            .All()
            .map((f) => new ProjectTypeChoice(
                f.typeId, f.title, f.description,
                f.requiresMetaModel ?? false,
                f.offersLibraries ?? false))
    }

    private async PublishedMetaModels(): Promise<BaseRef[]>
    {
        return (await this.Provider.get(PublishedBasesKey)?.ListMetaModels()) ?? []
    }

    private async PublishedLibraries(): Promise<BaseRef[]>
    {
        return (await this.Provider.get(PublishedBasesKey)?.ListLibraries()) ?? []
    }

    // Refuse a folder that already holds a project. Validates the SUBFOLDER we will create in
    // (location/name), not the chosen parent location.
    private async ValidateNewProject(result: NewProjectResult): Promise<string | null>
    {
        const name = result.name.trim()
        const remote = this.RemoteActiveSolution()
        const storage = remote !== undefined
            ? ScopedStorage.Of(remote.Storage!, name)
            : this.storageRegistry.CreateStorage(ProjectCommandsService.JoinPath(result.location, name))
        if (await storage.Exists(PROJECT_MANIFEST_FILENAME)) return ProjectCommandsService.FolderHasProject
        return null
    }

    // The active solution when it was opened from a dev environment (remote origin), else undefined.
    // The origin registry may be absent in a headless provider, which reads as local.
    private RemoteActiveSolution(): Solution | undefined
    {
        const solution = this.Provider.getRequired(SolutionManagerService.Key).ActiveSolution
        if (solution === undefined) return undefined
        const origin = this.Provider.get(SolutionOriginRegistry.Key)?.Get(solution)
        return origin !== undefined && solution.Storage !== undefined ? solution : undefined
    }

    // Join an ABSOLUTE OS location with a subfolder name using the location's own separator
    // (the renderer has no node:path).
    private static JoinPath(dir: string, name: string): string
    {
        const sep = dir.includes(ProjectCommandsService.WindowsSeparator) && !dir.includes(ProjectCommandsService.UnixSeparator)
            ? ProjectCommandsService.WindowsSeparator
            : ProjectCommandsService.UnixSeparator
        return dir.endsWith(sep) ? dir + name : dir + sep + name
    }

    private static OpenErrorMessage(error: OpenError): string
    {
        if (error === OpenError.AlreadyOpen) return ProjectCommandsService.AlreadyOpenMessage
        if (error === OpenError.NoFactory) return ProjectCommandsService.OpenNoFactoryMessage
        return ProjectCommandsService.OpenFailedMessage
    }

    private static CreateErrorMessage(error: CreateError): string
    {
        if (error === CreateError.FolderHasManifest) return ProjectCommandsService.FolderHasProject
        if (error === CreateError.NoFactory) return ProjectCommandsService.NoFactoryMessage
        if (error === CreateError.Unresolved) return ProjectCommandsService.CreateUnresolvedMessage
        if (error === CreateError.NoActiveSolution) return ProjectCommandsService.NoActiveSolutionMessage
        return ProjectCommandsService.CreateInvalidMessage
    }

    private Inform(title: string, message: string): Promise<void>
    {
        return InfoDialog.Show(this.dialogs, title, message)
    }
}
