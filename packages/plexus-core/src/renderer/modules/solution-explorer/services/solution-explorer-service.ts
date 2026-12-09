import {
    Observable, ServiceProvider, ServiceKey, ObservableCollection, RelayCommand,
    type ICommand, type IDisposable,
} from '@pragmatic-tech-ai/mural/runtime'
import { CommandDefinition, CommandViewModel, CommandToggleViewModel } from '@pragmatic-tech-ai/mural/framework'
import {
    Hierarchy, HierarchyContributorRegistry, NodeKey, NodeSeverity,
    type HierarchyItem, type HierarchyHost,
} from '@pragmatic-tech-ai/mural/framework/hierarchy'
import {
    ProjectType, BuildSystemRegistryKey,
    BuildStorageProviderKey, PackageStoreKey,
    type Solution, type SolutionMember, type ProjectContentNode,
    type ProjectNodeKind,
} from '@pragmatic-tech-ai/todl'
import { BackgroundWorkService } from '../../background-work/index.js'
import type { BaseRef } from '../../../projects/base-binding.js'
import { SolutionWorkspaceService } from './solution-workspace-service.js'
import { ProjectCommandsService } from './project-commands-service.js'
import { ProjectsRootContributor } from './projects-provider.js'
import { FileTreeContributor, AddNewSubmenuContributor } from './file-tree-contributor.js'
import { ReferencesContributor } from './references-contributor.js'
import { ProjectActionsContributor } from './project-actions-contributor.js'
import { ReferenceActionsContributor, ReferenceSubmenuContributor } from './reference-actions-contributor.js'
import { ReferenceNodeKey } from './reference-node-key.js'
import { ConnectionsRootContributor } from './connections-root-contributor.js'
import { SolutionRootContributor } from './solution-root-contributor.js'
import { ConnectionActionsContributor, ConnectionActiveSubmenuContributor, ConnectionEditorLauncherKey } from './connection-actions-contributor.js'
import { BuildContributor, BuildFlavorSubmenuContributor } from './build-contributor.js'
import { HtmlAppContributor } from './html-app-contributor.js'
import { PublishToEnvironmentContributor } from './publish-to-environment-contributor.js'
import { RunTestContributor } from './run-test-contributor.js'
import { RunTestTargetDialog } from './run-test-target-dialog.js'
import { PublishTargetDialog } from './publish-target-dialog.js'
import { ContributeToGraphContributor } from './contribute-to-graph-contributor.js'
import { UploadToEnvironmentContributor } from './upload-to-environment-contributor.js'
import { SolutionCommandsService } from './solution-commands-service.js'
import { SolutionCommandsContributor } from './solution-commands-contributor.js'
import { SolutionTreeEnumerator } from '../../upload/solution-tree-enumerator.js'
import { UploadContributorKey } from '../../upload/upload-contributor.js'
import { ContributeTargetDialog } from './contribute-target-dialog.js'
import { AccountServiceKey } from '../../account/account-service.js'
import { SolutionServices } from '../../solution-seams/index.js'
import { SolutionManagerService } from '@pragmatic-tech-ai/todl'
import { SolutionPackageBuilder } from '../../graph-contribute/solution-package-builder.js'
import { GraphContributorKey } from '../../graph-contribute/graph-contributor.js'
import { DialogService } from '@pragmatic-tech-ai/mural/framework'
import { PreviewServerKey } from '../../preview-server/preview-server.js'
import { EnvironmentPublisherKey } from '../../environment-publish/environment-publisher.js'
import { EnvironmentRunTesterKey } from '../../environment-run-test/environment-run-tester.js'
import { FileSystemService } from '../../storage/file-system-service.js'
import { ConnectionNodeKey } from './connection-node-key.js'
import { GlobalBagPersisterKey } from '../../bags/global-bag-persister.js'
import { SolutionTreeStateService } from './solution-tree-state-service.js'
import { SolutionOrigins } from './solution-origin.js'
import { SolutionOriginRegistry } from './solution-origin-registry.js'
import { ServiceItemsVisibility } from './service-items-visibility.js'

