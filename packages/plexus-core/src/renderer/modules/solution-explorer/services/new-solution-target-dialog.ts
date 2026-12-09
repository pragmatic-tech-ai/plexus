import type { DialogService } from '@pragmatic-tech-ai/mural/framework'
import type { IAccountService } from '../../account/account-service.js'
import {
    TargetKind, type AccountTargets, type EnvironmentTarget, type TargetChoice,
} from '../../../../shared/account-api.js'
import { TargetDialog, type EnvironmentChoice } from './target-dialog.js'

// "New solution in dev environment": one of the account's Development environments, nothing else --
// the new solution's name is asked for separately afterwards. ConfirmCommand can execute once
// signed in with a running environment chosen (TargetDialog.IsReady).
export class NewSolutionTargetDialog extends TargetDialog
{
    private static readonly DialogTitle = 'New solution in dev environment'
    private static readonly SignIn = 'Sign in to create a solution in a dev environment.'
    private static readonly NoEnvironments = 'Your account has no development environments to create a solution in.'

    public constructor(account: IAccountService, dialogs: DialogService)
    {
        super(account, dialogs)
    }

    protected get Title(): string { return NewSolutionTargetDialog.DialogTitle }
    protected get Kind(): TargetKind { return TargetKind.Develop }
    protected get SignInSentence(): string { return NewSolutionTargetDialog.SignIn }
    protected get NoEnvironmentsSentence(): string { return NewSolutionTargetDialog.NoEnvironments }

    // The develop list when the console supplies one; else the Development environments it lists for contributing.
    protected TargetsFor(targets: AccountTargets): readonly EnvironmentTarget[]
    {
        return targets.Develop ?? targets.Contribute
    }

    protected ChoiceFor(environment: EnvironmentChoice): TargetChoice | undefined
    {
        return { Environment: environment.Name, Source: environment.Ref.Source }
    }
}

export default NewSolutionTargetDialog
