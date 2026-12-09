import { MetaData, MuralBase, RelayCommand, type ICommand } from '@pragmatic-tech-ai/mural/runtime'
import { ConfirmActionDecision } from '../../../../../shared/agent-api.js'

export interface ConfirmActionArgs
{
    id: string
    title: string
    detail?: string
    consequence?: string
}

// Reusable heavy-confirmation card (mirrors ModelPatchCard). The caller supplies the
// display text; Accept / Reject report the decision once (idempotent). Accept leaves the
// card pending until the handler runs the action and calls ShowResult; Reject closes it
// out immediately. Every view-bound property is a registered DP.
export class ConfirmActionCard extends MuralBase
{
    private static readonly TitleName       = 'Title'
    private static readonly DetailName      = 'Detail'
    private static readonly ConsequenceName = 'Consequence'
    private static readonly IsPendingName   = 'IsPending'
    private static readonly IsDoneName      = 'IsDone'
    private static readonly IsRejectedName  = 'IsRejected'
    private static readonly ResultTextName  = 'ResultText'
    private static readonly AcceptCommandName = 'AcceptCommand'
    private static readonly RejectCommandName = 'RejectCommand'

    public static readonly TitleKey         = MuralBase.RegisterProperty<string>(ConfirmActionCard, ConfirmActionCard.TitleName, '', MetaData.None)
    public static readonly DetailKey        = MuralBase.RegisterProperty<string>(ConfirmActionCard, ConfirmActionCard.DetailName, '', MetaData.None)
    public static readonly ConsequenceKey   = MuralBase.RegisterProperty<string>(ConfirmActionCard, ConfirmActionCard.ConsequenceName, '', MetaData.None)
    public static readonly IsPendingKey     = MuralBase.RegisterProperty<boolean>(ConfirmActionCard, ConfirmActionCard.IsPendingName, true, MetaData.None)
    public static readonly IsDoneKey        = MuralBase.RegisterProperty<boolean>(ConfirmActionCard, ConfirmActionCard.IsDoneName, false, MetaData.None)
    public static readonly IsRejectedKey    = MuralBase.RegisterProperty<boolean>(ConfirmActionCard, ConfirmActionCard.IsRejectedName, false, MetaData.None)
    public static readonly ResultTextKey    = MuralBase.RegisterProperty<string>(ConfirmActionCard, ConfirmActionCard.ResultTextName, '', MetaData.None)
    public static readonly AcceptCommandKey = MuralBase.RegisterProperty<ICommand>(ConfirmActionCard, ConfirmActionCard.AcceptCommandName, undefined as unknown as ICommand, MetaData.None)
    public static readonly RejectCommandKey = MuralBase.RegisterProperty<ICommand>(ConfirmActionCard, ConfirmActionCard.RejectCommandName, undefined as unknown as ICommand, MetaData.None)

    public readonly Id: string
    private readonly onDecision: (decision: ConfirmActionDecision) => void | Promise<void>
    private settled = false

    constructor(args: ConfirmActionArgs, onDecision: (decision: ConfirmActionDecision) => void | Promise<void>)
    {
        super()
        this.Id = args.id
        this.onDecision = onDecision
        this.set_property_value(ConfirmActionCard.TitleKey, args.title)
        this.set_property_value(ConfirmActionCard.DetailKey, args.detail ?? '')
        this.set_property_value(ConfirmActionCard.ConsequenceKey, args.consequence ?? '')
        this.set_property_value(ConfirmActionCard.AcceptCommandKey, new RelayCommand(() => { this.Accept() }))
        this.set_property_value(ConfirmActionCard.RejectCommandKey, new RelayCommand(() => { this.Reject() }))
    }

    public get Title(): string { return this.get_property_value(ConfirmActionCard.TitleKey) }
    public get Detail(): string { return this.get_property_value(ConfirmActionCard.DetailKey) }
    public get Consequence(): string { return this.get_property_value(ConfirmActionCard.ConsequenceKey) }
    public get IsPending(): boolean { return this.get_property_value(ConfirmActionCard.IsPendingKey) }
    public get IsDone(): boolean { return this.get_property_value(ConfirmActionCard.IsDoneKey) }
    public get IsRejected(): boolean { return this.get_property_value(ConfirmActionCard.IsRejectedKey) }
    public get ResultText(): string { return this.get_property_value(ConfirmActionCard.ResultTextKey) }
    public get AcceptCommand(): ICommand { return this.get_property_value(ConfirmActionCard.AcceptCommandKey) }
    public get RejectCommand(): ICommand { return this.get_property_value(ConfirmActionCard.RejectCommandKey) }

    // The handler calls this after the accepted action ran.
    public ShowResult(text: string): void
    {
        this.set_property_value(ConfirmActionCard.ResultTextKey, text)
        this.set_property_value(ConfirmActionCard.IsDoneKey, true)
        this.set_property_value(ConfirmActionCard.IsPendingKey, false)
    }

    public ShowRejected(): void
    {
        this.set_property_value(ConfirmActionCard.IsRejectedKey, true)
        this.set_property_value(ConfirmActionCard.IsPendingKey, false)
    }

    private Accept(): void
    {
        if (this.settled) return
        this.settled = true
        void this.onDecision(ConfirmActionDecision.Accept)
    }

    private Reject(): void
    {
        if (this.settled) return
        this.settled = true
        this.ShowRejected()
        void this.onDecision(ConfirmActionDecision.Reject)
    }
}