// The Solution Explorer capability: owns ONE stable Hierarchy for the service's whole life
// (so the template's HierarchyTreeBehavior / HierarchyContextMenuBehavior / Drop / Drag bundle
// binds it once — a swapped instance would leave those behaviors pointing at a stale tree, and
// HierarchyContextMenuBehavior throws on an undefined Hierarchy). It implements HierarchyHost,
// follows ActiveSolution, seeds the (unrendered) Solution root once, and re-registers the
// per-solution contributors on every rebuild (they close over the active solution). The default
// @HierarchyTreeView template binds $Hierarchy.Roots / $Hierarchy.Host. Open-on-activate climbs
// a row to its member and delegates to SolutionWorkspaceService.
export class SolutionExplorerService extends Observable implements HierarchyHost
{
    public static readonly Key = new ServiceKey<SolutionExplorerService>('SolutionExplorerService')
    private static readonly HierarchyProp = 'Hierarchy'
    private static readonly HasNoSolutionProp = 'HasNoSolution'
    private static readonly OriginLabelProp = 'OriginLabel'
    private static readonly RootCaptionFallback = 'Solution'
    private static readonly NoOriginLabel = ''
    private static readonly NoFileTreeError = 'SolutionExplorerService: no active file-tree contributor'
    // The panel-header "Show service items" toggle (reveals dot-prefixed nodes). No icon —
    // it renders as a checkable row in the header "…" overflow menu, where the tick is the
    // affordance (an icon would take the tick's slot).
    private static readonly ShowServiceItemsId = 'solution-explorer.show-service-items'
    private static readonly ShowServiceItemsTitle = 'Show service items'

    private hierarchy: Hierarchy | undefined
    private rootItem: HierarchyItem | undefined
    private menuServices: ServiceProvider | undefined
    private treeState: SolutionTreeStateService | undefined
    private projectsRoot: ProjectsRootContributor | undefined
    private files: FileTreeContributor | undefined
    private connectionsRoot: ConnectionsRootContributor | undefined
    private references: ReferencesContributor | undefined
    private readonly handles: IDisposable[] = []
    private activeOff: IDisposable | undefined
    private nameOff: IDisposable | undefined
    private selectionOff: (() => void) | undefined
    private _hasNoSolution = true
    private disposed = false
    // Owned once, survives rebuilds: the dot-node visibility toggle shared with the file tree.
    private readonly serviceItems = new ServiceItemsVisibility()
    private _headerCommands: ObservableCollection<CommandViewModel> | undefined
    private serviceItemsToggle: CommandToggleViewModel | undefined

    constructor(private readonly provider: ServiceProvider)
    {
        super()
    }

    // The stable Hierarchy the panel template binds ($Hierarchy.Roots / $Hierarchy.Host). Never
    // swapped after creation — only its contributors change per solution. Created lazily on first
    // access: the panel binds $Hierarchy on its behaviors at ATTACH time, and when the Solution
    // Explorer is the shell's default navigation destination that pane resolves at startup BEFORE
    // Start() runs — HierarchyContextMenuBehavior throws on an undefined Hierarchy, so it must
    // already exist. Not recreated after dispose() (stays undefined, as the lifecycle tests expect).
    public get Hierarchy(): Hierarchy | undefined
    {
        if (this.hierarchy === undefined && !this.disposed) this.ensureHierarchy()
        return this.hierarchy
    }

    // Build the Hierarchy + its menu-service scope + seeded root once. Idempotent and safe to call
    // from both the lazy getter (pane resolves first) and Start() (service started first).
    private ensureHierarchy(): void
    {
        if (this.hierarchy !== undefined || this.disposed) return
        const registry = this.provider.getRequired(HierarchyContributorRegistry.Key)
        this.menuServices = this.buildMenuServices()
        this.hierarchy = new Hierarchy(registry, this, { Services: this.menuServices })
        // The seeded root is an INVISIBLE container (mural projects a root's children onto Roots).
        // Its key is deliberately NOT NodeKey.Solution so the Solution-keyed branch contributors
        // fire under the single visible Solution node (emitted by SolutionRootContributor), not
        // here — giving the tree one top-level row (the solution) instead of bare rows.
        this.rootItem = this.hierarchy.SeedRoot(SolutionRootContributor.ContainerKey, {
            Caption: SolutionExplorerService.RootCaptionFallback,
            Severity: NodeSeverity.Ok,
            IsExpandable: true,
        })
        this.RaisePropertyChanged(SolutionExplorerService.HierarchyProp, undefined, undefined)
    }

