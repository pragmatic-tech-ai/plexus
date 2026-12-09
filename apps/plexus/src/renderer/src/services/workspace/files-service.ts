// Renderer handler for the agent's `files` tool. Subscribes to the pushed agent
// event stream and, for each Files request, resolves the target solution member by
// `ref` and performs the operation on that member's IStorage — so it works the same
// for local and dev-environment members. Replies via the agent bridge, which unblocks
// the tool call in main. (Approval for write/move/delete is gated in main, before the
// request is emitted.)
import { ServiceBase, ServiceKey, type IServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import type { IStorage } from '@pragmatic-tech-ai/todl-runtime'
import { AgentEventKind, FilesMode, type FilesRequest, type FilesResult, type IAgentApi } from '../../../../shared/agent-api.js'
import { ActiveSolutionMembers } from '../solution/active-solution-members.js'

export class FilesService extends ServiceBase
{
    public static readonly Key = new ServiceKey<FilesService>('FilesService')

    private static readonly NoBridge =
        'FilesService: window.api.agent is unavailable — the Electron preload bridge did not load.'
    private static readonly NotOpen = 'Solution member is not open: no open member contains the given ref.'
    private static readonly BadPath = 'Path must be project-relative and must not contain ".." segments.'
    private static readonly MissingContent = 'Mode "write" requires `content`.'
    private static readonly MissingTo = 'Mode "move" requires `to`.'
    private static readonly UnknownMode = 'Unknown files mode.'
    private static readonly Separator = '/'
    private static readonly Backslash = /\\/g
    private static readonly ParentSegment = '..'
    private static readonly CurrentSegment = '.'
    private static readonly DriveLetter = /^[A-Za-z]:/
    private static readonly RootPath = 'Path must name a file or folder inside the project; the project root cannot be modified.'

    private readonly agent: IAgentApi
    private readonly unsubscribe: () => void

    constructor(provider: IServiceProvider)
    {
        super(provider)
        const bridge = (globalThis as unknown as { api?: { agent?: IAgentApi } }).api
        if (bridge?.agent === undefined) throw new Error(FilesService.NoBridge)
        this.agent = bridge.agent
        this.unsubscribe = this.agent.onEvent(({ Event: event }) =>
        {
            if (event.Kind === AgentEventKind.Files) void this.handle(event.Request)
        })
    }

    public dispose(): void { this.unsubscribe() }

    private async handle(req: FilesRequest): Promise<void>
    {
        let result: FilesResult
        try
        {
            result = await this.execute(req)
        }
        catch (e)
        {
            result = { id: req.id, error: e instanceof Error ? e.message : String(e) }
        }
        await this.agent.filesResult(result)
    }

    private async execute(req: FilesRequest): Promise<FilesResult>
    {
        const member = ActiveSolutionMembers.From(this.Provider).ResolveByPath(req.ref)
        if (member === undefined) return { id: req.id, error: FilesService.NotOpen }
        if (!FilesService.IsSafePath(req.path)) return { id: req.id, error: FilesService.BadPath }
        if (req.mode !== FilesMode.Read && req.mode !== FilesMode.List && FilesService.IsRootPath(req.path))
        {
            return { id: req.id, error: FilesService.RootPath }
        }
        const storage: IStorage = member.Storage
        switch (req.mode)
        {
            case FilesMode.Read:
                return { id: req.id, text: await storage.ReadText(req.path) }
            case FilesMode.List:
            {
                const entries = await storage.List(req.path)
                return { id: req.id, entries: entries.map((x) => ({ name: x.Name, isDirectory: x.IsDirectory })) }
            }
            case FilesMode.Write:
                if (req.content === undefined) return { id: req.id, error: FilesService.MissingContent }
                await storage.WriteText(req.path, req.content)
                return { id: req.id, ok: true }
            case FilesMode.Move:
                if (req.to === undefined) return { id: req.id, error: FilesService.MissingTo }
                if (!FilesService.IsSafePath(req.to) || FilesService.IsRootPath(req.to)) return { id: req.id, error: FilesService.BadPath }
                await storage.Rename(req.path, req.to)
                return { id: req.id, ok: true }
            case FilesMode.Delete:
                await storage.Delete(req.path)
                return { id: req.id, ok: true }
            default:
                return { id: req.id, error: FilesService.UnknownMode }
        }
    }

    // True for '' or a path made only of '.' segments (the project root itself).
    private static IsRootPath(path: string): boolean
    {
        return path.replace(FilesService.Backslash, FilesService.Separator).split(FilesService.Separator)
            .every((seg) => seg === '' || seg === FilesService.CurrentSegment)
    }

    // Project-relative and confined: not absolute (POSIX '/', drive letter, UNC) and no '..' segment.
    private static IsSafePath(path: string): boolean
    {
        const p = path.replace(FilesService.Backslash, FilesService.Separator)
        if (p.startsWith(FilesService.Separator) || FilesService.DriveLetter.test(p)) return false
        return !p.split(FilesService.Separator).includes(FilesService.ParentSegment)
    }
}

export default FilesService
