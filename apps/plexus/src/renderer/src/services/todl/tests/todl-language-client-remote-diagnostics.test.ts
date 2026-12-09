import { test, expect } from 'vitest'
import { TodlLanguageClient } from '../todl-language-client.js'
import { FakeServiceHarness, FakeLanguageService } from './fake-language-service.js'
import { RemoteDiagnosticsFeed } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-seams/remote/remote-diagnostics-feed.js'
import { SolutionOriginRegistry } from '@pragmatic-tech-ai/plexus-core/renderer/modules/solution-explorer'
import { FakeStorage } from '@pragmatic-tech-ai/todl-runtime'

// FOLLOWUP 1: for a remote-origin solution the dev environment is authoritative and the pushed
// 'todl-remote' feed owns diagnostics. The local client's 'todl' publish must be suppressed so the
// dock never shows the same problem twice (local pull + remote push read the same remote service).

test('remote-origin solution: the local client does NOT publish todl diagnostics (todl-remote owns them)', async () =>
{
  const service = new FakeLanguageService()
  service.SetDiagnostics('proj/a.todl', [FakeLanguageService.Diag('boom')])
  const storage = new FakeStorage('proj')
  await storage.WriteText('a.todl', 'aaa')
  const { provider, diagnostics } = FakeServiceHarness.Provider(service, { remoteOrigin: true })
  const client = new TodlLanguageClient(provider)
  await client.AttachProject('C:\\proj', 'Proj', storage)

  // The local 'todl' slice is suppressed: no diagnostics landed from the local client.
  expect(diagnostics.ForUri('a.todl')).toHaveLength(0)
  expect(diagnostics.All.ToArray()).toHaveLength(0)

  // The remote feed's 'todl-remote' diagnostics are then the only ones in the store for that file.
  diagnostics.Publish(RemoteDiagnosticsFeed.Owner, 'C:\\proj', [{
    owner: RemoteDiagnosticsFeed.Owner, projectId: 'C:\\proj', projectName: 'Proj', uri: 'a.todl',
    message: 'boom', severity: 1, span: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 },
  }])
  const forFile = diagnostics.ForUri('a.todl')
  expect(forFile).toHaveLength(1)
  expect(forFile[0]!.owner).toBe(RemoteDiagnosticsFeed.Owner)
})

test('a todl slice published while local-origin is cleared once the solution becomes remote-origin', async () =>
{
  const service = new FakeLanguageService()
  service.SetDiagnostics('proj/a.todl', [FakeLanguageService.Diag('boom')])
  const storage = new FakeStorage('proj')
  await storage.WriteText('a.todl', 'aaa')
  // A registry whose origin resolution we flip: local first (no origin), then remote.
  let remote = false
  const registry = { Get: (): object | undefined => (remote ? {} : undefined) } as unknown as SolutionOriginRegistry
  const { provider, diagnostics } = FakeServiceHarness.Provider(service)
  provider.registerInstance(SolutionOriginRegistry.Key, registry)
  const client = new TodlLanguageClient(provider)

  // Local-origin: the client publishes a 'todl' slice for the project (the pre-origin / pre-switch state).
  await client.AttachProject('C:\\proj', 'Proj', storage)
  expect(diagnostics.ForUri('a.todl').filter((d) => d.owner === 'todl')).toHaveLength(1)

  // The solution becomes remote-origin; a re-pull must clear that stale 'todl' slice, not leave it beside the feed.
  remote = true
  await client.ResyncProject('C:\\proj', storage)
  expect(diagnostics.ForUri('a.todl').filter((d) => d.owner === 'todl')).toHaveLength(0)
  expect(diagnostics.All.ToArray().filter((d) => d.owner === 'todl')).toHaveLength(0)
})

test('local-origin solution: the local client still publishes todl diagnostics as before', async () =>
{
  const service = new FakeLanguageService()
  service.SetDiagnostics('proj/a.todl', [FakeLanguageService.Diag('boom')])
  const storage = new FakeStorage('proj')
  await storage.WriteText('a.todl', 'aaa')
  const { provider, diagnostics } = FakeServiceHarness.Provider(service)
  const client = new TodlLanguageClient(provider)
  await client.AttachProject('C:\\proj', 'Proj', storage)

  const forFile = diagnostics.ForUri('a.todl')
  expect(forFile).toHaveLength(1)
  expect(forFile[0]!.owner).toBe('todl')
})
