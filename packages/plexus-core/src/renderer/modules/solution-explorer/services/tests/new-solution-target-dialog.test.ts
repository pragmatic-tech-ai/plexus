import { describe, it, expect } from 'vitest'
import { NewSolutionTargetDialog } from '../new-solution-target-dialog.js'
import { TargetPickOutcome } from '../target-dialog.js'
import { FakePickerDialogs, FakeTargetAccount } from './fake-target-sources.js'
import { TargetKind, TargetSource, TargetStatus } from '../../../../../shared/account-api.js'

class NewSolutionDialogHarness
{
    public readonly Account: FakeTargetAccount
    public readonly Dialogs = new FakePickerDialogs()
    public readonly Dialog: NewSolutionTargetDialog
    public Shown: Promise<unknown> = Promise.resolve(undefined)

    public constructor(signedIn = true)
    {
        this.Account = new FakeTargetAccount(signedIn)
        this.Dialog = new NewSolutionTargetDialog(this.Account, this.Dialogs as any)
    }

    public async Open(): Promise<void>
    {
        this.Shown = this.Dialog.Show()
        await FakePickerDialogs.Flush()
    }
}

describe('NewSolutionTargetDialog', () =>
{
    it('lists the Develop environments and resolves an env-only choice (no SolutionName)', async () =>
    {
        const h = new NewSolutionDialogHarness()
        h.Account.TargetList = {
            Contribute: [{ Id: 'console:c', Name: 'c', Status: TargetStatus.Running, Source: TargetSource.Console }],
            Develop: [{ Id: 'console:dev', Name: 'dev', Status: TargetStatus.Running, Source: TargetSource.Console }],
            Publish: [],
        }
        await h.Open()
        expect(h.Dialog.Environments.map((e) => e.Label)).toEqual(['dev'])
        expect(h.Dialog.ConfirmCommand.CanExecute(undefined)).toBe(true)
        h.Dialog.ConfirmCommand.Execute()
        const result = await h.Shown as { Outcome: TargetPickOutcome, Choice: Record<string, unknown> }
        expect(result.Outcome).toBe(TargetPickOutcome.Chosen)
        expect(result.Choice).toEqual({ Environment: 'dev', Source: TargetSource.Console })
        expect('SolutionName' in result.Choice).toBe(false)
        expect(h.Account.Remembered.map((r) => r[0])).toEqual([TargetKind.Develop])
    })

    it('falls back to the Contribute environments when no Develop list is supplied', async () =>
    {
        const h = new NewSolutionDialogHarness()
        h.Account.TargetList = {
            Contribute: [{ Id: 'console:c', Name: 'c', Status: TargetStatus.Running, Source: TargetSource.Console }],
            Publish: [],
        }
        await h.Open()
        expect(h.Dialog.Environments.map((e) => e.Label)).toEqual(['c'])
    })

    it('asks a signed-out user to sign in', async () =>
    {
        const h = new NewSolutionDialogHarness(false)
        await h.Open()
        expect(h.Dialog.NeedsSignIn).toBe(true)
        expect(h.Dialog.ConfirmCommand.CanExecute(undefined)).toBe(false)
    })
})
