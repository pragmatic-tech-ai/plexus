// app.mu — the Plexus application root.
//
// An `Application` block compiles to `export const app` (an initialized
// Application whose `x:root` element is the mounted root visual). The
// renderer bootstrap (main.js) hands `app` an HtmlTarget to paint into.
//
// The root is an EditorShell — the framework's app-frame control. Its
// default template lays out six regions: Header (top), Commands (top),
// Navigation (left), Content (fill), Inspector (right), Status (bottom).
// Each body child picks its region via the `Shell.Region` attached
// property; an unpopulated region collapses. This is the same shell the
// demo platform uses, mapped to a board editor's frame:
//
//   Header      brand bar
//   Commands    editing toolbar
//   Navigation  shape toolbox (left)
//   Content     the canvas surface
//   Inspector   format / properties pane (right)
//   Status      status bar (bottom)
//
// Regions are populated with a real-but-minimal skeleton; each grows into
// its full control (a data-driven toolbox, BoardDocument-backed canvas,
// live ShapeFormatControl, etc.) as the editor fills in.

// Theme / Scheme are real class references (the no-string-proxies rule);
// Shell owns the `Region` attached property. All other controls resolve
// through the compiler's default symbol table.
import Pragmatic from "@pragmatic-tech-ai/mural/resources/pragmatic"
import PragmaticDark from "@pragmatic-tech-ai/mural/resources/pragmatic"
import Shell from "@pragmatic-tech-ai/mural/framework/shell/shell.js"

// The app's modules — each a `module NAME { … }` const from its own file.
// Listed in the `.modules:` block below, they compose onto the shell:
// every capability's Name (and, later, Icon) becomes a root-nav entry, and
// the NavigationService surfaces the active capability's Panel.
import BoardModule from "./modules/board/board.module.mu.js"
import BoardExportModule from "./modules/board-export/board-export.module.mu.js"
import ArchitectureProjectsModule from "./modules/architecture-projects/architecture-projects.module.mu.js"
// The Solution Explorer module — its Capability is the left-panel tree (a
// Hierarchy over the active solution's members + their file trees), backed
// by SolutionExplorerService, with SolutionWorkspaceService (project ops + open
// documents), ProjectCommandsService (New/Open) and LiveValidationSync composed alongside.
import SolutionExplorerModule from "@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/solution-explorer.module.mu.js"
// The P5b Connections wiring: registers the renderer connections client (over
// window.api.connections) and the editor-dialog launcher the Solution Explorer resolves.
import ConnectionsModule from "./modules/connections/connections.module.mu.js"
// The keyed hierarchy-contributor registry (mural framework): SolutionExplorerService
// resolves it to register its per-solution ProjectsListing + FileTree contributors.
import HierarchyContributorRegistry from "@pragmatic-tech-ai/mural/framework/hierarchy"
// TODL's project-system module (browser-safe, main barrel): the three built-in
// project TYPES (meta-model / library / architecture) + the ONE registry that
// indexes them under ProjectFactoryRegistryKey, the build-system + generator
// registries, the default presentation baker, and the ProjectEvents/GeneratorScheduler
// lifecycle. The New-Project gallery + open routing resolve that
// registry. Listed by class name: the class itself satisfies IModule statically.
import TodlProjectSystemModule from "@pragmatic-tech-ai/todl"
// The solution ENGINE module (todl): SolutionManagerService + settings registry only
// (project types now come from TodlProjectSystemModule). Rides along lazily (unused
// here → dormant); its manager resolves the composed ProjectFactoryRegistryKey.
import SolutionServicesEngine from "@pragmatic-tech-ai/todl"
// The solution-scoped language service (SolutionLanguageService + AnalysisEngine) that
// Monaco + the architecture services consume.
import LspServicesEngine from "@pragmatic-tech-ai/todl"
// The HOST seams SolutionServicesEngine's SolutionManagerService needs at
// construction (StorageRegistry/Prompt/PackageSource + the durable session store).
// A composition module so the seams are registered when AddModule runs — BEFORE the
// EditorShell (built later in this same compose) resolves TitleService/ToolboxService,
// which build the manager. Registering these in main.js is too late: that resolution
// happens during compose, before main.js runs.
import SolutionSeamsHostModule from "./services/solution/solution-seams-host-module.js"
// Renderer build seams (IBundler over IPC + build storage/package store) for BuildService.
import BuildHostModule from "@pragmatic-tech-ai/plexus-core/renderer/modules/build/build-host-module.js"
// Per-project Build/Publish facade (todl) over the composed BuildSystemRegistryKey
// (seeded by TodlProjectSystemModule below). Root-registered here so publishProject
// and the Solution Explorer's Build/Publish contributor resolve the one instance via
// BuildService.Key instead of each constructing its own.
import BuildService from "@pragmatic-tech-ai/todl"
// Facade over the solution-scoped services (Manager/Language/Build/Storage), selecting Remote vs Integrated
// by the active solution's origin. Registered under SolutionServices.Key.
import OriginSelectedSolutionServices from "@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams"
import SolutionOriginRegistry from "@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer"
import MetaModelModule from "./modules/meta-model/meta-model.module.mu.js"
import TenantExplorerModule from "./modules/tenant-explorer/tenant-explorer.module.mu.js"
import GraphViewerModule from "./modules/graph-viewer/graph-viewer.module.mu.js"
import LibraryModule from "./modules/library/library.module.mu.js"
import McpClientModule from "./modules/mcp-client/mcp-client.module.mu.js"
import SkillsModule from "./modules/skills/skills.module.mu.js"
import AppUiGenModule from "./modules/app-ui-gen/app-ui-gen.module.mu.js"
import HelpOverlayModule from "@pragmatic-tech-ai/plexus-core/renderer/help/help-overlay.module.mu.js"
import AgentChatModule from "./modules/agent-chat/agent-chat.module.mu.js"
import ProblemsModule from "./modules/problems/problems.module.mu.js"
import CodeEditorModule from "./modules/code-editor/code-editor.module.mu.js"
import TypeScriptEditorModule from "./modules/typescript/typescript.module.mu.js"
import SvgEditorModule from "./modules/svg-editor/svg-editor.module.mu.js"
import MarkdownViewerModule from "./modules/markdown-viewer/markdown-viewer.module.mu.js"

