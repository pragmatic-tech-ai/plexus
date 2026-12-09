// Renderer bootstrap — a thin plain-JS entry (mural convention: bootstraps
// stay plain JS). Vite bundles this and everything it pulls in, resolving
// `mural/*` to the built dist (see electron.vite.config).
//
// `app` is the initialized Application compiled from app.mu; handing it an
// HtmlTarget mounts the mural UI into #app. In the Electron renderer this is
// Chromium, so mural's SVG pipeline runs exactly as it does in a browser.
// Self-hosted icon font (@font-face). Imported before anything else so the face
// is registered by the time `document.fonts.load` runs below — resolves from
// local disk instead of the Google CDN, so the shell isn't gated on two network
// round-trips (was a multi-second white window). See fonts.css.
import './fonts.css'
import { app } from './app.mu.js'
import { HtmlTarget } from '@pragmatic-tech-ai/mural/visual-engine'
import { ThemeManager, Density, RelayCommand, SettingSourceKey } from '@pragmatic-tech-ai/mural/runtime'
import { ContentHostService, PanelDockService, DialogService, ApplicationSettings, DocumentShortcutsService, BoardCanvasService, AutosaveService, DocumentCloseInterceptorKey } from '@pragmatic-tech-ai/mural/framework'
import { confirmCloseDocs } from './services/documents/confirm-close-docs.js'
import { ChatSessionsService } from './modules/agent-chat/services/chat-sessions-service.js'
import { ProjectAgentCatalog } from './modules/agent-chat/services/project-agent-catalog.js'
import { TemplateGalleryService } from './modules/agent-chat/services/template-gallery-service.js'
import { TenantExplorerService } from './modules/tenant-explorer/services/tenant-explorer-service.js'
import { attachAutoOpenInspector } from './modules/board/behaviors/auto-open-inspector-behavior.js'
import { HelpOverlayController } from '@pragmatic-tech-ai/plexus-core/renderer/help/help-overlay-behavior.js'
import { HelpDocumentStore } from '@pragmatic-tech-ai/plexus-core/renderer/help/help-document-store.js'
import skillsMd from './modules/help-overlay/docs/skills.md?raw'
import { attachZoomShortcuts } from './modules/board/behaviors/zoom-shortcuts.js'
import { ThemeSchemePicker } from '@pragmatic-tech-ai/plexus-core/renderer/theme'
import { attachTitleBar, removeSplash, TitleService, MenuDragRegion } from '@pragmatic-tech-ai/plexus-core/renderer/modules/window-chrome'
import { BackgroundWorkService } from '@pragmatic-tech-ai/plexus-core/renderer/modules/background-work'
import { SolutionExplorerService, SolutionWorkspaceService, ProjectCommandsService, LiveValidationSync } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer'
import { WorkspaceRefreshService } from './services/workspace/workspace-refresh-service.js'
import { ModelQueryService } from './modules/architecture-projects/services/model-query-service.js'
import { FilesService } from './services/workspace/files-service.js'
import { SolutionsInfoService } from './services/workspace/solutions-info-service.js'
import { SolutionCloseService } from './services/workspace/solution-close-service.js'
import { BuildSolutionService } from './services/workspace/build-solution-service.js'
import { RuntimeService } from './services/workspace/runtime-service.js'
import { FileWatchService } from './services/file-watch/file-watch-service.js'
import { EditorReloadService } from './services/file-watch/editor-reload-service.js'
import { ProjectRescanService } from './services/file-watch/project-rescan-service.js'
import { ArchBoardBindingService } from './modules/architecture-projects/services/arch-board-binding-service.js'
import { ArchModelToolboxContributor } from './modules/architecture-projects/services/arch-model-toolbox-contributor.js'
import { BoardCameraService } from '@pragmatic-tech-ai/mural/framework'
import { BoardGuidesService } from '@pragmatic-tech-ai/mural/framework'
import { registerTodlLanguage } from './modules/meta-model/todl-language.js'
import { registerMuralLanguage } from './modules/code-editor/mural-language.js'
import { TodlLanguageClient } from './services/todl/todl-language-client.js'
import { ProblemsService } from './modules/problems/problems-service.js'
import { LiveValidationKey, BaseResolverKey, ProblemsDockKey } from '@pragmatic-tech-ai/plexus-core/renderer/projects'
import { registerTodlProviders } from './modules/meta-model/todl-lsp/register-providers.js'
import { TypeScriptModule } from './modules/typescript/typescript-module.js'
import { MuralDiagnosticsBridge } from './modules/code-editor/mural-diagnostics-bridge.js'
import { MuralDiagnosticsWiring } from './modules/code-editor/mural-language.js'
import { setCrossFileOpener } from './modules/code-editor/cross-file-open.js'
import { SolutionManagerService, SolutionLanguageService } from '@pragmatic-tech-ai/todl'
import { DurableApplicationStoreKey } from '@pragmatic-tech-ai/todl-runtime'
import { EnvironmentService } from '@pragmatic-tech-ai/plexus-core/renderer/environment/environment-service.js'
import { BagMigrationRunner } from '@pragmatic-tech-ai/plexus-core/renderer/modules/bags'

