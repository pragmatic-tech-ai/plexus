// Resolves an environment name (+ optional source) to a relay TargetRef. When `source` is omitted it
// defaults to the develop target's own source, else Console. Shared by every agent tool that addresses
// a dev environment (solutions list, create_solution).
import {
    AccountWire, TargetIdentity, TargetSource,
    type AccountTargets, type EnvironmentTarget, type IAccountBridge, type TargetRef,
} from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'

export class EnvironmentTargetResolver
{
    public static readonly UnknownSource = 'Unknown `source`: expected one of the known environment sources.'
    private static readonly NoAccountBridge = 'The account bridge is unavailable — the Electron preload bridge did not load.'
    private static readonly AccountBridgeKey = 'account'
    // The source assumed when `source` is omitted and the environment is not among the develop targets.
    // INTENTIONAL: an unknown environment falls back to Console, whereas plexus-core ProjectCommandsService.ResolveEnvironmentRef
    // throws UnknownEnvironment; the difference is deliberate and aligning them is out of scope here.
    private static readonly DefaultSource = TargetSource.Console

    // Throws an Error carrying UnknownSource when `source` is given but not a known source.
    public static async Resolve(environment: string, source?: string): Promise<TargetRef>
    {
        if (source === undefined || source === '') return { Name: environment, Source: await EnvironmentTargetResolver.DefaultSourceOf(environment) }
        if (TargetIdentity.IsSource(source)) return { Name: environment, Source: source }
        throw new Error(EnvironmentTargetResolver.UnknownSource)
    }

    // Cites the account-api documented equivalence: Develop defaults to Contribute. `??` falls back only
    // when Develop is undefined (a console that does not list it yet), never for an empty array (intended).
    public static DevelopOf(targets: AccountTargets): EnvironmentTarget[]
    {
        return targets.Develop ?? targets.Contribute
    }

    public static AccountBridge(): IAccountBridge
    {
        const bridge = (globalThis as unknown as { api?: Record<string, IAccountBridge | undefined> }).api?.[EnvironmentTargetResolver.AccountBridgeKey]
        if (bridge === undefined) throw new Error(EnvironmentTargetResolver.NoAccountBridge)
        return bridge
    }

    private static async DefaultSourceOf(environment: string): Promise<TargetSource>
    {
        try
        {
            const targets = AccountWire.Unwrap(await EnvironmentTargetResolver.AccountBridge().Targets())
            return EnvironmentTargetResolver.DevelopOf(targets).find((t) => t.Name === environment)?.Source ?? EnvironmentTargetResolver.DefaultSource
        }
        catch
        {
            return EnvironmentTargetResolver.DefaultSource
        }
    }
}