// Shared icon dictionary — one Geometry per capability, merged into the app's
// Resources (via `merge` below) so each module's `Icon = @<Key>` resolves.
import PlexusIcons from "./plexus-icons.mu.js"

// Services live under ./services/<service>/, each folder carrying the service
// (and, where it has view resources, a *.resources.mu dictionary merged below).
// app.mu only COMPOSES: it registers services in `.services:` and merges each
// service's resource dictionary — the templates themselves live with the service.

// Shared storage — the Storage module (plexus-core) registers FileSystemService
// (native open/save dialogs, read/write, directory listing) and StorageService
// (the universal storage front door, seeded with the local-FS provider). Resolved
// via FileSystemService.Key / StorageService.Key. Added in .modules: below.
import Storage from "@pragmatic-tech-ai/plexus-core/renderer/modules/storage"

// Static host environment (dirs, platform, versions, flags). No view resources.
import EnvironmentService from "@pragmatic-tech-ai/plexus-core/renderer/environment/environment-service.js"

// Live window-height feed (ViewportService.Height) — the Problems popup caps its
// list at 30% of it. No view resources.
import ViewportService from "@pragmatic-tech-ai/plexus-core/renderer/viewport/viewport-service.js"

// System-clipboard seam — the Problems popup's copy actions write through it.
import ClipboardService from "@pragmatic-tech-ai/mural/framework"

// Preview server — the concrete IPreviewServer (plexus-core capability) over the
// window.api.previewServer preload bridge. Registered under PreviewServerKey (its
// static Key) so HtmlAppContributor's Serve HTML app command resolves it.
import IpcPreviewServer from "./services/preview-server/ipc-preview-server.js"

// Environment publish — the concrete IEnvironmentPublisher (plexus-core capability) over the
// window.api.environmentPublish preload bridge. Registered under EnvironmentPublisherKey.
import IpcEnvironmentPublisher from "./services/environment-publish/ipc-environment-publisher.js"
// Environment run/test — the concrete IEnvironmentRunTester over the window.api.runTest preload bridge.
// Registered under EnvironmentRunTesterKey.
import IpcEnvironmentRunTester from "./services/environment-run-test/ipc-environment-run-tester.js"
// Graph contribute — the concrete IGraphContributor (plexus-core capability) over the
// window.api.graphContribute preload bridge. Registered under GraphContributorKey.
import IpcGraphContributor from "./services/graph-contribute/ipc-graph-contributor.js"
// Env solutions - the concrete IEnvSolutionLister over the window.api.envSolutions preload bridge.
import IpcEnvSolutionLister from "./services/env-solutions/ipc-env-solution-lister.js"
// The held dev session over the preload bridge (DevStorageSessionKeys.Session): the dev-environment
// storage backend and the Remote solution services resolve it.
import PlexusDevSession from "./services/dev-session/plexus-dev-session.js"
// Upload - the concrete IUploadContributor over the window.api.upload preload bridge.
import IpcUploadContributor from "./services/upload/ipc-upload-contributor.js"
// Account — the concrete IAccountService (plexus-core capability) over the window.api.account
// preload bridge. Registered under AccountServiceKey.
import IpcAccountService from "./services/account/ipc-account-service.js"
// Environments contents — the renderer seam the Tenant Explorer reads an environment's apps and
// graphs through, over the preload bridge. Registered under EnvironmentsApiKey.
import EnvironmentsContentsSource from "./services/environments/environments-contents-source.js"

// Recent-projects MRU — persists opened/created projects to a JSON file under
// userData (via FileSystemService), surfaced by the Open Project dialog.
import RecentProjectsService from "@pragmatic-tech-ai/plexus-core/renderer/projects/recent-projects-service.js"

// Open-projects set — persists which projects are open to a JSON file under
// userData, so the workspace restores on launch (ProjectCommandsService.RestoreSession).
import OpenProjectsStore from "@pragmatic-tech-ai/plexus-core/renderer/projects/open-projects-store.js"

// The shared window chrome — PragmaticWindowChrome (plexus-core) — owns the title
// bar strip, the menu-bar look, and TitleService. Plexus supplies its brand mark
// + menu bar (@WindowBrand / @WindowMenu) and a title source
// (PlexusTitleSource, registered under TitleSourceKey in .services: below so it is
// available before the header's ControlTemplate resolves $service(TitleService)).
import PragmaticWindowChrome from "@pragmatic-tech-ai/plexus-core/renderer/modules/window-chrome"
import TitleSourceKey from "@pragmatic-tech-ai/plexus-core/renderer/modules/window-chrome"
import PlexusTitleSource from "./window/plexus-title-source.js"