    // Drives the panel's empty-state text via the ToVisibility converter (true -> Visible).
    // True when no solution is open.
    public get HasNoSolution(): boolean { return this._hasNoSolution }

    // Where the open solution came from, as a short label ('File system' today), or
    // '' when no solution is open (so the header line's $OriginLabel << ToVisibility
    // hides it). Resolved live from the active solution; rebuild() raises its change.
    public get OriginLabel(): string
    {
        return SolutionOrigins.ActiveLabel(this.provider.get(SolutionServices.Key)?.Manager, this.provider.get(SolutionOriginRegistry.Key)) ?? SolutionExplorerService.NoOriginLabel
    }

    // Command pass-throughs so the panel's DataContext (this service) still exposes the
    // Open/New-project commands (ProjectCommandsService owns them).
    public get OpenProjectCommand(): ICommand { return this.commands.OpenProjectCommand }
    public get NewProjectCommand(): ICommand { return this.commands.NewProjectCommand }
    public get OpenFromEnvironmentCommand(): ICommand { return this.commands.OpenFromEnvironmentCommand }
    public get NewInEnvironmentCommand(): ICommand { return this.commands.NewInEnvironmentCommand }

    // The panel-header command list the shell's side-pane renders
    // (ShellSideContentPane.Commands ← NavigationService.ActiveService.HeaderCommands). Built
    // lazily on first read — by then the pane is active and the icon resource is mounted — and
    // stable thereafter. Holds the single "Show service items" toggle.
    public get HeaderCommands(): ObservableCollection<CommandViewModel>
    {
        if (this._headerCommands === undefined) this._headerCommands = this.buildHeaderCommands()
        return this._headerCommands
    }

    private buildHeaderCommands(): ObservableCollection<CommandViewModel>
    {
        const definition = new CommandDefinition()
        definition.Id = SolutionExplorerService.ShowServiceItemsId
        definition.Title = SolutionExplorerService.ShowServiceItemsTitle
        const command = new RelayCommand(() => this.toggleServiceItems())
        const toggle = new CommandToggleViewModel(definition, command, true)
        toggle.IsChecked = this.serviceItems.Show
        this.serviceItemsToggle = toggle
        const commands = new ObservableCollection<CommandViewModel>()
        commands.Add(toggle)
        return commands
    }

    // Flip dot-node visibility and reflect it on the toggle. The flip notifies each live
    // ProjectHierarchyProvider, which adds/removes only its dot nodes in place — no rebuild, so
    // the expansion and selection of every other node are preserved.
    private toggleServiceItems(): void
    {
        this.serviceItems.Toggle()
        if (this.serviceItemsToggle !== undefined) this.serviceItemsToggle.IsChecked = this.serviceItems.Show
    }

    private get workspace(): SolutionWorkspaceService { return this.provider.getRequired(SolutionWorkspaceService.Key) }
    private get commands(): ProjectCommandsService { return this.provider.getRequired(ProjectCommandsService.Key) }

    public Start(): void
    {
        // Create the hierarchy if the panel hasn't already forced it (lazy getter above).
        this.ensureHierarchy()
        const hierarchy = this.hierarchy
        if (hierarchy === undefined) return
        // Single-click opens: the mural TreeView fires host.Activate only on DOUBLE-click,
        // so wire open-on-select here — a single click (or keyboard move) selects the row,
        // and we open the file it resolves to. onActivate only opens a file row (a member /
        // folder / synthetic row resolves to no content path and no-ops), and OpenMemberFile
        // re-activates an already-open tab, so the double-click path stays harmless.
        this.selectionOff = hierarchy.Selection.Subscribe(() => this.onSelectionChanged())
        const manager = this.provider.getRequired(SolutionServices.Key).Manager
        this.activeOff = manager.PropertyChanged('ActiveSolution').subscribe(() => this.rebuild(manager.ActiveSolution))
        this.rebuild(manager.ActiveSolution)
    }

