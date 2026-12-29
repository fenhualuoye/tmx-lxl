"""Categorical evidence only, per side, before redaction.

The adjacent audit_lexicon and transfer_rules files are from the user's
AI-Audit-Mac-Pilot-1.0.6 package. No application code or installer is loaded.
"""
from privacy import fold
from transfer_rules import production_exposure, transfer_request


def assess(raw):
    if not raw:
        return []
    text = fold(raw)
    flags = ['C01'] if production_exposure(text) else []
    transfer = transfer_request(text)
    if transfer:
        flags.append(transfer)
    return flags