// Background work: a pluggable-executor manager that runs background operations
// and surfaces each as a live entry in the status bar (progress, cancel, output
// document). Root-registered so any service can submit; its status-bar dock is
// contributed by BackgroundWorkModule and rendered by BackgroundWorkResources.
import BackgroundWorkService from "@pragmatic-tech-ai/plexus-core/renderer/modules/background-work"
import SkillCatalog from "./modules/skills/services/skill-catalog.js"
import SkillRunner from "./modules/skills/services/skill-runner.js"
import BackgroundWorkModule from "./modules/background-work/background-work.module.mu.js"
import SaveModule from "./modules/save/save.module.mu.js"
import BackgroundWorkResources from "./modules/background-work/background-work.resources.mu.js"
// The account area: the StatusBar account cell + the "Platform address" setting
// (AccountModule), the cell/dialog views (AccountResources), and AccountSignInModule, which
// builds the account dialog host at module load so a picker's Sign in works from boot.
import AccountSignInModule from "./modules/account/account-sign-in-module.js"
import AccountModule from "./modules/account/account.module.mu.js"
import AccountResources from "./modules/account/account.resources.mu.js"

// Plexus's window-chrome slots: @WindowBrand (SolariaMark) + @WindowMenu (the
// File/Edit/View/Help MenuButtons), filled into the shared PragmaticWindowChrome
// strip. Merged below.
import PlexusWindowChrome from "./window/plexus-window.resources.mu.js"

// Capability content services + their side-pane templates.
import PanelsResources from "./services/panels/panels.resources.mu.js"

// Board editor (ported from the Boardmer demo, distributed across the shell
// regions). BoardWorkspaceService owns the seeded BoardDocument + the live
// Board control and presents the canvas in the Content region; BoardResources
// carries the icons, toolbar/tile templates, and the ToolBox shapes panel.
import BoardWorkspaceService from "@pragmatic-tech-ai/mural/framework"
import BoardResources from "./modules/board/board.resources.mu.js"

// Layout pipeline inspector: composes a Fresco layout pipeline and runs it on
// the active board. Root-registered so the shell Inspector region reaches
// the same instance the canvas menu opens.
import LayoutPipelineService from "./modules/board/layout/layout-pipeline-service.js"
import LayoutInspectorResources from "./modules/board/layout/layout-inspector.resources.mu.js"

// The New/Open project, references, set-version and shared Confirm DIALOG templates.
import SolutionDialogsResources from "@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/solution-dialogs.resources.mu.js"
// The Contribute to graph / Publish to environment pickers (ContributeTargetDialog, PublishTargetDialog).
import TargetDialogsResources from "@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/services/target-dialogs.resources.mu.js"
// Solution Explorer panel view: DataTemplate[SolutionExplorerService] (command bar
// + empty state + one virtualized TreeView) and the single HierarchicalDataTemplate
// [HierarchyItem]. The dialog templates come from SolutionDialogsResources (below).
import SolutionExplorerResources from "@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer/solution-explorer.resources.mu.js"
// The connection editor dialog's DataTemplate (ConnectionEditorDialogModel).
import ConnectionsResources from "./modules/connections/connections.resources.mu.js"
import ConnectionInspectionResources from "./modules/connections/connection-inspection.resources.mu.js"

// Meta-models capability panel: the published-meta-models virtualized tree
// (DataTemplate[MetaModelsService] + HierarchicalDataTemplate[MetaModelTreeNode]).
import MetaModelResources from "./modules/meta-model/meta-model.resources.mu.js"
import TenantExplorerResources from "./modules/tenant-explorer/tenant-explorer.resources.mu.js"
import GraphViewerResources from "./modules/graph-viewer/graph-viewer.resources.mu.js"

// Libraries capability panel (DataTemplate[LibrariesPanelService] + rows).
import LibraryResources from "./modules/library/library.resources.mu.js"
import McpClientResources from "./modules/mcp-client/mcp-client.resources.mu.js"

// Agent chat panel (DataTemplate[ChatSession] + transcript item templates).
import AgentChatResources from "./modules/agent-chat/agent-chat.resources.mu.js"

// Conversations nav panel (DataTemplate[ChatSessionsService] + row templates). The
// manager/persistence services are registered by AgentChatModule's .services block
// (root-scoped, like the other module services), so main.js + the panel share one
// instance; only the view resources are merged here.
import ConversationsResources from "./modules/agent-chat/conversations.resources.mu.js"

// Problems dock (DataTemplate[ProblemsService] + ProblemsRow rows).
import ProblemsResources from "./modules/problems/problems.resources.mu.js"

// Code editor: opens files as Monaco-backed CodeDocuments (a DomHost carries
// Monaco's DOM into the SVG surface via <foreignObject>). CodeEditorService
// opens/dedupes tabs; CodeEditorResources carries DataTemplate[CodeDocument].
import CodeEditorService from "./modules/code-editor/code-editor-service.js"

// Document tab strip — overrides the framework's DataTemplate[DocumentsContentHostService]
// with an ExtendedTabControl that adds a top-right overflow dropdown (Close All +
// the open-tabs list). No service; view resources only.
import DocumentTabsResources from "./services/document-tabs/document-tabs.resources.mu.js"

// Right-dock tab strip override — shadows the framework's DataTemplate[PanelDockService]
// with a title-only header (no per-tab close), a clean navigation-style strip.
import DockTabsResources from "./services/dock-tabs/dock-tabs.resources.mu.js"

