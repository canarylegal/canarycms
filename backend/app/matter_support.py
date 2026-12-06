"""Default fee-earner teams, and the support staff stored on a matter."""

from __future__ import annotations

import uuid

from fastapi import HTTPException, status
from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from app.audit import log_event
from app.models import Case, CaseAccessMode, CaseAccessRule, CaseLockMode, CaseSupportMember, User, UserTeamMember
from app.permission_checks import user_may_be_fee_earner

TEAM_MEMBER_LIMIT = 5
CASE_SUPPORT_LIMIT = 5


def _clean_member_ids(
    db: Session,
    member_ids: list[uuid.UUID],
    *,
    exclude: uuid.UUID | None,
    strict: bool,
) -> list[uuid.UUID]:
    cleaned: list[uuid.UUID] = []
    seen: set[uuid.UUID] = set()
    for raw in member_ids:
        if raw in seen or raw == exclude:
            continue
        seen.add(raw)
        user = db.get(User, raw)
        if user is None or not user.is_active:
            if strict:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Support members must be active staff.",
                )
            continue
        cleaned.append(raw)
    return cleaned


def _cap_members(cleaned: list[uuid.UUID], limit: int, message: str, *, strict: bool) -> list[uuid.UUID]:
    if len(cleaned) <= limit:
        return cleaned
    if not strict:
        return cleaned[:limit]
    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=message)


def team_member_ids(db: Session, owner_user_id: uuid.UUID) -> list[uuid.UUID]:
    rows = db.execute(
        select(User.id)
        .join(UserTeamMember, UserTeamMember.member_user_id == User.id)
        .where(UserTeamMember.owner_user_id == owner_user_id, User.is_active.is_(True))
        .order_by(UserTeamMember.position.asc(), User.id.asc())
    ).scalars().all()
    return [row for row in rows if row != owner_user_id]


def replace_user_team(db: Session, owner: User, member_ids: list[uuid.UUID]) -> list[uuid.UUID]:
    if not user_may_be_fee_earner(owner, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Fee earner permission is required to configure a team.",
        )
    cleaned = _cap_members(
        _clean_member_ids(db, member_ids, exclude=owner.id, strict=True),
        TEAM_MEMBER_LIMIT,
        f"A team can have at most {TEAM_MEMBER_LIMIT} people.",
        strict=True,
    )
    db.execute(delete(UserTeamMember).where(UserTeamMember.owner_user_id == owner.id))
    for index, member_id in enumerate(cleaned, start=1):
        db.add(UserTeamMember(owner_user_id=owner.id, member_user_id=member_id, position=index))
    db.flush()
    return team_member_ids(db, owner.id)


def support_ids_by_case(db: Session, case_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[uuid.UUID]]:
    out: dict[uuid.UUID, list[uuid.UUID]] = {case_id: [] for case_id in case_ids}
    if not case_ids:
        return out
    rows = db.execute(
        select(CaseSupportMember.case_id, User.id)
        .join(User, User.id == CaseSupportMember.user_id)
        .where(CaseSupportMember.case_id.in_(case_ids))
        .order_by(CaseSupportMember.position.asc(), User.id.asc())
    ).all()
    for case_id, user_id in rows:
        out.setdefault(case_id, []).append(user_id)
    return out


def replace_case_support(
    db: Session,
    case: Case,
    member_ids: list[uuid.UUID],
    *,
    strict: bool,
) -> list[uuid.UUID]:
    cleaned = _cap_members(
        _clean_member_ids(db, member_ids, exclude=case.fee_earner_user_id, strict=strict),
        CASE_SUPPORT_LIMIT,
        f"A matter can have at most {CASE_SUPPORT_LIMIT} support members.",
        strict=strict,
    )
    db.execute(delete(CaseSupportMember).where(CaseSupportMember.case_id == case.id))
    for index, member_id in enumerate(cleaned, start=1):
        db.add(CaseSupportMember(case_id=case.id, user_id=member_id, position=index))
    db.flush()
    return support_ids_by_case(db, [case.id]).get(case.id, [])


def drop_fee_earner_from_support(db: Session, case: Case) -> None:
    """A person cannot be both fee earner and support. Everyone else stays, in the same order."""
    db.execute(
        delete(CaseSupportMember).where(
            CaseSupportMember.case_id == case.id,
            CaseSupportMember.user_id == case.fee_earner_user_id,
        )
    )
    db.flush()
    rows = db.scalars(
        select(CaseSupportMember)
        .where(CaseSupportMember.case_id == case.id)
        .order_by(CaseSupportMember.position.asc())
    ).all()
    for index, row in enumerate(rows, start=1):
        row.position = index


def user_on_matter_clause(user_id: uuid.UUID):
    """Matters where this person is the fee earner or a support member."""
    support_cases = select(CaseSupportMember.case_id).where(CaseSupportMember.user_id == user_id)
    return or_(Case.fee_earner_user_id == user_id, Case.id.in_(support_cases))


def matter_ids_for_user(db: Session, user_id: uuid.UUID) -> set[uuid.UUID]:
    fee = db.scalars(select(Case.id).where(Case.fee_earner_user_id == user_id)).all()
    support = db.scalars(select(CaseSupportMember.case_id).where(CaseSupportMember.user_id == user_id)).all()
    return set(fee) | set(support)


def case_support_users(db: Session, case_id: uuid.UUID) -> list[User]:
    """Support staff on the matter, in the order they were added. Not the fee earner's saved team."""
    rows = db.execute(
        select(User)
        .join(CaseSupportMember, CaseSupportMember.user_id == User.id)
        .where(CaseSupportMember.case_id == case_id)
        .order_by(CaseSupportMember.position.asc(), User.id.asc())
    ).scalars().all()
    return list(rows)[:CASE_SUPPORT_LIMIT]


def include_support_on_whitelist(
    db: Session,
    case: Case,
    user_ids: list[uuid.UUID],
    *,
    actor_user_id: uuid.UUID,
) -> None:
    """Add these support staff to a whitelist. A blacklist file is left unchanged."""
    if case.lock_mode != CaseLockMode.allow_list or not user_ids:
        return
    wanted = [user_id for user_id in dict.fromkeys(user_ids) if user_id != case.fee_earner_user_id]
    if not wanted:
        return
    existing = set(
        db.scalars(
            select(CaseAccessRule.user_id).where(
                CaseAccessRule.case_id == case.id,
                CaseAccessRule.user_id.in_(wanted),
            )
        ).all()
    )
    for user_id in wanted:
        if user_id in existing:
            continue
        rule = CaseAccessRule(case_id=case.id, user_id=user_id, mode=CaseAccessMode.allow)
        db.add(rule)
        db.flush()
        log_event(
            db,
            actor_user_id=actor_user_id,
            action="case.access.upsert",
            entity_type="case_access_rule",
            entity_id=str(rule.id),
            meta={
                "case_id": str(case.id),
                "user_id": str(user_id),
                "mode": CaseAccessMode.allow.value,
                "source": "support",
            },
        )


def apply_case_support_on_create(db: Session, case: Case, requested: list[uuid.UUID] | None) -> None:
    if requested is None:
        replace_case_support(db, case, team_member_ids(db, case.fee_earner_user_id), strict=False)
    else:
        replace_case_support(db, case, requested, strict=True)
