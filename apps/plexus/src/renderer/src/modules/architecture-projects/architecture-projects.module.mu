// architecture-projects.module.mu - the Architecture Projects module.
//
// A ShellModule with NO nav Capability (like code-editor/problems/agent-chat): it
// carries the model-patch applier + a board-toolbar command. The `architecture`
// project TYPE itself (ArchitectureProjectFactory) now lives in TODL's
// project-system module (TodlProjectSystemModule); this module keeps only its shell
// contributions. Its
// `.todl` files are the architecture model; `.board` files inside are edited by
// the board module's generic BoardDocumentFactory (resolved by extension).

import ModelPatchApplier from "./services/model-patch-applier.js"
import ModelQueryService from "./services/model-query-service.js"
import ArchActionContributor from "./services/arch-action-contributor.js"

shell module ArchitectureProjectsModule [ Name = "Architecture Projects" ] {
    .services: {
        // Applies agent-proposed model patches to this project's ArchModel (Skills #4).
        ModelPatchApplier
        // Answers the agent `model` tool (read-only entity queries). Eagerly resolved in main.js.
        ModelQueryService
        ArchActionContributor
    }

    // "Edit Viewpoints…" on a .board row in an architecture project — the
    // INodeCommandContributor replacement on the B+C1 command seam. ArchActionContributor
    // resolves the Id to the shared viewpoints editor; arch-project + .board gating
    // rides the resolved command's CanExecute.
    Hierarchy {
        Contributor [ Under = "board", Use = ArchActionContributor, Order = 100 ] {
            CommandDefinition
                [ Id      = "arch.editViewpoints.node",
                  Title   = "Edit Viewpoints…",
                  Context = "board" ]
        }
    }

    // Board-toolbar command: edit the board's governing viewpoints. Rides the
    // BoardEditingContext (shown while any board is active); its handler
    // (ArchEditViewpointsCommand, via the board command-extension seam) enables
    // it only for an arch-bound board and greys it out otherwise. Order 400
    // places it after the framework board commands.
    .commands: {
        CommandDefinition
            [ Id      = "arch.editViewpoints",
              Title   = "Edit Viewpoints",
              Icon    = @MetaModels,
              Context = BoardEditingContext,
              Group   = "arch",
              Order   = 400 ]
    }
}