// Shared TODL live-validation service (base-aware): validates any authoring
// project's .todl files against its declared bases via checkAgainst. Root-scoped
// like ProjectFactoryRegistry so every module's editor can attach documents.
import TodlLanguageClient from "./services/todl/todl-language-client.js"
import TodlPresentationRegistry from "./modules/board/services/todl-presentation-registry.js"
import ArchitectureModelService from "./modules/architecture-projects/services/architecture-model-service.js"
import ArchBoardBindingService from "./modules/architecture-projects/services/arch-board-binding-service.js"
import ArchNavigationService from "./modules/architecture-projects/services/arch-navigation-service.js"
import CandidateChooserService from "@pragmatic-tech-ai/mural/framework"
import ChooserResources from "./modules/architecture-projects/services/chooser.resources.mu.js"
import ViewpointPickerResources from "./modules/architecture-projects/services/viewpoint-picker.resources.mu.js"
import SkillsResources from "./modules/skills/skills.resources.mu.js"
import SkillsAuthoringResources from "./modules/skills/skills-authoring.resources.mu.js"
import HelpOverlayResources from "@pragmatic-tech-ai/plexus-core/renderer/help/help-overlay.resources.mu.js"
import BoardViewpointsEditor from "./modules/architecture-projects/services/board-viewpoints-editor.js"
import DiagnosticsService from "@pragmatic-tech-ai/plexus-core/renderer/diagnostics/diagnostics-service.js"
import WorkspaceRefreshService from "./services/workspace/workspace-refresh-service.js"
import FilesService from "./services/workspace/files-service.js"
import SolutionsInfoService from "./services/workspace/solutions-info-service.js"
import SolutionCloseService from "./services/workspace/solution-close-service.js"
import BuildSolutionService from "./services/workspace/build-solution-service.js"
import RuntimeService from "./services/workspace/runtime-service.js"
import FileWatchService from "./services/file-watch/file-watch-service.js"
import EditorReloadService from "./services/file-watch/editor-reload-service.js"
import ProjectRescanService from "./services/file-watch/project-rescan-service.js"
import CodeEditorResources from "./modules/code-editor/code-editor.resources.mu.js"
import SvgEditorResources from "./modules/svg-editor/svg-editor.resources.mu.js"
import MarkdownViewerResources from "./modules/markdown-viewer/markdown-viewer.resources.mu.js"

// Services formerly registered imperatively in the renderer bootstrap (main.js),
// moved here so ALL service registration is declarative in one place. The board
// persistence trio + close-guard + autosave keep their eager `.get()` in main.js
// (they must construct at boot); the three architecture contributors are
// alias-registered under the generic framework/document extension keys (the same
// `Impl -> Key` form as ElectronSettingsStore / DocumentsContentHostService above).
import BoardCameraService from "@pragmatic-tech-ai/mural/framework"
import BoardGuidesService from "@pragmatic-tech-ai/mural/framework"
import BoardCanvasService from "@pragmatic-tech-ai/mural/framework"
import SaveOnCloseGuard from "@pragmatic-tech-ai/mural/framework"
import DocumentCloseInterceptorKey from "@pragmatic-tech-ai/mural/framework"
import AutosaveService from "@pragmatic-tech-ai/mural/framework"
import ArchNewBoardParticipant from "./modules/architecture-projects/services/arch-new-board-participant.js"
import NewFileParticipantKey from "@pragmatic-tech-ai/plexus-core/renderer/documents/new-file-participant.js"
import ArchEditViewpointsCommand from "./modules/architecture-projects/services/arch-edit-viewpoints-command.js"
import BoardCommandExtensionKey from "./modules/board/services/board-command-extension.js"
// Solution workspace capability impls + their DI keys (interfaces in plexus-core).
import PublishedBases from "./modules/meta-model/services/published-bases.js"
import PublishedBasesKey from "@pragmatic-tech-ai/plexus-core/renderer/projects"

// Wiki: an "Open Wiki" action on concept surfaces that opens the concept's
// declared markdown page (resolved from its open project) in a Monaco tab.
import WikiLocator from "./services/wiki/wiki-locator.js"
import WikiService from "./services/wiki/wiki-service.js"
import WikiResources from "./services/wiki/wiki.resources.mu.js"


// Settings: persistence store, the footer-gear launcher, and the settings-page
// view resources. ApplicationSettings (framework, auto-provided by EditorShell)
// + the store under SettingsStoreKey turn on persistence to userData/settings.json.
import ElectronSettingsStore from "@pragmatic-tech-ai/plexus-core/renderer/settings/settings-store.js"
import PlexusSettingsContribution from "@pragmatic-tech-ai/plexus-core/renderer/settings/settings-contribution.js"
import SettingsResources from "@pragmatic-tech-ai/plexus-core/renderer/settings/settings.resources.mu.js"
import SavePromptResources from "./services/dialogs/save-prompt.resources.mu.js"
import BoardExportPreviewResources from "./modules/board-export/board-export-preview.resources.mu.js"

// Help menu: About + Keyboard Shortcuts dialog bodies (services/menu/), opened
// by HelpCommandsService (registered below in `.services:`).
import AboutDialogResources from "./services/menu/about-dialog.resources.mu.js"
import ShortcutsDialogResources from "./services/menu/shortcuts-dialog.resources.mu.js"
// Main-menu command services (services/menu/ + services/window/): Edit (Undo/Redo/
// Cut/Copy/Paste), View (Zoom/Toggle Side Bar/Toggle Problems/Agent Chat), Help
// (About/Shortcuts/Quit) — each a thin bridge from a MenuItem.Command to an
// existing seam (ActiveDocument, NavigationService, ProblemsService,
// ChatSessionsService, DialogService). WindowService is the Quit seam
// HelpCommandsService resolves. All root-registered so the menu bar (mounted
// once, at title-bar template application) and any other call site resolve the
// SAME instance.
import EditCommandsService from "@pragmatic-tech-ai/mural/framework"
import ViewCommandsService from "./services/menu/view-commands-service.js"
import HelpCommandsService from "./services/menu/help-commands-service.js"
import WindowService from "@pragmatic-tech-ai/plexus-core/renderer/modules/window-chrome/window-service.js"
// Framework tokens registered at the app ROOT below (see `.services:`).
import SettingsStoreKey from "@pragmatic-tech-ai/mural/framework"
import ApplicationSettings from "@pragmatic-tech-ai/mural/framework"
import SettingsContributionKey from "@pragmatic-tech-ai/mural/framework"

