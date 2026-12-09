// A dev-environment location split back into its two named parts.
export interface DevEnvironmentRef
{
    readonly EnvironmentName: string;
    readonly SolutionName: string;
}

// The location format of a dev-environment solution:
// dev-environment://<environment name>/<solution name>[/...]. One home for building
// and parsing it, so StorageService can route by scheme without a new parameter.
export class DevEnvironmentLocation
{
    public static readonly BackendId = 'dev-environment'
    public static readonly Scheme = `${DevEnvironmentLocation.BackendId}://`

    private static readonly Separator = '/'

    public static Is(location: string): boolean
    {
        return location.startsWith(DevEnvironmentLocation.Scheme)
    }

    public static Build(environmentName: string, solutionName: string): string
    {
        return DevEnvironmentLocation.Scheme + encodeURIComponent(environmentName)
            + DevEnvironmentLocation.Separator + encodeURIComponent(solutionName)
    }

    // The inverse of Build: the environment name and solution name a locator carries, or undefined
    // when it is not a dev-environment location or is missing the solution segment. Decodes both
    // segments (each was percent-encoded by Build).
    public static Parse(location: string): DevEnvironmentRef | undefined
    {
        if (!DevEnvironmentLocation.Is(location)) return undefined
        const rest = location.slice(DevEnvironmentLocation.Scheme.length)
        const cut = rest.indexOf(DevEnvironmentLocation.Separator)
        if (cut < 0) return undefined
        const environmentName = decodeURIComponent(rest.slice(0, cut))
        const solutionName = decodeURIComponent(rest.slice(cut + 1))
        if (environmentName === '' || solutionName === '') return undefined
        return { EnvironmentName: environmentName, SolutionName: solutionName }
    }

    // The path inside the environment's source: everything after the environment segment.
    public static RootOf(location: string): string
    {
        const rest = location.slice(DevEnvironmentLocation.Scheme.length)
        const cut = rest.indexOf(DevEnvironmentLocation.Separator)
        return cut < 0 ? '' : rest.slice(cut + 1).split(DevEnvironmentLocation.Separator).map(decodeURIComponent).join(DevEnvironmentLocation.Separator)
    }
}
