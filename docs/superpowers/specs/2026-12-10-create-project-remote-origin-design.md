# Create a project into a dev-environment solution (design)

Status: design, 2026-12-10. **Needs owner approval before building** (HARD GATE). This is a
cross-layer change spanning the **todl engine** (editable at `D:\architecture-agent\todl`,
0.66.6, co-released) and **Plexus** (`packages/plexus-core` + `apps/plexus`).

**Spec context:** continues the Plexus MCP "uniform solutions" program
(`docs/superpowers/specs/2026-12-09-mcp-solution-services-design.md`). The agent is meant to
manipulate solutions uniformly regardless of origin; creating a project is the one remaining
lifecycle action that only works locally.

## 1. Problem (verified, not theorized)

`plexus_create_project` (and the New Project form it drives) can only create a project on the
**local filesystem**. Creating one inside a solution opened from a dev environment is broken
at the **todl engine** level. A faithful in-memory routing probe against the real
`SolutionManagerService` + `ProjectLifecycle`
(`todl/…/engine/tests/remote-member-routing.probe.test.ts`) showed three defects:

1. **`SolutionManagerService.joinPosix` collapses the scheme.** It splits on runs of slashes,
   so `dev-environment://env/Sol` + `rel` → `dev-environment:/env/Sol/rel` (one slash). That
   fails `DevEnvironmentLocation.Is`, so the member routes to **local** storage. (Breaks
   opening *existing* nested remote members too.)
2. **`RemoteFileStorage` ignores its root.** Every verb forwards the path verbatim to the
   solution-scoped session. So a member storage "rooted" at the member's subpath actually
   reads/writes at the **solution root** — `ProjectLifecycle.CreateProject` wrote the new
   project's `project.plexus`/`model.todl` to the solution root, not under `newproj/`.
3. **`memberPathFor`/`memberStorageFor` assume a path-style root.** A remote solution's
   `Storage.Root` is a bare label (`orders`), so a member resolves to a phantom local path
   like `orders/dev-environment:/env/Sol/newproj`.

Net: `CreateProject` returns `created: true` while the data is misplaced and the member is
bound to a dead store — a silent corruption.

## 2. The correct model (from the wire contract)

The develop session is **solution-scoped**: `SelectAuthoring({ SolutionId })` selects the
solution, then every `StorageProtocol` op carries a flat `{ Path }` the server resolves
**relative to that solution's root**. Members are server-identified by `{ id, type }`, not
filesystem paths. Therefore:

- The **solution** storage sends solution-root-relative paths (`orders.pksln`, `app/model.todl`)
  — root is a scope label, not a path prefix. Current `RemoteFileStorage` verbatim-forwarding
  is correct here.
- A **member** at solution-relative path `app` must send `app/<file>` — i.e. its storage is
  the solution storage **scoped by the member's relative subpath**, NOT a freshly-built
  storage from an absolute URI.

Locally the two coincide because member paths are absolute (`CreateStorage(joinPosix(root,
rel))` just works). Remotely they diverge, which is why the string-join approach breaks.

## 3. Goals / non-goals / anti-goals

**Goals**
1. Creating a project into the active solution works **identically whether the solution is
   local or dev-environment origin** — the project lands under the solution as a new member,
   its files in the right place, the member resolves, and (for a titled solution) the manifest
   records it.
