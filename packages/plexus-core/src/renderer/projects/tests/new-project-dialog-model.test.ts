import { describe, expect, it } from 'vitest'
import type { FileSystemService } from '../../modules/storage/index.js'
import { NewProjectDialogModel, ProjectTypeChoice, type NewProjectResult } from '../new-project-dialog-model.js'

describe('NewProjectDialogModel solution target', () =>
{
    const Build = (solutionTarget?: string) =>
    {
        let result: NewProjectResult | undefined | 'uncalled' = 'uncalled'
        const fs = { OpenFolder: () => Promise.resolve('/picked') } as unknown as FileSystemService
        const vm = new NewProjectDialogModel(
            [new ProjectTypeChoice('architecture', 'Architecture', 'd')],
            fs,
            () => Promise.resolve(null),
            (r) => { result = r },
            [], [], solutionTarget,
        )
        return { vm, closed: () => result }
    }
    const Flush = () => new Promise((r) => setTimeout(r, 0))

    it('a solution-targeted form does not require a location to confirm', () =>
    {
        const { vm } = Build('MySolution')
        vm.Name = 'p'
        expect(vm.Location).toBe('')
        expect(vm.CanConfirm).toBe(true)
        expect(vm.TargetsActiveSolution).toBe(true)
        expect(vm.SolutionTargetName).toBe('MySolution')
    })

    it('a solution-targeted form produces a result with no local location', async () =>
    {
        const { vm, closed } = Build('MySolution')
        vm.Name = 'p'
        vm.ConfirmCommand.Execute(undefined)
        await Flush()
        const r = closed() as NewProjectResult
        expect(r.name).toBe('p')
        expect(r.location).toBe('')
    })

    it('browse is unavailable when targeting a solution', async () =>
    {
        const { vm } = Build('MySolution')
        expect(vm.ShowLocation).toBe(false)
        expect(vm.BrowseCommand.CanExecute(undefined)).toBe(false)
        vm.BrowseCommand.Execute(undefined)
        await Flush()
        expect(vm.Location).toBe('')
    })

    it('a normal (local) form still requires a location', () =>
    {
        const { vm } = Build()
        vm.Name = 'p'
        expect(vm.ShowLocation).toBe(true)
        expect(vm.CanConfirm).toBe(false)
        vm.Location = '/work'
        expect(vm.CanConfirm).toBe(true)
        expect(vm.BrowseCommand.CanExecute(undefined)).toBe(true)
    })
})
