import { describe, it, expect } from 'vitest'
import type { ICommand } from '@pragmatic-tech-ai/mural/runtime'
import { ConfirmActionCard } from '../confirm-action-card.js'
import { ConfirmActionDecision } from '../../../../../../shared/agent-api.js'

describe('ConfirmActionCard', () => {
    it('AcceptCommand invokes onDecision(Accept) once and stays pending until ShowResult', () => {
        const calls: ConfirmActionDecision[] = []
        const card = new ConfirmActionCard({ id: 'c1', title: 'T', detail: 'D', consequence: 'C' }, (d) => { calls.push(d) })
        expect(card.Title).toBe('T'); expect(card.Detail).toBe('D'); expect(card.Consequence).toBe('C')
        const accept = card.get_property_value(ConfirmActionCard.AcceptCommandKey) as ICommand
        accept.execute(undefined); accept.execute(undefined)
        expect(calls).toEqual([ConfirmActionDecision.Accept])
        expect(card.get_property_value(ConfirmActionCard.IsPendingKey)).toBe(true)
        card.ShowResult('done')
        expect(card.get_property_value(ConfirmActionCard.IsDoneKey)).toBe(true)
        expect(card.get_property_value(ConfirmActionCard.IsPendingKey)).toBe(false)
        expect(card.ResultText).toBe('done')
    })

    it('RejectCommand invokes onDecision(Reject), flips IsRejected, and is idempotent', () => {
        const calls: ConfirmActionDecision[] = []
        const card = new ConfirmActionCard({ id: 'c2', title: 'T' }, (d) => { calls.push(d) })
        const reject = card.get_property_value(ConfirmActionCard.RejectCommandKey) as ICommand
        reject.execute(undefined); reject.execute(undefined)
        expect(calls).toEqual([ConfirmActionDecision.Reject])
        expect(card.IsRejected).toBe(true); expect(card.IsPending).toBe(false)
    })

    it('ShowRejected flips to rejected', () => {
        const card = new ConfirmActionCard({ id: 'c3', title: 'T' }, () => {})
        card.ShowRejected()
        expect(card.IsRejected).toBe(true); expect(card.IsPending).toBe(false)
    })
})