2. Opening an **existing** remote solution's nested members resolves against the environment
   (fixes defect #1, which is independent of create).
3. The New Project form and `plexus_create_project` are **origin-aware**: for a remote active
   solution they create into it without asking for a local folder.

**Non-goals**
- Changing the relay/server or adding a remote "add-member" RPC (none needed — the existing
  storage + solution protocols suffice once the client paths are correct).
- The coordinator minting its own develop credential (separate design,
  `dev-kit/…/2026-12-10-coordinator-develop-session-design.md`).
- Multi-active-solution or cross-solution create (unchanged: single active solution).

**Anti-goals**
- A scheme-aware hack in a generic path joiner that leaves member storage still root-ignoring.
- A Plexus-only workaround that re-expands the collapsed URI — it would paper over #1 while
  #2/#3 still misplace data.

## 4. Approaches (engine member-storage model)

**A. Scoped sub-storage (recommended).** Introduce a storage-scoping primitive — a member's
storage is the **solution storage viewed under the member's relative subpath** (prefix applied
to every path). Build member storage this way in `OpenSolution`/`OpenProject`/`memberStorageFor`
for both origins: local solution storage scoped by `api` = the local join; remote solution
storage scoped by `app` = a `RemoteFileStorage` that **applies** an `app/` prefix over the same
session. Member paths stay **relative**; no URI string-joining; `joinPosix`'s scheme bug stops
mattering for members. Fixes #1/#2/#3 at the root and unifies local+remote.
*Cost:* a scoping seam in `todl-runtime`/`IStorage` (or a `RemoteFileStorage` sub-root that is
actually applied), and reworking member-storage construction in the engine. Cleanest; largest.

**B. Targeted patches.** Fix `joinPosix` to preserve a `scheme://`, and special-case
`RemoteFileStorage` to apply a member subpath while ignoring the solution-scope segment.
*Rejected:* `RootOf` conflates solution name + member subpath, so "which part is scope vs
prefix" is leaky and fragile; still two notions of member path.

**C. Plexus-only compensation.** A smarter `StorageService`/`RemoteFileStorage` that detects
the collapsed form and the member subpath. *Rejected:* can't cleanly reach the engine's
`memberPathFor` fallback (#3); encodes engine bugs into Plexus.

**Chosen: A.** It is the only one that matches the solution-scoped wire model and fixes all
three defects without leaving a second member-path notion.

## 5. Layer responsibilities (under A)

- **todl-runtime / todl engine:** a storage-scoping seam; `RemoteFileStorage`'s member sub-root
  applied (Plexus owns `RemoteFileStorage`, so that piece is Plexus); engine builds member
  storage via the scoped view; `memberPathFor` keeps members **relative** for a scoped origin;
  `CreateProject` creates the member folder + files through the member's scoped storage and
  registers a relative member path. Persisting the manifest for a titled remote solution uses
  the solution's remote storage (`Save()` after create — the create flow must trigger it so the
  member survives reopen).
- **plexus-core (`ProjectCommandsService` / `NewProjectDialogModel`):** the New Project form is
  origin-aware — for a remote active solution (via `SolutionOriginRegistry`) it drops the local
  folder browse and targets the solution as the parent; `ValidateNewProject` checks existence
  via scheme-routed `CreateStorage`, not `StorageService.DefaultBackendId`.
- **apps/plexus (`plexus-mcp-server` + the create card/flow):** `create_project` prefill/flow
  carries origin so the agent creates into the active remote solution without a local path.

## 6. Risks / open questions (for the plan)

- **todl release coupling.** The engine fix means a todl version bump consumed by Plexus; both
  are in-workspace and co-released, so this is the right place to fix it (vs a Plexus
  workaround). Confirm the release/bump mechanics in the plan.
- **Existing-member fix is higher-value than create.** Defect #1 means nested remote members
  may already open wrong today; the plan should fix + regression-test that first, then create.
- **The probe test** (`remote-member-routing.probe.test.ts`, currently asserting the broken
  behavior) gets inverted into the regression test for the fixed behavior.
- **Manifest persistence timing** for a remote titled solution (auto-Save on create vs explicit)
  — settle in the plan.
- **Scoping seam location** given the layering rule (a storage-scoping view must not add an
  upward dependency; it belongs in todl-runtime or the storage layer).

## 7. What's left to the builder

Exact scoping-seam signature; `memberPathFor`/`memberStorageFor`/`OpenSolution` reshape;
`RemoteFileStorage` sub-root application; the form's origin-aware field model; the create flow's
origin plumbing; manifest-save timing; TDD per repo norm (todl `node:test`; Plexus vitest,
main + renderer), with the probe test inverted. Each layer independently testable.
