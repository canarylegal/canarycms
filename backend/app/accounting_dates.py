"""Calendar cutoffs for the firm’s UK accounting workflow."""
from datetime import datetime
from zoneinfo import ZoneInfo


def accounting_today():
    return datetime.now(ZoneInfo('Europe/London')).date()