    // The lazy-submenu ChildrenContributor services the Hierarchy resolves while building a
    // row's context menu (CommandMenuBuilder reads them off commandOptions.Services). The two
    // stateful ones (their snapshots fill a per-member cache across opens) are stable instances
    // over the stable reference/connection views; the stateless Add-New submenu is transient so
    // it always reads the CURRENT per-solution FileTreeContributor host.
    private buildMenuServices(): ServiceProvider
    {
        // A CHILD scope of the service's provider: the four local submenu contributors resolve
        // local-first, then CommandMenuBuilder.RealizeChildren falls back to the app root for
        // submenu contributors registered there (e.g. SkillRunSubmenuContributor) — a parentless
        // provider found no owner and threw when the project-row "Run Agent / Skill ▸" opened.
        const services = this.provider.createScope()
        services.registerInstance(ReferenceSubmenuContributor.Key, new ReferenceSubmenuContributor(this.workspace.References))
        services.registerInstance(ConnectionActiveSubmenuContributor.Key, new ConnectionActiveSubmenuContributor(this.workspace.Connections))
        services.registerTransient(AddNewSubmenuContributor.Key, () => new AddNewSubmenuContributor(this.requireFiles()))
        // The Build ▸ flavor submenu asks the BuildSystemRegistry which flavors apply (registry absent in
        // headless/unit contexts — the submenu then yields nothing rather than throwing).
        services.registerInstance(BuildFlavorSubmenuContributor.Key, new BuildFlavorSubmenuContributor(this.provider.get(BuildSystemRegistryKey)))
        return services
    }

    private requireFiles(): FileTreeContributor
    {
        if (this.files === undefined) throw new Error(SolutionExplorerService.NoFileTreeError)
        return this.files
    }

    // Update the visible Solution node's caption in place (the node emitted by
    // SolutionRootContributor under the invisible container). Used on a rename, which changes the
    // active solution's Name without an ActiveSolution swap, so no full rebuild is needed.
    public static ApplySolutionCaption(roots: readonly HierarchyItem[], name: string): void
    {
        const node = roots.find((r) => r.Key === NodeKey.Solution)
        if (node !== undefined) node.Caption = name || SolutionExplorerService.RootCaptionFallback
    }

