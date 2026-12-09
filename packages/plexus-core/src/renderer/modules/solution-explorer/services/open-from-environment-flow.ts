import type { Signal, PropertyChangedEventArgs, IDisposable, IPromptService } from '@pragmatic-tech-ai/todl-runtime'
import type { Solution } from '@pragmatic-tech-ai/todl'
import type { DialogService } from '@pragmatic-tech-ai/mural/framework'
import { TargetIdentity, type TargetChoice, type TargetRef } from '../../../../shared/account-api.js'
import type { IEnvSolutionLister } from '../../env-solutions/index.js'
import { DevEnvironmentLocation } from '../../storage/dev-environment-location.js'
import { InfoDialog } from './info-dialog.js'
import { SolutionOriginRegistry } from './solution-origin-registry.js'
import { TargetPickerFlow, type ITargetPicker } from './target-dialog.js'

// The part of the held dev session the flow drives: bind it to an environment, route its authoring
// to a named solution, and release it again.
export interface IOpenFromEnvSession
{
    Open(target: TargetRef): Promise<void>;
    Close(): Promise<void>;
    SelectAuthoring(solutionId: string): Promise<unknown>;
    CreateSolution(params: { Name: string }): Promise<unknown>;
}

// The part of the engine solution manager the flow drives (SolutionManagerService satisfies it).
export interface IOpenFromEnvManager
{
    readonly ActiveSolution: Solution | undefined;
    OpenSolution(location: string): Promise<void>;
    CloseSolution(): Promise<void>;
    PropertyChanged(name: string): Signal<PropertyChangedEventArgs>;
}

// "Open from dev environment": pick an environment + solution, then open it through the engine from
// its dev-environment:// location over the held dev session.
//
// Ordering: when the solution being replaced is itself a dev solution, it is closed FIRST (the engine
// discard prompt lives there), so the held session is only re-bound once the replace is confirmed and
// the previous solution never talks to the new environment. The expected origin is registered by
// location BEFORE the engine opens, so the very first rebuild triggered by the new active solution
// already resolves the Remote services; the final registration is then keyed by the Solution itself.
//
// Lifetime: one instance lives as long as its owner. It watches the active solution, and once no dev
// solution is active (closed, or replaced by a local one) it unregisters the origin and closes the
// held session. While a Run is in progress the watcher stays quiet, so a back-to-back open never
// closes a session the new environment owns. Any failure rolls back (no half-open state).
export class OpenFromEnvironmentFlow
{
    private static readonly ActiveSolutionProperty = 'ActiveSolution'
    private static readonly OpenFailedTitle = 'Open from dev environment failed'
    private static readonly CreatedButNotOpenedTemplate = "'{name}' was created in {env} but could not be opened — use Open from dev environment to open it."
    private static readonly NewNamePromptLabel = 'Name of the new solution'
    private static readonly AlreadyExistsTemplate = "A solution named '{name}' already exists in this environment."
    private static readonly NamePlaceholder = /\{name\}/g
    private static readonly PlaceholderPattern = /\{(name|env)\}/g
    private static readonly NameKey = 'name'

    private running = false
    private bound = false
    private opened: Solution | undefined
    private watch: IDisposable | undefined
    // The session close the watcher started, if any: the next bind waits for it so it cannot tear that bind down.
    private closing: Promise<void> | undefined

    public constructor(
        private readonly createPicker: () => ITargetPicker,
        private readonly session: IOpenFromEnvSession,
        private readonly manager: IOpenFromEnvManager,
        private readonly registry: SolutionOriginRegistry,
        private readonly dialogs: DialogService | undefined,
        private readonly createNewPicker: () => ITargetPicker,
        private readonly lister: () => IEnvSolutionLister,
        private readonly prompts: () => IPromptService)
    {
    }

    public get IsRunning(): boolean { return this.running }

    // A second invocation while one is in flight is ignored.
    public async Run(): Promise<void>
    {
        if (this.running) return
        this.running = true
        this.EnsureWatching()
        try
        {
            await this.RunOnce()
        }
        finally
        {
            this.running = false
        }
    }

    private async RunOnce(): Promise<void>
    {
        let choice: TargetChoice | undefined
        try
        {
            await this.closing
            choice = await TargetPickerFlow.Choose(this.createPicker())
        }
        catch (e)
        {
            await this.Surface(e)
            return
        }
        if (choice === undefined || choice.SolutionName === undefined) return
        await this.OpenByRef(TargetIdentity.RefOf(choice), choice.SolutionName)
    }

    // "New solution in dev environment": pick an environment, ask for a name, then create the solution there
    // and open it. A second invocation while one is in flight is ignored.
    public async RunNew(): Promise<void>
    {
        if (this.running) return
        this.running = true
        this.EnsureWatching()
        try
        {
            await this.RunNewOnce()
        }
        finally
        {
            this.running = false
        }
    }

    private async RunNewOnce(): Promise<void>
    {
        let env: TargetRef
        let name: string
        try
        {
            await this.closing
            const choice = await TargetPickerFlow.Choose(this.createNewPicker())
            if (choice === undefined) return
            env = TargetIdentity.RefOf(choice)
            const raw = await this.prompts().PromptText(OpenFromEnvironmentFlow.NewNamePromptLabel)
            if (raw === undefined) return
            name = raw.trim()
            if (name === '') return
            // Advisory only: the relay is the authority on a racing duplicate.
            const existing = await this.lister().ListSolutions(env)
            if (existing.includes(name))
            {
                await this.Surface(new Error(OpenFromEnvironmentFlow.AlreadyExists(name)))
                return
            }
        }
        catch (e)
        {
            await this.Surface(e)
            return
        }
        await this.OpenByRef(env, name, true)
    }

