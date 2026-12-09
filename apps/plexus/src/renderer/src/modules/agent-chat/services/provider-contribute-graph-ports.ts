import type { IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { BuildSystemRegistryKey, BuildStorageProviderKey, PackageStoreKey } from '@pragmatic-tech-ai/todl'
import { SolutionServices, type ISolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams'
import { SolutionPackageBuilder } from '@pragmatic-tech-ai/plexus-core/renderer/modules/graph-contribute/solution-package-builder.js'
import type { ContributedPackage, GraphContributeResult } from '@pragmatic-tech-ai/plexus-core/renderer/modules/graph-contribute'
import type { TargetRef } from '@pragmatic-tech-ai/plexus-core/shared/account-api.js'
import { IpcGraphContributor } from '../../../services/graph-contribute/ipc-graph-contributor.js'
import type { IContributeGraphPorts } from './contribute-graph-handler.js'

// The live-environment ports for ContributeGraphHandler: resolves the solution services and build
// seams from the service provider on demand, and contributes through the preload graph bridge.
export class ProviderContributeGraphPorts implements IContributeGraphPorts
{
    private static readonly BuildUnavailable = 'The solution build services are unavailable: the solution cannot be contributed.'

    private readonly provider: IServiceProvider
    // A fresh ProviderContributeGraphPorts is constructed per contribute_graph request (see
    // ChatSessionsService.handleContributeGraph), so this instance's lifetime IS one contribute
    // operation. Resolving SolutionServices once (lazily) and reusing it therefore gives a single
    // per-operation snapshot: ActiveSolutionName and BuildPackages read the same one, with no
    // re-resolve TOCTOU, and nothing is cached across operations.
    private resolvedServices: ISolutionServices | undefined

    constructor(provider: IServiceProvider)
    {
        this.provider = provider
    }

    private get services(): ISolutionServices | undefined
    {
        if (this.resolvedServices === undefined) this.resolvedServices = this.provider.get(SolutionServices.Key)
        return this.resolvedServices
    }

    public ActiveSolutionName(): string | undefined
    {
        return this.services?.Manager.ActiveSolution?.Name
    }

    public async BuildPackages(): Promise<readonly ContributedPackage[]>
    {
        const registry = this.provider.get(BuildSystemRegistryKey)
        const storage = this.provider.get(BuildStorageProviderKey)
        const packages = this.provider.get(PackageStoreKey)
        const services = this.services
        if (registry === undefined || storage === undefined || packages === undefined || services === undefined)
        {
            throw new Error(ProviderContributeGraphPorts.BuildUnavailable)
        }
        return new SolutionPackageBuilder(registry, storage, packages, services).Build()
    }

    public Contribute(target: TargetRef, graphName: string, solutionName: string, packages: ContributedPackage[]): Promise<GraphContributeResult>
    {
        return new IpcGraphContributor().Contribute(target, graphName, solutionName, packages)
    }
}