    private rebuild(solution: Solution | undefined): void
    {
        this.teardownCurrent()
        const registry = this.provider.getRequired(HierarchyContributorRegistry.Key)
        if (solution === undefined)
        {
            if (this.rootItem !== undefined) this.rootItem.ExtObject = undefined
            this.setHasNoSolution(true)
            this.RaisePropertyChanged(SolutionExplorerService.OriginLabelProp, undefined, undefined)
            return
        }
        if (this.rootItem !== undefined)
        {
            this.rootItem.Caption = solution.Name || SolutionExplorerService.RootCaptionFallback
            this.rootItem.ExtObject = solution
        }
        // A rename mutates the same Solution instance (so ActiveSolution never fires); the engine
        // raises Solution.Name PropertyChanged for exactly this. Refresh the visible Solution node's
        // caption in place. Disposed and re-subscribed on each rebuild (teardownCurrent).
        this.nameOff = solution.PropertyChanged('Name').subscribe(() =>
            SolutionExplorerService.ApplySolutionCaption(this.hierarchy?.Roots.ToArray() ?? [], solution.Name))
        this.files = new FileTreeContributor(this.serviceItems)
        this.files.SetMutations(this.workspace)
        this.files.SetReferenceView(this.workspace.References)
        this.files.SetConnectionView(this.workspace.Connections)
        // The global Connections branch (a keyed node under the Solution root) is an INDEPENDENT
        // peer contributor. The per-project References branch is now a factory the project-rows
        // provider delegates to (not a registered contributor) — see ProjectsProvider.
        this.connectionsRoot = new ConnectionsRootContributor(this.workspace.Connections)
        this.references = new ReferencesContributor(this.workspace.References)
        // The project rows are now a delta-pushing provider (ProjectsProvider, owned by the
        // Solution root) rather than a keyed contributor: a keyed listing was skipped by
        // hierarchy.reRealize once present, so member add/remove/status never repainted. The
        // provider delegates each row's file-tree / References subtree to this.files / this.references.
        this.projectsRoot = new ProjectsRootContributor(solution, this.files, this.references)
        const launcher = this.provider.getRequired(ConnectionEditorLauncherKey)
        const projectActions = new ProjectActionsContributor(this.workspace)
        const referenceActions = new ReferenceActionsContributor(this.workspace.References)
        const connectionActions = new ConnectionActionsContributor(this.workspace.Connections, launcher)
        // The Build/Publish contributor needs runtime collaborators (the BuildService + the
        // optional background-work host + the mutation façade), so it rides the RegisterInstance
        // path like the other action contributors.
        const buildService = this.provider.get(SolutionServices.Key)?.Build
        // RegisterInstance(contributor, actions?) returns an IDisposable that unregisters the
        // contributor; the action contributors pass their CommandDefinitions as the second arg.
        // The Solution root node (single visible top-level row) is registered first so it exists
        // before the branch contributors that hang off it.
        this.handles.push(registry.RegisterInstance(new SolutionRootContributor(solution)))
        this.handles.push(registry.RegisterInstance(this.projectsRoot))
        this.handles.push(registry.RegisterInstance(this.files, this.files.Actions))
        this.handles.push(registry.RegisterInstance(this.connectionsRoot))
        this.handles.push(registry.RegisterInstance(projectActions, projectActions.Actions))
        this.handles.push(registry.RegisterInstance(referenceActions, referenceActions.Actions))
        this.handles.push(registry.RegisterInstance(connectionActions, connectionActions.Actions))
        if (buildService !== undefined)
        {
            // Hand the Build/Publish contributor the flavor submenu instance (registered in
            // buildMenuServices) so it can warm the applicable-rows cache at context-menu open — the Build ▸
            // submenu then shows its real rows on first open instead of a stuck "Loading…" row.
            const buildSubmenu = this.menuServices?.get(BuildFlavorSubmenuContributor.Key)
            const buildContributor = new BuildContributor(buildService, this.provider.get(BackgroundWorkService.Key), this.workspace, buildSubmenu)
            this.handles.push(registry.RegisterInstance(buildContributor, buildContributor.Actions))
            const htmlApp = new HtmlAppContributor(buildService, this.provider.get(BackgroundWorkService.Key), this.provider.getRequired(FileSystemService.Key), this.workspace, this.provider.get(PreviewServerKey))
            this.handles.push(registry.RegisterInstance(htmlApp, htmlApp.Actions))
            // The environment pickers need the account (its targets + last choices) and a dialog host;
            // without either, the publish/contribute commands stay disabled.
            const dialogs = this.provider.get(DialogService.Key)
            const account = this.provider.get(AccountServiceKey)
            const publishPicker = dialogs === undefined || account === undefined ? undefined : new PublishTargetDialog(account, dialogs)
            const publishToEnvironment = new PublishToEnvironmentContributor(buildService, this.provider.get(BackgroundWorkService.Key), this.workspace, this.provider.get(EnvironmentPublisherKey), publishPicker)
            this.handles.push(registry.RegisterInstance(publishToEnvironment, publishToEnvironment.Actions))
            // Run/Test loads the same remote build into a dev environment's own runtime and opens the served app.
            const runTestPicker = dialogs === undefined || account === undefined ? undefined : new RunTestTargetDialog(account, dialogs)
            const runTest = new RunTestContributor(buildService, this.provider.get(BackgroundWorkService.Key), this.workspace, this.provider.get(EnvironmentRunTesterKey), runTestPicker)
            this.handles.push(registry.RegisterInstance(runTest, runTest.Actions))
            // Save / Save As / Rename for the active solution (shared with the window menu and
            // keyboard shortcuts). Resolve optionally — a headless/unit host may not register it.
            const solutionCommands = this.provider.get(SolutionCommandsService.Key)
            if (solutionCommands !== undefined)
            {
                const commandsContributor = new SolutionCommandsContributor(solutionCommands)
                this.handles.push(registry.RegisterInstance(commandsContributor, commandsContributor.Actions))
            }
            // Contribute the whole solution to a dev graph. SolutionPackageBuilder needs the build
            // registry + storage provider + package store (absent in headless/unit contexts): only
            // wire the graph contributor when all three resolve, mirroring the undefined-safe spirit.
            const graphRegistry = this.provider.get(BuildSystemRegistryKey)
            const graphStorage = this.provider.get(BuildStorageProviderKey)
            const graphPackages = this.provider.get(PackageStoreKey)
            if (graphRegistry !== undefined && graphStorage !== undefined && graphPackages !== undefined)
            {
                const graphBuilder = new SolutionPackageBuilder(graphRegistry, graphStorage, graphPackages, this.provider.getRequired(SolutionServices.Key))
                const graphs = this.provider.get(GraphContributorKey)
                const contributePicker = dialogs === undefined || account === undefined || graphs === undefined ? undefined : new ContributeTargetDialog(account, graphs, dialogs)
                const contributeGraph = new ContributeToGraphContributor(solution, graphBuilder, this.provider.get(BackgroundWorkService.Key), graphs, dialogs, contributePicker)
                this.handles.push(registry.RegisterInstance(contributeGraph, contributeGraph.Actions))
                const uploadManager = this.provider.getRequired(SolutionManagerService.Key)
                const uploadPrompts = this.provider.get(SolutionManagerService.PromptServiceKey)
                const uploadToEnvironment = new UploadToEnvironmentContributor(solution, new SolutionTreeEnumerator(), graphBuilder, this.provider.get(BackgroundWorkService.Key), this.provider.get(UploadContributorKey), dialogs, contributePicker, uploadManager, uploadPrompts)
                this.handles.push(registry.RegisterInstance(uploadToEnvironment, uploadToEnvironment.Actions))
            }
        }
        this.setHasNoSolution(false)
        this.RaisePropertyChanged(SolutionExplorerService.OriginLabelProp, undefined, undefined)
        // The global bag persister is registered by the app (P6a DurableStoreRegistration). It
        // is absent in headless/unit contexts, so resolve it optionally — tree-state is a
        // nice-to-have layered on top, never a hard dependency of the tree itself.
        const bags = this.provider.get(GlobalBagPersisterKey)
        if (bags !== undefined && this.hierarchy !== undefined)
        {
            this.treeState = new SolutionTreeStateService(this.hierarchy, solution, bags)
            this.treeState.Start()
        }
        // The Solution root node is keyed (NodeKey.Solution): once realized, a rebuild from
        // an ActiveSolution swap (Open / New / reopen) keeps the SAME node and skips re-running
        // SolutionRootContributor.Contribute, so its caption would otherwise stay on the previous
        // solution's name (e.g. "Default Solution" after opening another). Refresh it in place
        // from the now-active solution — the same ApplySolutionCaption the rename path uses.
        const roots = this.hierarchy?.Roots.ToArray() ?? []
        SolutionExplorerService.ApplySolutionCaption(roots, solution.Name)
        // Expand the single Solution root by default so its project / Connections rows
        // show without a manual click (Visual Studio parity). The node is realized into
        // Roots synchronously by the SolutionRootContributor registration above.
        const solutionNode = roots.find((r) => r.Key === NodeKey.Solution)
        solutionNode?.OnExpand()
    }