    // Opens the named solution of an environment over the held dev session, non-interactively: the
    // same body the picker-driven RunOnce runs once a target is chosen (Task 6's open_solution tool
    // drives this directly with a caller-supplied ref). Replaces the current dev solution first (its
    // discard prompt included), binds the session, routes authoring, then opens from the location;
    // any failure rolls the whole thing back. Suppresses the active-solution watcher for the duration
    // (via the running flag) when it was not already entered through Run, so the replace's close never
    // tears down the session the new environment is about to own, and ensures the watcher is live so
    // the session is released once this solution later closes.
    public async OpenByRef(env: TargetRef, name: string, create = false): Promise<void>
    {
        this.EnsureWatching()
        const owns = !this.running
        if (owns) this.running = true
        try
        {
            await this.closing
            if (!await this.ReplaceCurrentDevSolution()) return
            const baseline = this.manager.ActiveSolution
            const location = DevEnvironmentLocation.Build(env.Name, name)
            let created = false
            try
            {
                this.bound = true
                await this.session.Open(env)
                if (create)
                {
                    await this.session.CreateSolution({ Name: name })
                    created = true
                }
                await this.session.SelectAuthoring(name)
                this.registry.ExpectOpen(location, env, name)
                await this.manager.OpenSolution(location)
            }
            catch (e)
            {
                this.registry.CancelExpected()
                await this.Abort(baseline)
                await this.Surface(created ? new Error(OpenFromEnvironmentFlow.CreatedButNotOpened(name, env.Name)) : e)
                return
            }
            this.registry.CancelExpected()
            const active = this.manager.ActiveSolution
            if (active === undefined || active === baseline)
            {
                // The engine declined to replace the current solution: nothing opened.
                await this.CloseSession()
                return
            }
            this.registry.Register(active, env, name)
            this.opened = active
        }
        finally
        {
            if (owns) this.running = false
        }
    }

    // When the solution being replaced is a dev solution, closes it now (its dirty prompt included) so the
    // session is not re-bound under it. False when the maker declined and it is still open.
    private async ReplaceCurrentDevSolution(): Promise<boolean>
    {
        const previous = this.manager.ActiveSolution
        if (previous === undefined || this.registry.Get(previous) === undefined) return true
        try
        {
            await this.manager.CloseSolution()
        }
        catch (e)
        {
            await this.Surface(e)
            return false
        }
        if (this.manager.ActiveSolution === previous) return false
        this.ForgetOpened()
        this.registry.Unregister(previous)
        return true
    }

    // Rolls a failed open back: a solution that became active is closed again and loses its origin, and the
    // session is released.
    private async Abort(baseline: Solution | undefined): Promise<void>
    {
        const active = this.manager.ActiveSolution
        if (active !== undefined && active !== baseline)
        {
            this.registry.Unregister(active)
            try
            {
                await this.manager.CloseSolution()
            }
            catch
            {
                // Best effort: the original failure is the one worth showing.
            }
        }
        await this.CloseSession()
    }

    private EnsureWatching(): void
    {
        this.watch ??= this.manager.PropertyChanged(OpenFromEnvironmentFlow.ActiveSolutionProperty).subscribe(() => this.OnActiveChanged())
    }

    // Once no dev solution is active (and no Run is mid-flight) the origin goes and the session is released.
    private OnActiveChanged(): void
    {
        if (this.running) return
        const active = this.manager.ActiveSolution
        if (active !== undefined && this.registry.Get(active) !== undefined) return
        this.ForgetOpened()
        if (this.bound) void this.CloseSession()
    }

    private ForgetOpened(): void
    {
        if (this.opened === undefined) return
        this.registry.Unregister(this.opened)
        this.opened = undefined
    }

    private CloseSession(): Promise<void>
    {
        this.bound = false
        const closing = this.CloseQuietly()
        this.closing = closing
        return closing
    }

    private async CloseQuietly(): Promise<void>
    {
        try
        {
            await this.session.Close()
        }
        catch
        {
            // Best effort: nothing more can be done for a session that will not close.
        }
    }

    // One pass over the template, so a substituted value is never itself re-scanned for placeholders.
    private static CreatedButNotOpened(name: string, env: string): string
    {
        return OpenFromEnvironmentFlow.CreatedButNotOpenedTemplate.replace(
            OpenFromEnvironmentFlow.PlaceholderPattern,
            (_match, key: string) => key === OpenFromEnvironmentFlow.NameKey ? name : env)
    }

    private static AlreadyExists(name: string): string
    {
        return OpenFromEnvironmentFlow.AlreadyExistsTemplate.replace(OpenFromEnvironmentFlow.NamePlaceholder, () => name)
    }

    private async Surface(error: unknown): Promise<void>
    {
        if (this.dialogs === undefined) return
        await InfoDialog.Show(this.dialogs, OpenFromEnvironmentFlow.OpenFailedTitle, error instanceof Error ? error.message : String(error))
    }

    public dispose(): void
    {
        this.watch?.dispose()
        this.watch = undefined
    }
}
