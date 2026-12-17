"""Finish account changes with any global templates waiting for an administrator."""
from pathlib import Path

from sqlalchemy.orm import Session

from app.admin_access import user_effective_admin
from app.models import User
from app.precedent_bootstrap import sync_missing_global_precedents_from_seed


def commit_user_with_global_precedents(db: Session, user: User) -> None:
    created_paths: list[Path] = []
    try:
        db.flush()
        if user.is_active and user_effective_admin(user, db):
            sync_missing_global_precedents_from_seed(db, commit=False, created_paths=created_paths)
        db.commit()
    except Exception:
        db.rollback()
        # UUID paths belong only to this attempt, including a partially copied file.
        for path in created_paths:
            path.unlink(missing_ok=True)
        raise