// The Navigation region's service is provided by EditorShell itself: a base
// NavigationService whose destinations flatten from the modules listed below.
// No app-level `.services:` registration is needed — the shell supplies the
// default (an app wanting custom navigation would register its own against
// NavigationService.Key to override it).
Application [ Theme = Pragmatic, Scheme = PragmaticDark ] {
    .services: {
        // Keyed hierarchy-contributor registry (mural framework) — the Solution
        // Explorer's Hierarchy resolves it and registers its per-solution
        // contributors imperatively. Root-registered so the single instance is
        // shared across every Hierarchy the capability rebuilds.
        HierarchyContributorRegistry
        EnvironmentService
        // Live viewport (window) height, bindable + resize-reactive. The Problems
        // popup derives its 30% list cap from this.
        ViewportService
        // System clipboard seam for the Problems popup's copy-all + per-row copy.
        ClipboardService
        // Preview server over the preload bridge (PreviewServerKey): HtmlAppContributor's
        // Serve HTML app command resolves it to serve the built html-bundle locally.
        IpcPreviewServer
        // Environment publish over the preload bridge (EnvironmentPublisherKey): PublishToEnvironmentContributor's
        // Publish to environment command resolves it to upload the remote build via the main process.
        IpcEnvironmentPublisher
        // Environment run/test over the preload bridge (EnvironmentRunTesterKey): RunTestContributor's
        // Run/Test in environment command resolves it to load the remote build into the dev runtime.
        IpcEnvironmentRunTester
        // Graph contribute over the preload bridge (GraphContributorKey): ContributeToGraphContributor
        // resolves it to contribute a built solution to a dev graph via the main process.
        IpcGraphContributor
        // Env solutions over the preload bridge (EnvSolutionListerKey): the Open-from-environment picker lists an environment's solutions through it.
        IpcEnvSolutionLister
        // The held dev session over the preload bridge (DevStorageSessionKeys.Session): one session
        // serves the dev-environment storage backend and the Remote solution services.
        PlexusDevSession
        // Upload over the preload bridge (UploadContributorKey): UploadToEnvironmentContributor resolves it.
        IpcUploadContributor
        // Account over the preload bridge (AccountServiceKey): signed-in state, email sign-in and
        // the environments the account may contribute or publish to.
        IpcAccountService
        // Environments contents over the preload bridge (EnvironmentsApiKey): the Tenant Explorer
        // reads an environment's apps and graphs through it.
        EnvironmentsContentsSource
        // TitleService is registered by the PragmaticWindowChrome module (below);
        // Plexus supplies its title source here (bound to the shared TitleSourceKey)
        // so it is registered during app compose — before the header ControlTemplate
        // resolves $service(TitleService), whose ctor getRequired()s the source.
        PlexusTitleSource -> TitleSourceKey
        // Background-work manager — root-registered so any service can submit work;
        // its status-bar dock binds $service(BackgroundWorkService). Eagerly
        // resolved in main.js.
        BackgroundWorkService
        // Per-project Build/Publish facade over the composed build-system registry
        // (BuildSystemRegistryKey, seeded by TodlProjectSystemModule). Registered under
        // BuildService.Key (ServiceProvider.tokenFor uses the static Key), so the
        // workspace publish path and the Solution Explorer Build/Publish
        // contributor both resolve this single instance.
        BuildService
        // ISolutionServices facade (Phase 1: delegates to the engine singletons the modules
        // below register; resolved lazily, so order vs. the engines is irrelevant).
        SolutionOriginRegistry
        OriginSelectedSolutionServices
        // Unified skill catalog across project/global/packaged scopes. Root-
        // registered so the Solution workspace resolves it to build the
        // Run Agent/Skill submenu; lazily discovers per project on demand.
        SkillCatalog
        // Typed/model-aware skill runner (#3): collects inputs + resolves bindings,
        // then hands off to ChatSessionsService. The Run Agent/Skill menu calls it.
        SkillRunner
        // Recent-projects MRU (persisted under userData) — the Open Project
        // dialog lists it; open/create push to it.
        RecentProjectsService
        // Open-projects set (persisted under userData) — ProjectLifecycle updates it
        // on open/close and ProjectCommandsService.RestoreSession reads it at launch.
        OpenProjectsStore
        // Persistence backend for ApplicationSettings, bound to the framework's
        // SettingsStoreKey (a different token than the impl class itself).
        ElectronSettingsStore -> SettingsStoreKey
        // Settings contribution: supplies the framework's settings seam with the
        // rail gear icon (@Settings) + the settings view (SettingsPage). EditorShell
        // pins a footer RailAction wired to the framework SettingsLauncherService,
        // which presents CreateView() in the content region. Bound to the framework
        // token so the shell resolves it.
        PlexusSettingsContribution -> SettingsContributionKey
        // Board editor hub: owns the seeded board DOCUMENT (an IDocument).
        // Root-registered so the ToolBox panel and the startup opener (main.js)
        // resolve the SAME instance. It no longer holds a control — the canvas is
        // materialized by DataTemplate[BoardDocument] in the content region.
        BoardWorkspaceService
        // Layout pipeline inspector service — reachable shell-wide (the Inspector
        // region template and the canvas "Layout" menu resolve this instance).
        LayoutPipelineService
        // Content region host — a DocumentsContentHostService (TDI: open-set +
        // ActiveDocument + Close) bound to the framework's ContentHostService.Key.
        // The shell's content region, the tab strip, the settings launcher, and
        // main.js all resolve THIS instance through that key. Root-registered so
        // the root-scoped launcher reaches the same instance the shell uses
        // (otherwise EditorShell registers it shell-scoped, unreachable from root).
        // The framework DocumentsContentHostService routes its user-initiated close
        // commands through the registered IDocumentCloseInterceptor (SaveOnCloseGuard
        // below: dirty → Save/Don't-Save/Cancel prompt). Bound to the framework's
        // ContentHostService key, so the tab strip, settings launcher, and main.js
        // resolve THIS instance.
        DocumentsContentHostService -> ContentHostService
        // Right-dock region host — the tabbed panel service. Same root-scope
        // reason as the content host: main.js seeds the Chat tab (dock.Add(agent))
        // and routes inspectors here at startup, resolving this instance via
        // app.Services.get(PanelDockService.Key) from the ROOT. EditorShell
        // otherwise registers it shell-scoped — unreachable from root — so the
        // bootstrap gets undefined, no Chat tab is added, and the panel starts
        // collapsed. Root-registering makes EditorShell's has() guard share this
        // instance the shell region binds via $service(PanelDockService).
        PanelDockService
        // Main-menu command services (Edit/View/Help — the menu bar's Edit/View/
        // Help MenuButtons bind their commands via $service(X), which resolves
        // these from the ROOT the moment the title bar's ControlTemplate applies,
        // same timing as the File MenuButton's BoardExportService). Each is a
        // thin command bridge; see services/menu/ for the seams each resolves.
        EditCommandsService
        ViewCommandsService
        HelpCommandsService
        // Quit seam HelpCommandsService.QuitCommand resolves (over window.api.
        // titlebar). Root-registered alongside it.
        WindowService
        // (The project-type registry is no longer registered here: it is the
        // engine's IProjectFactoryRegistry, registered under ProjectFactoryRegistryKey
        // by TodlProjectSystemModule at the head of `.modules:` below. Module services
        // compose into the ROOT provider, so the root-scoped SolutionWorkspaceService
        // reaches it — the same root-reachability the old app-level registration
        // guaranteed.)
        // Document-type registry (module .documents → editors). Root-registered so
        // the root-scoped SolutionWorkspaceService resolves a file's editor (by
        // extension) through it. Its constructor populates from module .documents:
        // blocks.
        DocumentTypeRegistry
        ApplicationSettings
        // Code editor: opens files as Monaco-backed document tabs. Resolves the
        // content host + FileSystemService lazily, so registration order is free.
        CodeEditorService
        // Source-agnostic diagnostics store — the single sink the TODL validator
        // publishes to and the Problems dock + editor consume from.
        DiagnosticsService
        // Out-of-process TODL language client (replaces the in-renderer validator):
        // owns the LSP connection, the project source/base feed, diagnostics
        // routing, and the Monaco provider adapters.
        TodlLanguageClient
        // Aggregates every presentation source's baked icon assets + entityKey index
        // into one merged app dictionary. Owns its own sources + refresh lifecycle
        // (EnsureStarted/Refresh); every icon consumer (board canvas, toolbox) bakes
        // through its one Refresh() API, kept fresh on solution-graph rebuilds.
        TodlPresentationRegistry
        // One live architecture model per open architecture project (keyed by
        // RootPath): composes the project's bases + .todl files via
        // ModelDraft.fromSources. Built lazily on first modelFor; its
        // ActiveSolutionMembers subscription drops a model when its project closes.
        ArchitectureModelService
        // Observes opened documents and binds architecture-project boards to
        // their ArchModel (label sync + orphan removal); eagerly resolved in
        // main.js so its OpenDocuments subscription is live from boot.
        ArchBoardBindingService
        // Resolves an architecture node's navigable relations (component /
        // technology / category) and routes "Go to Definition" to either the
        // declaring .todl source or the published term in the Libraries panel.
        // Consumed by ArchBoardBinding to populate each node's nav-target facet.
        ArchNavigationService
        // (ArchModelToolboxContributor retired — the ToolboxService now owns the
        // Model/Scenario pages via ModelToolboxPage/ScenarioToolboxPage.)
        // Popup for ambiguous term-drops: lists candidate (X,m) actions and
        // completes the drop with the chosen one. Mounted as a board-canvas
        // overlay (see BoardResources); resolved on demand by the drop factory.
        CandidateChooserService
        // Shared "edit governing viewpoints" flow (pick → confirm removals →
        // re-scope) for the board toolbar command + explorer context menu.
        BoardViewpointsEditor
        // Agent workspace tools: subscribes to the agent event stream and services
        // refresh_project (re-scan + re-validate + reply). Eagerly resolved in
        // main.js so it's listening before the first turn.
        WorkspaceRefreshService
        // Agent `files` tool: subscribes to the agent event stream and services
        // read/list/write/move/delete on solution members. Eagerly resolved in main.js.
        FilesService
        // Agent `solutions` tool: active/open/describe/metamodel reads over the open
        // solution. Eagerly resolved in main.js.
        SolutionsInfoService
        // Agent `close_solution` tool: closes the active solution or a named member on request.
        // Eagerly resolved in main.js.
        SolutionCloseService
        // Agent `build_solution` tool: builds every member of the active solution and reports a
        // per-member outcome. Eagerly resolved in main.js.
        BuildSolutionService
        // Agent `runtime` tool: reads a deployed environment's graphs / loaded graph / one Cypher page.
        // Eagerly resolved in main.js.
        RuntimeService
        // External file-change watcher: watches open project roots and broadcasts
        // changes. Eagerly resolved in main.js so it listens from boot.
        FileWatchService
        // Reloads editor buffers on external change (prompts on dirty conflict).
        EditorReloadService
        // Re-scans + re-validates the owning project on external change (debounced).
        ProjectRescanService
        // Wiki: resolve a concept → its declaring open project's markdown page
        // (WikiLocator) and open it (WikiService.OpenWikiCommand, shared by the
        // four concept surfaces via the @OpenWikiMenu context menu).
        WikiLocator
        WikiService
        // ── Moved from the renderer bootstrap (main.js) ──────────────────────
        // Board persistence trio (camera zoom/pan, ruler guides, canvas page +
        // grid) — generic to every .board. Eagerly resolved in main.js so each
        // one's document + settings subscriptions are live from boot.
        BoardCameraService
        BoardGuidesService
        BoardCanvasService
        // Close interceptor: the framework SaveOnCloseGuard prompts Save / Don't Save /
        // Cancel before a dirty tab closes. DocumentsContentHostService (above) finds it
        // through DocumentCloseInterceptorKey; eagerly resolved in main.js.
        SaveOnCloseGuard -> DocumentCloseInterceptorKey
        // Autosave: periodically saves every dirty document (interval + on/off from
        // the "Documents" settings). Eagerly resolved in main.js so its timer starts
        // from boot.
        AutosaveService
        // Architecture-project contributions, alias-registered under the generic
        // framework/document extension keys: prompt for governing viewpoints when a
        // new .board is created (NewFileParticipant), the "Edit Viewpoints…"
        // toolbar command (BoardCommandExtension), and the explorer node
        // context-menu action (NodeCommandContributor).
        ArchNewBoardParticipant -> NewFileParticipantKey
        ArchEditViewpointsCommand -> BoardCommandExtensionKey
        // Solution workspace capability impls (DI seams defined in plexus-core). Each
        // is registered ONLY under its interface key ⇒ a single instance (the alias
        // `Impl -> Key` lowers to `register(Key, p => new Impl(p))`). The three
        // capabilities backed by an already-registered singleton (live validation,
        // base resolver, problems dock) are instance-shared code-side in
        // main.js instead, so they don't spawn a duplicate.
        PublishedBases         -> PublishedBasesKey
    }

    .modules: {
        // TODL's project system FIRST: it seeds the project-factory / build-system /
        // generator registries every later module resolves or extends. It is the only
        // registrant of ProjectFactoryRegistryKey (the container is last-wins, so a
        // second registrant would silently shadow it).
        TodlProjectSystemModule
        // Shared storage: registers FileSystemService (native file system via
        // window.api.fs) + StorageService (universal front door, local-FS provider
        // seeded). The Solution workspace resolves StorageService to build a project's
        // rooted IStorage; remote backends (cloud/REST) register more providers.
        Storage
        BoardModule
        BoardExportModule
        ArchitectureProjectsModule
        // Host seams for the solution engine's SolutionManagerService — MUST compose
        // before the EditorShell resolves TitleService/ToolboxService (both build the
        // manager, whose ctor getRequired's these). Placed before SolutionServicesEngine.
        SolutionSeamsHostModule
        // Solution engine module (todl): SolutionManagerService + settings registry
        // (no project types — those come from TodlProjectSystemModule above).
        SolutionServicesEngine
        // Build seams: binds the renderer IBundler (IPC) + storage/package-store providers so todl's BuildService runs builds/publish in-renderer; registers the html-bundle system.
        BuildHostModule
        // Hosts the in-process TODL language service; composes after SolutionServicesEngine
        // so it inherits SolutionManagerService + the package-source seam.
        LspServicesEngine
        // Connections wiring (client + editor launcher) — before the Solution Explorer,
        // which resolves both when its tree builds.
        ConnectionsModule
        // Solution Explorer — the left-panel tree Capability (replaces the retired
        // Project Explorer panel). Backed by SolutionExplorerService over a
        // Hierarchy of the active solution's members + file trees.
        SolutionExplorerModule
        MetaModelModule
        TenantExplorerModule
        GraphViewerModule
        LibraryModule
        McpClientModule
        SkillsModule
        AppUiGenModule
        HelpOverlayModule
        AgentChatModule
        ProblemsModule
        CodeEditorModule
        TypeScriptEditorModule
        SvgEditorModule
        MarkdownViewerModule
        BackgroundWorkModule
        SaveModule
        // After .services: (IpcAccountService under AccountServiceKey): it resolves the account
        // at module load to own SignInRequested.
        AccountSignInModule
        AccountModule
        // Shared window chrome: the title bar strip + menu look + TitleService.
        PragmaticWindowChrome
    }

    resources: {
        merge PlexusIcons

        // A vertical-stack items panel. A bare ItemsControl has no default
        // ItemsPanel in mural (unlike WPF), so without one it renders nothing —
        // the merged service dictionaries reference this as their ItemsPanel. Kept
        // here (not in a service folder) as a genuinely app-level shared helper.
        ItemsPanelTemplate x:key="VerticalStackPanel" {
            StackPanel [ Orientation = Vertical ]
        }

        // The status bar keeps the framework default @Bg1 chrome tone (with
        // the title bar + activity rail), so it is NOT restyled here — the side
        // pane, right dock, and document area are the @Bg2 work
        // surfaces; the status bar is chrome.

        // Round the left side pane's corners (@RadiusMd) to match the right
        // dock + document area. CornerRadius is a themeable DP on
        // ShellSideContentPane (mural 0.41.4, defaults to square); the template
        // clips the pane content to the rounded bounds.
        //
        // Template + Fill are re-declared DELIBERATELY: an app-level IMPLICIT
        // Style shadows the theme Style in Application.Resources, so mural's
        // Seal() resolves the implicit BasedOn to THIS style, trips the
        // self-reference guard, and inherits no Template — the pane would vanish.
        // Naming a concrete Template (@PlexusSideContentPane) + the
        // @Bg2 Fill here makes the style self-contained.
        Style [ TargetType = ShellSideContentPane ] {
            Template     = @PlexusSideContentPane;
            Fill         = @Bg2;
            CornerRadius = @RadiusMd;
            // 1dp inset so the pane floats off the window/splitter edges (matches
            // the document area + right dock).
            Margin       = (1);
        }

        // Resize splitters between the panels: paint the resting divider with the
        // window chrome tone (@Bg1) so it's visually invisible in the gap the
        // panel margins open up, while hover/drag still tint it to @ControlAccent and
        // thicken (imperative chrome in splitter.ts). RestBrush is mural 0.43.0.
        // Self-contained (re-declares Template + PreviewBrush) so the app-level
        // implicit Style doesn't trip mural's Seal() self-reference guard and drop
        // the framework Template — same pattern as the ShellSideContentPane style.
        Style [ TargetType = Splitter ] {
            Template     = @DefaultSplitter;
            PreviewBrush = @ControlAccent;
            RestBrush    = @Bg1;
        }

        // VSCode-style scrollbars: hidden until the pointer is over the scroll
        // region (or it's actively scrolling), then fade in as an overlay (no
        // layout width). App-wide via an implicit Style; self-contained
        // (re-declares Template) to avoid mural's Seal() self-reference guard
        // dropping the framework Template. mural 0.44.0 hover-to-show.
        Style [ TargetType = ScrollViewer ] {
            Template             = @DefaultScrollViewer;
            IsAutoHideScrollBars = true;
        }

        // Plexus's brand + File-menu slots for the shared @PragmaticTitleBar, set
        // as the shell's HeaderContent below.
        merge PlexusWindowChrome

        // Background-work status-bar dock (@BackgroundWorkDock) + task row + output
        // document templates.
        merge BackgroundWorkResources

        // Account status-bar cell (@AccountStatusCell) + the account dialog body.
        merge AccountResources

        // Each service's view resources live with the service, merged app-global
        // here (see ./services/<service>/*.resources.mu).
        merge PanelsResources
        merge SettingsResources
        merge SavePromptResources
        merge BoardExportPreviewResources
        merge AboutDialogResources
        merge ShortcutsDialogResources
        merge SkillsResources
        merge SkillsAuthoringResources
        merge HelpOverlayResources

        // Board editor: icons + canvas/toolbar-tile/shapes templates. The shell
        // chrome (command toolbar, document tabs, Format-Shape inspector) is now
        // the framework EditorShell default, data-driven from the app's declared
        // commands + the active document — so no per-app shell template override.
        merge BoardResources

        // Layout pipeline builder view (DataTemplate[LayoutInspector]).
        merge LayoutInspectorResources

        // Solution dialog templates (New/Open project, references, set-version, confirm).
        merge SolutionDialogsResources

        // Environment pickers for Contribute to graph and Publish to environment.
        merge TargetDialogsResources

        // Solution Explorer panel view: DataTemplate[SolutionExplorerService] +
        // HierarchicalDataTemplate[HierarchyItem].
        merge SolutionExplorerResources
        merge ConnectionsResources
        merge ConnectionInspectionResources

        // Meta-models capability panel (DataTemplate[MetaModelsService] + rows).
        merge MetaModelResources

        // Tenant Explorer capability panel (DataTemplate[TenantExplorerService] + rows).
        merge TenantExplorerResources
        merge GraphViewerResources

        // Libraries capability panel (DataTemplate[LibrariesPanelService] + rows).
        merge LibraryResources
        merge McpClientResources

        // Agent chat panel (DataTemplate[ChatSession] + transcript item templates).
        merge AgentChatResources

        // Conversations nav panel (DataTemplate[ChatSessionsService] + row templates).
        merge ConversationsResources

        // Problems dock (StatusBar DataTemplate[ProblemsService] + ProblemsRow rows).
        merge ProblemsResources

        // Drop-candidate chooser popup (DataTemplate[CandidateChooserService] +
        // ChooserRow rows), overlaid on the board canvas.
        merge ChooserResources

        // Board-viewpoints picker dialog (DataTemplate[ViewpointPickerModel] +
        // PickerRow checkbox rows), shown modally via DialogService at board
        // creation and when editing the board's governing viewpoints.
        merge ViewpointPickerResources

        // Code editor (DataTemplate[CodeDocument] declares a CodeEditor — a
        // DomHost subclass hosting Monaco, self-bound to the document's Content).
        merge CodeEditorResources

        // SVG editor (DataTemplate[SvgDocument] — two bottom tabs: an SvgSceneHost
        // visual render and a CodeEditor XML view; both project from the document's
        // $Content markup). Opens .svg files.
        merge SvgEditorResources

        // Rendered Markdown viewer (DataTemplate[MarkdownDocument] — a RichTextBlock
        // over the parsed FlowDocument). Opens .md/.markdown files read-only.
        merge MarkdownViewerResources

        // Shared "Open Wiki" context menu (@OpenWikiMenu), attached by the four
        // concept surfaces when their row's $HasWiki is true.
        merge WikiResources

        // Document tab strip override: ExtendedTabControl with a top-right
        // overflow dropdown (Close All + open-tabs list). Shadows the framework's
        // DocumentsContentHostService template from Application.Resources.
        merge DocumentTabsResources

        // Right-dock tab strip override: a title-only, close-less navigation strip.
        // Shadows the framework's DataTemplate[PanelDockService] from Application.Resources.
        merge DockTabsResources

        // The app root — the framework's default EditorShell. Regions are
        // data-driven (services + the active document); the one piece of app
        // chrome is the title bar (@PragmaticTitleBar from the shared
        // PragmaticWindowChrome module), painted into the Header region via
        // HeaderContent (the OS frame is hidden). @PragmaticTitleBar is a
        // ControlTemplate (its themed visuals build lazily, after the theme is
        // active), so a ContentControl hosts it.
        EditorShell x:root [ HeaderContent = ContentControl [ Template = @PragmaticTitleBar ] ] { }
    }
}