// The per-user default solution lives in its own folder under userData, so it is
// rooted from first run and auto-persists (unsaved work survives a restart).
const DEFAULT_SOLUTION_FOLDER = 'default-solution'

// Register the 'todl' Monaco language once, before any editor mounts, so .todl
// documents get syntax colouring. (Diagnostics/squiggles are independent of it.)
registerTodlLanguage()
// Register the 'mural' Monaco language so .mu/.mural files get syntax colouring.
registerMuralLanguage()

// Surface any uncaught error prominently (a swallowed mount throw shows as a
// blank white window otherwise).
window.addEventListener('error', (e) => console.error('[plexus] uncaught:', e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => console.error('[plexus] unhandled rejection:', e.reason))

// Run the whole shell at Compact density — matches the mural demo platform.
// ThemeManager.Density is an inherited attached property on the app root (set
// up by app.mu's initialize on import), so this single write cascades to every
// control's `when (ThemeManager.Density = Compact)` template trigger (tighter
// chip/toolbar/list chrome). Set before mount so the first layout is compact.
ThemeManager.Density = Density.Compact

// Pin layout to the loaded icon-font metrics before mounting — measureText
// returns fallback widths until the @font-face resolves.
await document.fonts.load('24px "Material Symbols Outlined"')
try {
    // Plexus's title feed (active doc → open project → "Plexus") is registered under
    // the shared TitleSourceKey in app.mu's .services: block (before compose), so the
    // PragmaticWindowChrome TitleService resolves it the moment the header binds
    // $service(TitleService).Title.
    const renderTarget = new HtmlTarget(document.getElementById('app'))
    app.initialize(renderTarget)
    // app.mu registers ApplicationSettings.Key itself (to wire the Electron settings
    // store), which makes EditorShell SKIP wiring the SettingSourceKey→ApplicationSettings
    // bridge — its guard is `!Services.has(ApplicationSettings.Key)`. Without that bridge
    // the DP SettingValue tier (which resolves via SettingSourceKey, NOT ApplicationSettings.Key)
    // finds no source, so every settings-backed DP — Board.DefaultIconWidth/Height, … —
    // falls back to its registration default (0), collapsing canvas icons. Wire the bridge
    // here to the SAME singleton, idempotently, before any document renders.
    if (!app.Services.has(SettingSourceKey)) {
        app.Services.register(SettingSourceKey, (p) => p.getRequired(ApplicationSettings.Key))
    }
    // Project capability seams (interfaces in plexus-core) backed by an
    // already-registered singleton: bind each capability key to the SAME instance.
    // The `.mu` `Impl -> Key` alias can't express instance-sharing (it lowers to
    // `new Impl(p)` — a duplicate), so these three are wired code-side. The three
    // adapter-backed capabilities (PublishedBases/BoardTreeExport/ProjectMenuSource)
    // ARE registered via the `.mu` alias, since each has only the one instance.
    app.Services.register(LiveValidationKey,  (p) => p.getRequired(TodlLanguageClient.Key))
    app.Services.register(BaseResolverKey,    (p) => p.getRequired(SolutionLanguageService.Key))
    app.Services.register(ProblemsDockKey,    (p) => p.getRequired(ProblemsService.Key))
    // TypeScript editing: Monaco TS worker config + per-project workspace/diagnostics sinks. Must
    // precede session restore (a restored .ts doc) and project attach (LiveValidationSync.Start).
    TypeScriptModule.Compose(app.Services, app.Services)
    // .mu compile errors -> Problems dock (bridge composed in TypeScriptModule.Compose).
    MuralDiagnosticsWiring.Attach(app.Services.getRequired(MuralDiagnosticsBridge.Key))
    // The SolutionManagerService host seams (StorageRegistry/Prompt/PackageSource +
    // the durable session store) are registered by SolutionSeamsHostModule in app.mu's
    // .modules: block — NOT here. They must exist before the shell mount resolves
    // TitleService/ToolboxService (both build the manager), which happens during app.mu's
    // compose IIFE, before this file runs; a module's RegisterServices composes in time.
    // The durable store is Restored below, once the manager exists, before session restore.
    // The shell chrome (title strip + @Surface) has mounted; drop the boot
    // splash once the browser has flushed a real frame. Double-rAF: the first
    // callback runs before paint, the second after — so we never reveal a blank
    // frame between the splash fading and mural's first render.
    requestAnimationFrame(() => requestAnimationFrame(() => removeSplash()))
    // Contribute the right-aligned status-bar colour-scheme picker (a service-
    // bound shell control) before opening the first document, so the toolbar
    // service surfaces it on the document-open rebuild.
    ThemeSchemePicker.register(app)
    // Custom frame: re-tint the native caption buttons (Window Controls Overlay)
    // to the mural header's surface on every scheme change (+ tag <body> on mac).
    // The title strip itself is painted by mural (Header region → @PlexusTitleBar).
    attachTitleBar(app)
    // Keep the HTML OS-drag "hole" (#drag-strip) synced to the mural-painted menu
    // bar's measured width, so Edit/View/Help never sit under the drag strip (which
    // would swallow their clicks). Re-measures on resize + theme change.
    MenuDragRegion.Attach(app)
    // Title feed: construct now so its ActiveDocument / ActiveSolutionMembers subscriptions
    // are live and document.title tracks from boot — even before the header view
    // first binds $service(TitleService).Title.
    app.Services.get(TitleService.Key)
    // Background-work manager: construct now so the status-bar dock's binding
    // resolves the same instance any submitter uses.
    const bg = app.Services.get(BackgroundWorkService.Key)
    // Dev-only demo hook for the e2e smoke: a 3-step fake task with progress + output.
    if (bg !== undefined) {
        globalThis.__bgDemo = () => bg.run('Demo task', async (ctx) => {
            for (let i = 1; i <= 3; i++) {
                ctx.throwIfCancelled()
                ctx.log(`step ${i}/3`)
                ctx.report(i / 3, `step ${i}/3`)
                await new Promise((r) => setTimeout(r, 150))
            }
            return 'done'
        })
    }
    // Construct the workspace-refresh service now so it subscribes to agent
    // events before any turn runs (it isn't tied to a visible panel).
    app.Services.get(WorkspaceRefreshService.Key)
    // Same for the agent `files` tool handler.
    app.Services.get(FilesService.Key)
    // The agent `solutions` tool handler.
    app.Services.get(SolutionsInfoService.Key)
    app.Services.get(SolutionCloseService.Key)
    // The agent `build_solution` tool handler.
    app.Services.get(BuildSolutionService.Key)
    // The agent `runtime` tool handler.
    app.Services.get(RuntimeService.Key)
    // And the agent `model` tool handler.
    app.Services.get(ModelQueryService.Key)
    // Construct the file-watch service now so it watches open project roots from
    // boot (it isn't tied to a visible panel); its consumers resolve it too.
    app.Services.get(FileWatchService.Key)
    // Editor-reload consumer: reloads open buffers on external change.
    app.Services.get(EditorReloadService.Key)
    // Project-rescan consumer: re-validates the owning project on external change.
    app.Services.get(ProjectRescanService.Key)
    // Arch board binding: construct now so it observes opened documents and
    // binds architecture boards to their ArchModel from boot.
    app.Services.get(ArchBoardBindingService.Key)
    // Arch model toolbox page: construct now so it observes the active document
    // from boot and contributes the "Model:" page for architecture boards.
    app.Services.get(ArchModelToolboxContributor.Key)
    // Eagerly wake the board persistence trio (registered in app.mu's .services:
    // block). Each restores per-board state on open and writes it back (debounced)
    // via the document's metadata slot; constructing them now makes their document +
    // settings subscriptions live from boot:
    //   • BoardCameraService — saved zoom/pan
    //   • BoardGuidesService — ruler guides
    //   • BoardCanvasService — PaginatedCanvas page size + grid (from "Board" settings)
    app.Services.get(BoardCameraService.Key)
    app.Services.get(BoardGuidesService.Key)
    app.Services.get(BoardCanvasService.Key)
    // Close interceptor (SaveOnCloseGuard, app.mu .services:): prompts Save / Don't
    // Save / Cancel before a dirty document closes. The host's close commands (tab ✕,
    // Close All) and the solution-explorer delete/close paths route through it; app
    // quit uses its own consolidated gate (confirmCloseDocs). Woken now so it's ready
    // before any close.
    app.Services.get(DocumentCloseInterceptorKey)
    // Autosave (app.mu .services:): periodically saves every dirty document (interval
    // + on/off from the "Documents" settings). Woken now so its timer starts at boot.
    app.Services.get(AutosaveService.Key)
    // The architecture-project contributors (new-board viewpoints participant,
    // edit-viewpoints toolbar command, explorer node context action) are now
    // alias-registered in app.mu's .services: block under the generic
    // framework/document extension keys — no bootstrap wiring needed here.
    // Wire the in-process TODL language client: register the Monaco provider
    // adapters against the in-renderer SolutionLanguageService and set the
    // cross-file opener. No out-of-process server/connection — the language
    // service runs in-process, so there is no handshake or server-restart resync.
    const todlClient = app.Services.get(TodlLanguageClient.Key)
    if (todlClient !== undefined) {
        registerTodlProviders(todlClient)
        // Cross-file go-to-definition: resolve a todl:// target back to its
        // (project, path) and open it in a tab + reveal, so navigation reaches
        // files that aren't already open. Non-todl URIs fall through to Monaco.
        setCrossFileOpener((uri, selection) => {
            const r = todlClient.resolveUri(uri)
            if (r === null) return false
            void app.Services.get(SolutionWorkspaceService.Key)?.OpenFileInProject(
                r.projectId, r.relpath, selection?.startLineNumber ?? 1, selection?.startColumn ?? 1)
            return true
        })
    }
    // The content region is document-driven (DocumentsContentHostService under
    // ContentHostService.Key). Nothing is opened at launch: the app starts with
    // no document tabs, and the user opens boards/files from the explorer. (We
    // used to seed an in-memory "Untitled Board" + a scratch.md tab here, but a
    // fixed seeded board fought the active-document model — the Format Shape
    // inspector bound to it instead of the board the user actually opened.)
    const host = app.Services.get(ContentHostService.Key)

    // Ctrl+S / Ctrl+Shift+S → Save / Save All; Ctrl+W → close the active document
    // through the close guard (prompts if dirty). CloseActiveCommand bridges "the
    // active document" to the host's id-keyed CloseDocumentCommand.
    if (host !== undefined) new DocumentShortcutsService().Attach(window, {
        SaveActiveCommand: host.SaveActiveCommand,
        SaveAllCommand: host.SaveAllCommand,
        CloseActiveCommand: new RelayCommand(
            () => { const d = host.ActiveDocument; if (d !== undefined) host.CloseDocumentCommand.Execute(d.Id) },
            () => host.ActiveDocument !== undefined),
    })

    // Ctrl +/−/0 → zoom in / out / reset on the active board's camera.
    if (host !== undefined) attachZoomShortcuts(host)

    // Save-on-quit: the main process awaits this from the window 'close' handler
    // (executeJavaScript). Resolves true when it's safe to quit (nothing dirty, or
    // the user chose Save All / Discard All) and false to cancel the quit.
    globalThis.__confirmCloseDocs = () =>
        host !== undefined ? confirmCloseDocs(host, app.Services.get(DialogService.Key)) : true

    // Dev/e2e: read a live setting value by key (used by the save-ux e2e to assert
    // the autosave settings registered with their defaults).
    globalThis.__getSetting = (k) => app.Services.get(ApplicationSettings.Key)?.Get(k)

    // Construct the solution engine singletons now — their collaborators were
    // registered up front (above), and the eager service block may already have
    // constructed SolutionManagerService via the workspace service; resolving here just
    // returns that same singleton (or builds it once if nothing did yet), before
    // the session restore below, so the ambient untitled solution's
    // ActiveSolution/Members chain is live from boot. SolutionLanguageService likewise —
    // its own ActiveSolution/Members subscription must be live before session
    // restore; BaseResolverKey resolves this SAME singleton.
    const manager = app.Services.get(SolutionManagerService.Key)
    app.Services.get(SolutionLanguageService.Key)
    // The manager now exists and has registered its session bag with the durable store; Restore it
    // so any persisted slice is applied before the session-restoring code below reads it, and so the
    // bag persists (debounced) from here on.
    await app.Services.get(DurableApplicationStoreKey)?.Restore()
    // One-shot: lift a legacy userData/connections.json into the global connection bags (idempotent
    // via its marker), so existing connections surface through the bag catalog.
    await BagMigrationRunner.RunGlobal(app.Services)
    // Now that both the language client and SolutionLanguageService are resolved,
    // subscribe once to the resolver's StaleMembers push (W3b Task 6): a producer
    // change → SolutionLanguageService.Invalidate → StaleMembers raise → coalesced
    // editor refresh here, with the resolver never blocking on this client.
    todlClient?.SubscribeToStaleMembers()

    // Keep live validation attached to the active solution's members. Started here, after
    // the solution-engine seams are wired and the manager is resolved, and BEFORE the session
    // restore below -- so its Members subscription is live to catch the members restore adds.
    // (Deliberately not in a ctor: the services mount during app.initialize, before the
    // engine seams are registered.)
    app.Services.get(LiveValidationSync.Key)?.Start()
    // Reopen the last saved solution by name, or open/create the per-user default
    // solution so unsaved work survives a restart. Runs AFTER the durable store is
    // restored (so lastSolution is in the session bag) and AFTER LiveValidationSync
    // starts (so its Members subscription catches the members this opens), and BEFORE
    // the project restore below.
    const env = app.Services.get(EnvironmentService.Key)
    const defaultSolutionFolder = `${env.UserDataDirectory}${env.PathSeparator}${DEFAULT_SOLUTION_FOLDER}`
    await manager?.RestoreSession(defaultSolutionFolder)
    // Restore the previous session's open projects (skips + prunes folders whose project
    // manifest is gone) via the engine ProjectLifecycle behind ProjectCommandsService, which
    // is wired to the OpenProjectsStore session. Fire-and-forget after mount.
    // A reopened solution already opened its member projects from its manifest, so
    // running the loose-project restore too would double-open them; only restore loose
    // projects into an empty solution (first run / empty default).
    const commands = app.Services.get(ProjectCommandsService.Key)
    const reopenedWithMembers = (manager?.ActiveSolution?.Members.ToArray().length ?? 0) > 0
    if (commands !== undefined && !reopenedWithMembers)
    {
        void commands.RestoreSession()
    }

    // Start the Solution Explorer capability AFTER the session restore kicks off, so the
    // active solution and its members exist when it subscribes to ActiveSolution and
    // builds its Hierarchy. Deferred (not in the ctor) because the solution-engine
    // seams are registered above, after mount.
    const solutionExplorer = app.Services.get(SolutionExplorerService.Key)
    if (solutionExplorer !== undefined) {
        solutionExplorer.Start()
    }

    // Construct the Tenant Explorer service now so it subscribes to the account's Changed signal and
    // refreshes live, like the Solution Explorer. It has no Start(); resolving it is the start.
    app.Services.get(TenantExplorerService.Key)

    // Right panel dock: restore stored conversations into the Conversations panel,
    // then open one starter conversation as the initial Chat tab. Constructing the
    // manager also wires its single agent-event listener. Also auto-open the Format
    // Shape inspector as a tab the first time a shape is selected (the behavior
    // watches the document's ActiveView, published when the canvas mounts).
    const dock = app.Services.get(PanelDockService.Key)
    const chats = app.Services.get(ChatSessionsService.Key)
    // Construct the .claude catalog cache now so the explorer's async submenu
    // populate resolves the same instance (it's otherwise lazy).
    app.Services.get(ProjectAgentCatalog.Key)
    if (chats !== undefined) {
        await chats.RestoreSession()
        // The single docked "Agent Chat" (restored in place if it has history). Other
        // sessions open as editor document tabs.
        await chats.EnsurePrimary()
        // Dev-only hooks for the e2e smoke: reach the manager from the page, and
        // launch a synthetic agent/skill run (no real .claude fixture needed).
        globalThis.__chats = chats
        globalThis.__runAgent = () => chats.RunAgentSkill(
            { kind: 'skill', name: 'demo-skill', description: '' }, '/tmp/x', 'Demo')
        // Flush all open conversations to disk. The main process awaits this from the
        // window 'close' handler (executeJavaScript) so nothing is lost on app quit.
        globalThis.__flushChats = () => chats.FlushAll()
    }
    // Flush the durable application store (lastSolution + recent solutions) to disk.
    // The main process awaits this from the window 'close' handler so a change made
    // within the store's debounce window is not lost on quit.
    globalThis.__flushDurable = () => app.Services.get(DurableApplicationStoreKey)?.Save()
    // Dev-only: a Card Gallery tab to preview the agent card templates without
    // driving the agent. Never seeded in packaged builds.
    // DISABLED — registration turned off by request; re-enable by uncommenting.
    // The TemplateGalleryService + its templates are kept intact (import above,
    // agent-chat.module.mu registration, DataTemplate in agent-chat.resources.mu).
    // if (dock !== undefined && env !== undefined && env.IsDevelopment)
    // {
    //     const gallery = app.Services.get(TemplateGalleryService.Key)
    //     if (gallery !== undefined) dock.Add(gallery)
    // }
    if (host !== undefined && dock !== undefined)
    {
        attachAutoOpenInspector(host, dock)
    }

    // Help overlay: show a hover "?" next to controls tagged with Help.Topic,
    // opening a scenario flyout from the lazy help-document store. Attached to
    // the shell root so PointerMove bubbles reach it; the store is a module
    // service. Mirrors the attach* behavior wiring above.
    const helpStore = app.Services.get(HelpDocumentStore.Key)
    helpStore?.RegisterDoc('skills', skillsMd)
    const helpRoot = app.Resources.Root
    if (helpStore !== undefined && helpRoot !== undefined) HelpOverlayController.Attach(helpRoot, helpStore)
} catch (err) {
    // Never let the splash hang over a failed mount — drop it so the error
    // surfaces (console / any error overlay) instead of a frozen loading screen.
    removeSplash()
    console.error('[plexus] mount failed:', err)
    throw err
}