    // ── HierarchyHost ────────────────────────────────────────────────────────
    // Double-click (mural fires host.Activate only on a leaf double-click — a
    // branch double-click toggles expansion in the TreeView instead) opens the
    // file as a PERMANENT tab, promoting it if it was the preview.
    public Activate(item: HierarchyItem): void { void this.onActivate(item, false) }
    // The Solution root is not a file member: its inline (F2) rename routes to the solution
    // commands service (rename the manifest + persist + report failure), not
    // FileTreeContributor.RenameNode, which keys off a member and silently no-ops for the
    // Solution node — the reason an F2 rename of the solution row did nothing.
    public CommitRename(item: HierarchyItem, newName: string): void
    {
        if (item.Key === NodeKey.Solution)
        {
            void this.provider.get(SolutionCommandsService.Key)?.RenameTo(newName)
            return
        }
        void this.files?.RenameNode(item, newName)
    }
    // Delete dispatches by node family: a reference leaf removes references, a connection leaf
    // removes connections (both selection-aware, reversible edits — no confirm); the synthetic
    // References / Connections / group rows are not deletable; every other row is a file delete.
    public Delete(item: HierarchyItem): void
    {
        if (item.Key === ReferenceNodeKey.Leaf) void this.removeReferenceSelection(item)
        else if (item.Key === ConnectionNodeKey.Leaf) void this.removeConnectionSelection(item)
        else if (item.Key === NodeKey.References || item.Key === ReferenceNodeKey.Group) { /* synthetic rows — not deletable */ }
        else if (item.Key === NodeKey.Connections || item.Key === ConnectionNodeKey.Active) { /* synthetic rows — not deletable */ }
        else void this.files?.DeleteFrom(item, this.selection())
    }
    public CanDrop(target: HierarchyItem, dragged: readonly HierarchyItem[]): boolean { return this.files?.CanDrop(target, dragged) ?? false }
    public Drop(target: HierarchyItem, dragged: readonly HierarchyItem[]): void { this.files?.Drop(target, dragged) }
    public OnItemRemoved(item: HierarchyItem): void { this.hierarchy?.Deselect(item) }

