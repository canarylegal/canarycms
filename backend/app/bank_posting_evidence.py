"""Capture bank evidence in the existing posting transaction, once per client leg."""
from fastapi import HTTPException


def capture_bank_evidence(leg, at):
    classification = leg.accounting_classification
    if classification is None:
        return  # Historic or ambiguous: review explicitly, never infer on approval.
    if leg.bank_evidence_at is not None:
        raise HTTPException(409, 'Bank evidence has already been recorded')
    leg.bank_evidence_account_id = leg.firm_bank_account_id
    leg.bank_evidence_amount_pence = (0 if classification == 'internal' else
        leg.amount_pence if leg.direction == 'credit' else -leg.amount_pence)
    leg.bank_evidence_at = leg.transaction_at or at
