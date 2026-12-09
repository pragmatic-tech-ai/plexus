import { BuildService, type IBuildService, parseManifest } from '@pragmatic-tech-ai/todl'
import type { IStorage, ILocalFileAccess } from '@pragmatic-tech-ai/todl-runtime'
import { PROJECT_MANIFEST_FILENAME } from '../../../projects/project-factory.js'
import { BuildProgressReporter, type ITaskProgressSink } from './build-progress-reporter.js'
import { RemoteBuildDirName } from '../../../../shared/environment-publish-api.js'

// The shared "build the remote flavor" primitive, in a neutral home so its callers need not depend on
// any contributor class to run it. Builds the html-bundle-remote flavor into <project>/build-remote and
// returns its output dir; the remote target AppName is the project manifest id (falling back to its name).
// Used by PublishToEnvironmentContributor (deploy), RunTestContributor (run/test) and
// ProjectCommandsService.BuildRemoteFor (the non-interactive agent path) — the same build output feeds
// all three. Behavior is identical to the body these callers previously shared.
export class RemoteFlavorBuilder
{
    private static readonly SystemId = 'html-bundle'
    private static readonly FlavorId = 'html-bundle-remote'
    // Its own dir, distinct from HtmlAppContributor build/, so publishing never clobbers the
    // local Open/Serve HTML app output (and vice versa).
    public static readonly BuildDir = RemoteBuildDirName
    private static readonly BuildFailedPrefix = 'Build failed: '
    private static readonly NoOutputPathError = 'Build produced no output path to publish'

    public static async BuildRemote(buildService: IBuildService, storage: IStorage, ctx: ITaskProgressSink): Promise<string>
    {
        const manifest = parseManifest(await storage.ReadText(PROJECT_MANIFEST_FILENAME))
        const options =
        {
            OutputRootOverride: (storage as unknown as ILocalFileAccess).ResolveOsPath(RemoteFlavorBuilder.BuildDir),
            Remote: { AppName: manifest.id ?? manifest.name },
        }
        const result = await buildService.Build(storage, RemoteFlavorBuilder.SystemId, RemoteFlavorBuilder.FlavorId, new BuildProgressReporter(ctx), options)
        if (!result.Result.Ok)
        {
            throw new Error(`${RemoteFlavorBuilder.BuildFailedPrefix}${BuildService.FormatErrors(result.Result.Diagnostics)}`)
        }
        if (result.Result.OutputPath === undefined) throw new Error(RemoteFlavorBuilder.NoOutputPathError)
        return result.Result.OutputPath
    }
}