    private selection(): readonly HierarchyItem[] { return this.hierarchy?.Selection.ToArray() ?? [] }

    // Remove the reference leaf (or, when it is part of the live multi-selection, every selected
    // reference leaf) via the reference view — the key-Delete peer of the menu Remove.
    private async removeReferenceSelection(anchor: HierarchyItem): Promise<void>
    {
        const view = this.workspace.References
        const selection = this.selection().filter((item) => item.Key === ReferenceNodeKey.Leaf)
        const targets = selection.includes(anchor) && selection.length > 0 ? selection : [anchor]
        for (const item of targets)
        {
            // Each leaf removed from its own member's manifest (a selection may span projects).
            const member = FileTreeContributor.MemberOf(item)
            if (member === undefined) continue
            const leaf = item.ExtObject as { kind: ProjectType; ref: BaseRef }
            await view.RemoveMemberReference(member, leaf.kind, leaf.ref)
        }
    }

    // Remove the connection leaf (or, when part of the live multi-selection, every selected
    // connection leaf) via the connection view — the key-Delete peer of the menu Remove.
    private async removeConnectionSelection(anchor: HierarchyItem): Promise<void>
    {
        const view = this.workspace.Connections
        const selection = this.selection().filter((item) => item.Key === ConnectionNodeKey.Leaf)
        const targets = selection.includes(anchor) && selection.length > 0 ? selection : [anchor]
        for (const item of targets)
        {
            const leaf = item.ExtObject as { id: string }
            await view.RemoveConnection(leaf.id)
        }
    }

    // Open-on-select: a single click (or keyboard move) that lands on exactly one row opens
    // the file it resolves to. A multi-selection (Ctrl/Shift) does not open — it is a bulk
    // gesture for delete/menu, not a navigation. onActivate decides what is openable.
    private onSelectionChanged(): void
    {
        const selection = this.selection()
        if (selection.length !== 1) return
        // A single click or keyboard move is navigation, not a commitment: open
        // the row's file in the reused ephemeral PREVIEW tab (VS Code parity).
        void this.onActivate(selection[0]!, true)
    }

    private async onActivate(item: HierarchyItem, preview: boolean): Promise<void>
    {
        const content = item.ExtObject as ProjectContentNode | undefined
        if (content === undefined || content.Path === undefined) return   // a member / synthetic row — nothing to open
        const member = FileTreeContributor.MemberOf(item)
        if (member === undefined) return
        await this.workspace.OpenMemberFile(member, content.Path, content.Kind as ProjectNodeKind, preview)
    }

    private teardownCurrent(): void
    {
        this.nameOff?.dispose()
        this.nameOff = undefined
        this.treeState?.dispose()
        this.treeState = undefined
        for (const handle of this.handles) handle.dispose()
        this.handles.length = 0
        this.projectsRoot?.dispose()
        this.files?.dispose()
        this.connectionsRoot?.dispose()
        this.references?.dispose()
        this.projectsRoot = undefined
        this.files = undefined
        this.connectionsRoot = undefined
        this.references = undefined
    }

    private setHasNoSolution(value: boolean): void
    {
        if (this._hasNoSolution === value) return
        this._hasNoSolution = value
        this.RaisePropertyChanged(SolutionExplorerService.HasNoSolutionProp, undefined, undefined)
    }

    public dispose(): void
    {
        this.disposed = true
        this.selectionOff?.()
        this.selectionOff = undefined
        this.activeOff?.dispose()
        this.activeOff = undefined
        this.teardownCurrent()
        this.serviceItemsToggle?.dispose()
        this.serviceItemsToggle = undefined
        this._headerCommands = undefined
        this.hierarchy?.dispose()
        this.hierarchy = undefined
        this.rootItem = undefined
        this.menuServices?.dispose()
        this.menuServices = undefined
    }
}
