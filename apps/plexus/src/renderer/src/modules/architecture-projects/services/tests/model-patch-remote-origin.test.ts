import { describe, it, expect } from 'vitest'
import { ServiceProvider } from '@pragmatic-tech-ai/mural/runtime'
import { load, toJSON, type SolutionLanguageService } from '@pragmatic-tech-ai/todl'
import { FakeStorage, isLocalFileAccess } from '@pragmatic-tech-ai/todl-runtime'
import { SolutionServices, type ISolutionServices } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams'
import { FakeSolutionManager } from '../../../../services/solution/tests/fake-solution-manager.js'
import { ArchModelGateway } from '../arch-model-gateway.js'
import { ArchitectureModelService } from '../architecture-model-service.js'
import { ModelPatchApplier, ApplyOutcome } from '../model-patch-applier.js'
import { PatchOpKind, type ModelPatch } from '../../../../../../shared/model-patch-api.js'

// Locks the origin-agnostic premise: a patch applies against an architecture member
// whose IStorage is NOT local (no ILocalFileAccess), end to end through the real
// gateway, ArchitectureModelService and ArchModel save.
class RemoteOriginHarness
{
    public static readonly Root = 'remote://acme-arch'
    public static readonly ProjectName = 'Acme'
    public static readonly ProjectType = 'architecture'
    public static readonly ModelFile = 'model.todl'
    public static readonly Entity = 'archmm.api'
    public static readonly Concept = 'archmm.Component'
    public static readonly Field = 'label'
    public static readonly Value = 'Public API'

    private static readonly MetaModel = `namespace archmm {
  concept Component {}
  viewpoint ComponentView : frames Component
}`
    private static readonly Instance = `namespace archmm {
  model Arch : archmm conforms ComponentView { Component web {} }
}`

    public readonly Storage: FakeStorage
    public readonly Applier: ModelPatchApplier

    private constructor(storage: FakeStorage, applier: ModelPatchApplier)
    {
        this.Storage = storage
        this.Applier = applier
    }

    public static async Build(): Promise<RemoteOriginHarness>
    {
        const base = toJSON(load([{ uri: 'archmm.todl', text: RemoteOriginHarness.MetaModel }]).model)
        const provider = new ServiceProvider()
        const manager = new FakeSolutionManager()
        const language = { ResolveBasesFor: async () => ({ bases: [base], problems: [] }) } as unknown as SolutionLanguageService
        const storage = new FakeStorage(RemoteOriginHarness.Root)
        await storage.WriteText(RemoteOriginHarness.ModelFile, RemoteOriginHarness.Instance)
        manager.AddResolved({ RootPath: RemoteOriginHarness.Root, Name: RemoteOriginHarness.ProjectName, Type: RemoteOriginHarness.ProjectType }, storage)
        provider.registerInstance(SolutionServices.Key, { Manager: manager, Language: language } as unknown as ISolutionServices)
        provider.registerInstance(ArchitectureModelService.Key, new ArchitectureModelService(provider))
        return new RemoteOriginHarness(storage, new ModelPatchApplier(new ArchModelGateway(provider)))
    }

    public static Patch(): ModelPatch
    {
        return { ops: [
            { kind: PatchOpKind.CreateEntity, concept: RemoteOriginHarness.Concept, id: RemoteOriginHarness.Entity, homeUri: RemoteOriginHarness.ModelFile },
            { kind: PatchOpKind.SetField, id: RemoteOriginHarness.Entity, field: RemoteOriginHarness.Field, value: RemoteOriginHarness.Value },
        ] }
    }
}

describe('propose_model_patch on a non-local storage member', () => {
    it('applies createEntity + setField and persists through the IStorage', async () => {
        const h = await RemoteOriginHarness.Build()
        expect(isLocalFileAccess(h.Storage)).toBe(false)

        const result = await h.Applier.apply(RemoteOriginHarness.Root, RemoteOriginHarness.Patch())

        expect(result.problems).toEqual([])
        expect(result.outcome).toBe(ApplyOutcome.Applied)
        const written = await h.Storage.ReadText(RemoteOriginHarness.ModelFile)
        // The created entity is declared with its concept and the field value set on it.
        expect(written).toMatch(/Component\s+api\s*\{[^}]*Public API[^}]*\}/)
        expect(written).toContain(RemoteOriginHarness.Value)
        expect(written).toMatch(/Component\s+web\s*\{/)
    })
})
