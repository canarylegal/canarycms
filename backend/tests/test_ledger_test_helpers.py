"""Ledger fixtures must survive UUIDs sharing the same short prefix."""

import uuid

from tests import ledger_test_helpers as helpers


def test_case_numbers_do_not_collide_when_uuid_prefixes_match(monkeypatch):
    db = helpers.ledger_test_session()
    engine = db.get_bind()
    try:
        actor = helpers.add_user(db)
        ids = iter(
            uuid.UUID(f"deb93700-0000-4000-8000-{number:012d}")
            for number in range(1, 5)
        )
        monkeypatch.setattr(helpers.uuid, "uuid4", lambda: next(ids))

        first = helpers.add_case(db, fee_earner_user_id=actor.id)
        second = helpers.add_case(db, fee_earner_user_id=actor.id)

        assert first.id.hex[:6] == second.id.hex[:6]
        assert first.case_number != second.case_number
        assert db.query(helpers.Case).count() == 2
    finally:
        db.close()
        engine.dispose()
