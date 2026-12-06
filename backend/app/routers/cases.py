import hashlib
import json
import uuid
from typing import Literal
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status

_MISSING = object()
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.admin_access import user_effective_admin
from app.case_client_sync import sync_case_client_name
from app.matter_contact_constants import CLIENT_SLUG
from app.permission_checks import assert_may_be_fee_earner
from app.db import get_db
from app.deps import get_current_user, require_case_access
from app.models import (
    Case,
    CaseAccessMode,
    CaseAccessRule,
    CaseLockMode,
    CaseReferenceCounter,
    CaseSource,
    CaseStatus,
    Contact,
    MatterHeadType,
    MatterSubType,
    MatterSubTypeMenu,
    MatterSubTypeStandardTask,
    User,
)
from app.case_reference import display_case_number
from app.schemas import CaseContactCreateFromGlobal, CaseCreate, CaseOut, CaseUpdate, MatterSubTypeStandardTaskOut
from app.audit import log_event
from app.ledger_service import get_ledger
from app.list_search import reject_search_nul, search_cases
from app.routers.case_contacts import stage_contact_snapshot
from app.routers.case_property import stage_property_details


router = APIRouter(prefix="/cases", tags=["cases"])


def _resolve_case_source_id(
    db: Session,
    *,
    source_id: uuid.UUID | None,
    source_name: str | None,
) -> uuid.UUID | None:
    if source_id is not None:
        if db.get(CaseSource, source_id) is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Source not found.")
        return source_id
    if not source_name:
        return None
    name = source_name.strip()
    if not name:
        return None
    existing = db.execute(select(CaseSource).where(func.lower(CaseSource.name) == name.lower())).scalar_one_or_none()
    if existing:
        return existing.id
    max_order = db.scalar(select(func.coalesce(func.max(CaseSource.sort_order), -1))) or -1
    now = datetime.now(timezone.utc)
    row = CaseSource(
        id=uuid.uuid4(),
        name=name,
        sort_order=int(max_order) + 1,
        is_system=False,
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    db.flush()
    return row.id


def _require_active_fee_earner(db: Session, fee_earner_user_id: uuid.UUID) -> User:
    fe = db.get(User, fee_earner_user_id)
    if not fe or not fe.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Fee earner must be an active user.",
        )
    assert_may_be_fee_earner(fe, db)
    return fe


def _raise_if_hidden_matter_head_for_user(
    matter_sub_type_id: uuid.UUID | None,
    matter_head_type_id: uuid.UUID | None,
    user: User,
    db: Session,
) -> None:
    if user_effective_admin(user, db):
        return
    head_id: uuid.UUID | None = None
    if matter_sub_type_id:
        sub = db.get(MatterSubType, matter_sub_type_id)
        if sub:
            head_id = sub.head_type_id
    elif matter_head_type_id:
        head_id = matter_head_type_id
    if head_id is None:
        return
    head = db.get(MatterHeadType, head_id)
    if head and head.is_hidden:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This matter head type is hidden and cannot be assigned to a matter.",
        )


def _matter_names(
    matter_sub_type_id: uuid.UUID | None,
    matter_head_type_id: uuid.UUID | None,
    db: Session,
) -> tuple[str | None, str | None]:
    """Return (sub_type_name, head_type_name). Sub-type wins for head name when both are set."""
    if matter_sub_type_id:
        sub = db.get(MatterSubType, matter_sub_type_id)
        if not sub:
            return None, None
        head = db.get(MatterHeadType, sub.head_type_id)
        return sub.name, (head.name if head else None)
    if matter_head_type_id:
        head = db.get(MatterHeadType, matter_head_type_id)
        return None, (head.name if head else None)
    return None, None


def _case_dict(
    case: Case,
    sub_name: str | None,
    head_name: str | None,
    matter_menus: list[dict] | None = None,
    source_name: str | None = None,
    support_user_ids: list | None = None,
) -> dict:
    return {
        "id": case.id,
        "case_number": display_case_number(case.case_number, case.status),
        "client_name": case.client_name,
        "matter_description": case.title,
        "fee_earner_user_id": case.fee_earner_user_id,
        "status": case.status,
        "practice_area": case.practice_area,
        "matter_sub_type_id": case.matter_sub_type_id,
        "matter_head_type_id": case.matter_head_type_id,
        "matter_sub_type_name": sub_name,
        "matter_head_type_name": head_name,
        "matter_menus": matter_menus or [],
        "source_id": case.source_id,
        "source_name": source_name,
        "created_by": case.created_by,
        "is_locked": case.is_locked,
        "lock_mode": case.lock_mode,
        "portal_enabled": case.portal_enabled,
        "support_user_ids": support_user_ids or [],
        "created_at": case.created_at,
        "updated_at": case.updated_at,
    }


def _menus_for_sub_types(sub_ids: set[uuid.UUID], db: Session) -> dict[uuid.UUID, list[dict]]:
    if not sub_ids:
        return {}
    rows = (
        db.execute(
            select(MatterSubTypeMenu)
            .where(MatterSubTypeMenu.sub_type_id.in_(sub_ids))
            .order_by(MatterSubTypeMenu.sub_type_id, MatterSubTypeMenu.created_at)
        )
        .scalars()
        .all()
    )
    out: dict[uuid.UUID, list[dict]] = {}
    for m in rows:
        out.setdefault(m.sub_type_id, []).append({"id": m.id, "name": m.name})
    return out


def _case_out(case: Case, db: Session) -> CaseOut:
    sub_name, head_name = _matter_names(case.matter_sub_type_id, case.matter_head_type_id, db)
    # After detach, live FKs are null - fall back to persisted name snapshots.
    if head_name is None and case.matter_head_type_name:
        head_name = case.matter_head_type_name
    if sub_name is None and case.matter_sub_type_name:
        sub_name = case.matter_sub_type_name
    menus = (
        _menus_for_sub_types({case.matter_sub_type_id}, db).get(case.matter_sub_type_id, [])
        if case.matter_sub_type_id
        else []
    )
    source_name = None
    if case.source_id:
        src = db.get(CaseSource, case.source_id)
        source_name = src.name if src else None
    from app.matter_support import support_ids_by_case

    support_ids = support_ids_by_case(db, [case.id]).get(case.id, [])
    return CaseOut.model_validate(_case_dict(case, sub_name, head_name, menus, source_name, support_ids))


@router.post("", response_model=CaseOut, status_code=status.HTTP_201_CREATED)
def create_case(
    payload: CaseCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CaseOut:
    try:
        result = _stage_case_creation(payload, user, db)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def _lock_case_reference_counter(db: Session) -> CaseReferenceCounter:
    # The counter also serializes retries. Initialize it without committing mid-create.
    # SQLite's insert acquires its writer lock; PostgreSQL takes the counter row lock below.
    sqlite = db.get_bind().dialect.name == "sqlite"
    if sqlite or db.get(CaseReferenceCounter, 1) is None:
        insert = sqlite_insert if sqlite else pg_insert
        db.execute(insert(CaseReferenceCounter).values(id=1, next_value=1).on_conflict_do_nothing(index_elements=["id"]))
    return db.execute(
        select(CaseReferenceCounter)
        .where(CaseReferenceCounter.id == 1)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def _stage_case_creation(payload: CaseCreate, user: User, db: Session) -> CaseOut:
    counter = _lock_case_reference_counter(db)
    fingerprint = None
    if payload.creation_key is not None:
        encoded = json.dumps(payload.model_dump(mode="json", exclude={"creation_key"}, exclude_defaults=True), sort_keys=True)
        fingerprint = hashlib.sha256(encoded.encode()).hexdigest()
        existing = db.scalar(select(Case).where(Case.created_by == user.id, Case.creation_key == payload.creation_key))
        if existing is not None:
            if existing.creation_fingerprint != fingerprint:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This creation key was already used with different matter details.")
            return _case_out(require_case_access(existing.id, user, db), db)

    # Generate a 6-digit immutable reference only for a new matter.
    ref_num = counter.next_value
    counter.next_value = ref_num + 1
    case_number = f"{ref_num:06d}"

    sub = db.get(MatterSubType, payload.matter_sub_type_id)
    if not sub:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Matter sub-type not found")
    _raise_if_hidden_matter_head_for_user(sub.id, None, user, db)
    if payload.property_details is not None and not any(
        m["name"].strip().lower() == "property" for m in _menus_for_sub_types({sub.id}, db).get(sub.id, [])
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Property details are not available for this matter sub-type.")
    resolved_sub = sub.id
    resolved_head = sub.head_type_id
    _require_active_fee_earner(db, payload.fee_earner_user_id)
    resolved_source_id = _resolve_case_source_id(
        db,
        source_id=payload.source_id,
        source_name=payload.source_name,
    )

    from app.portal_case import firm_client_portal_enabled

    portal_on = bool(payload.portal_enabled) and firm_client_portal_enabled(db)
    case = Case(
        case_number=case_number,
        client_name=None,
        title=payload.matter_description,
        status=payload.status,
        practice_area=payload.practice_area,
        matter_sub_type_id=resolved_sub,
        matter_head_type_id=resolved_head,
        fee_earner_user_id=payload.fee_earner_user_id,
        source_id=resolved_source_id,
        created_by=user.id,
        creation_key=payload.creation_key,
        creation_fingerprint=fingerprint,
        is_locked=False,
        lock_mode=CaseLockMode.open_by_default,
        portal_enabled=portal_on,
    )
    from app.matter_type_snapshot import sync_case_matter_type_snapshot

    sync_case_matter_type_snapshot(case, db)
    db.add(case)
    db.flush()
    _stage_case_clients(db, case, payload, actor_user_id=user.id)
    if payload.property_details is not None:
        stage_property_details(db, case.id, payload.property_details)
    log_event(
        db,
        actor_user_id=user.id,
        action="case.create",
        entity_type="case",
        entity_id=str(case.id),
        meta={"case_number": case.case_number, "client_name": case.client_name, "matter_description": case.title},
    )
    # Firm lifecycle - enqueue + deliver in the same transaction as the full matter.
    from app.firm_module_runtime import process_matter_created

    process_matter_created(db, case_id=case.id, actor_user_id=user.id)
    from app.matter_support import apply_case_support_on_create

    apply_case_support_on_create(db, case, payload.support_user_ids)
    db.flush()
    db.refresh(case)
    return _case_out(case, db)


def _stage_case_clients(db: Session, case: Case, payload: CaseCreate, *, actor_user_id: uuid.UUID) -> None:
    if not payload.clients:
        return
    existing_ids = [client.contact_id for client in payload.clients if client.contact_id is not None]
    existing = {}
    if existing_ids:
        # Lock global contacts in a consistent order, also used by directory merges.
        existing = {
            contact.id: contact for contact in db.scalars(
                select(Contact).where(Contact.id.in_(existing_ids)).order_by(Contact.id).with_for_update(key_share=True)
            )
        }
        if len(existing) != len(existing_ids):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "message": "A selected client is no longer in the contact directory. Replace it and try again.",
                    "code": "matter_client_missing",
                },
            )
    for client in payload.clients:
        if client.contact_id is not None:
            contact = existing[client.contact_id]
        else:
            assert client.new_contact is not None
            contact = Contact(**client.new_contact.model_dump())
            db.add(contact)
            db.flush()
        stage_contact_snapshot(
            db, case.id, contact, CaseContactCreateFromGlobal(contact_id=contact.id, matter_contact_type=CLIENT_SLUG),
            actor_user_id=actor_user_id,
        )
    sync_case_client_name(db, case.id)
    # The list summary is limited to 300 chars; full names remain in the snapshots.
    if case.client_name:
        case.client_name = case.client_name[:300]


def _cases_to_out_list(cases: list[Case], db: Session) -> list[CaseOut]:
    if not cases:
        return []
    sub_ids = {c.matter_sub_type_id for c in cases if c.matter_sub_type_id}
    head_ids: set[uuid.UUID] = {c.matter_head_type_id for c in cases if c.matter_head_type_id}
    sub_map: dict[uuid.UUID, MatterSubType] = {}
    head_map: dict[uuid.UUID, MatterHeadType] = {}
    if sub_ids:
        subs = db.execute(select(MatterSubType).where(MatterSubType.id.in_(sub_ids))).scalars().all()
        sub_map = {s.id: s for s in subs}
        head_ids |= {s.head_type_id for s in subs}
    if head_ids:
        heads = db.execute(select(MatterHeadType).where(MatterHeadType.id.in_(head_ids))).scalars().all()
        head_map = {h.id: h for h in heads}

    menu_map = _menus_for_sub_types(sub_ids, db)
    source_ids = {c.source_id for c in cases if c.source_id}
    source_map: dict[uuid.UUID, str] = {}
    if source_ids:
        src_rows = db.execute(select(CaseSource).where(CaseSource.id.in_(source_ids))).scalars().all()
        source_map = {s.id: s.name for s in src_rows}
    from app.matter_support import support_ids_by_case

    support_map = support_ids_by_case(db, [c.id for c in cases])
    result: list[CaseOut] = []
    for c in cases:
        sub_name = None
        head_name = None
        if c.matter_sub_type_id and c.matter_sub_type_id in sub_map:
            sub = sub_map[c.matter_sub_type_id]
            sub_name = sub.name
            head = head_map.get(sub.head_type_id)
            head_name = head.name if head else None
        elif c.matter_head_type_id and c.matter_head_type_id in head_map:
            head_name = head_map[c.matter_head_type_id].name
        if head_name is None and c.matter_head_type_name:
            head_name = c.matter_head_type_name
        if sub_name is None and c.matter_sub_type_name:
            sub_name = c.matter_sub_type_name
        menus = menu_map.get(c.matter_sub_type_id, []) if c.matter_sub_type_id else []
        src_name = source_map.get(c.source_id) if c.source_id else None
        result.append(
            CaseOut.model_validate(_case_dict(c, sub_name, head_name, menus, src_name, support_map.get(c.id, [])))
        )
    return result


@router.get("", response_model=list[CaseOut])
def list_cases(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    q: str | None = Query(default=None, description="Search reference, client, description, fee earner"),
    limit: int | None = Query(default=None, ge=1, le=100),
    status: CaseStatus | None = Query(default=None),
) -> list[CaseOut]:
    # Intended: the matters list is firm-wide for any signed-in staff user.
    # CaseLockMode / allow-list / deny rules apply when opening a matter
    # (GET /cases/{id} and child routes via require_case_access), not when
    # listing. Do not filter this path with get_case_if_accessible.
    q_trim = (q or "").strip()
    if q_trim:
        reject_search_nul(q_trim)
        cases = search_cases(db, user, q=q_trim, limit=limit, status_filter=status)
        return _cases_to_out_list(cases, db)

    cases = db.execute(select(Case).order_by(Case.created_at.desc())).scalars().all()
    return _cases_to_out_list(list(cases), db)


@router.get("/menu-options", response_model=list[str])
def list_matter_menu_options(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.matter_menu import matter_type_options
    return matter_type_options(db)


@router.get("/menu")
def list_matter_menu(
    user: User = Depends(get_current_user), db: Session = Depends(get_db),
    q: str = Query(default='', max_length=500),
    menu: Literal['main', 'quotes'] = 'main',
    sort: Literal['reference', 'client', 'matter', 'feeEarner', 'status', 'source', 'created'] = 'created',
    direction: Literal['asc', 'desc'] = 'desc',
    matter_type: list[str] = Query(default=[]), fee_earner: list[uuid.UUID] = Query(default=[]),
    status: list[CaseStatus] = Query(default=[]),
    scope: Literal['mine', 'all'] = Query(default='all'),
    cursor: str | None = Query(default=None, max_length=8192),
    limit: int = Query(default=100, ge=1, le=100),
):
    from app.matter_menu import menu_page
    rows, next_cursor = menu_page(db, q=q, menu=menu, sort=sort, direction=direction,
        matter_types=matter_type, fee_earners=fee_earner, statuses=status,
        scope_user_id=user.id if scope == 'mine' else None, cursor=cursor, limit=limit)
    return {'items': _cases_to_out_list(rows, db), 'next_cursor': next_cursor}


@router.get("/{case_id}/standard-tasks", response_model=list[MatterSubTypeStandardTaskOut])
def list_standard_tasks_for_case(
    case_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[MatterSubTypeStandardTaskOut]:
    case = require_case_access(case_id, user, db)
    global_rows = (
        db.execute(
            select(MatterSubTypeStandardTask).where(
                MatterSubTypeStandardTask.is_system.is_(True),
                MatterSubTypeStandardTask.matter_sub_type_id.is_(None),
            )
        )
        .scalars()
        .all()
    )
    if not case.matter_sub_type_id:
        merged = list(global_rows)
        merged.sort(key=lambda r: (r.sort_order, r.created_at))
        return [MatterSubTypeStandardTaskOut.model_validate(r, from_attributes=True) for r in merged]

    local_rows = (
        db.execute(
            select(MatterSubTypeStandardTask)
            .where(MatterSubTypeStandardTask.matter_sub_type_id == case.matter_sub_type_id)
            .where(MatterSubTypeStandardTask.is_system.is_(False))
            .order_by(MatterSubTypeStandardTask.sort_order, MatterSubTypeStandardTask.created_at)
        )
        .scalars()
        .all()
    )
    merged = list(global_rows) + list(local_rows)
    merged.sort(key=lambda r: (r.sort_order, r.created_at))
    return [MatterSubTypeStandardTaskOut.model_validate(r, from_attributes=True) for r in merged]


@router.get("/{case_id}", response_model=CaseOut)
def get_case(case_id: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> CaseOut:
    case = require_case_access(case_id, user, db)
    return _case_out(case, db)


@router.patch("/{case_id}", response_model=CaseOut)
def update_case(
    case_id: uuid.UUID,
    payload: CaseUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CaseOut:
    case = require_case_access(case_id, user, db)

    data = payload.model_dump(exclude_unset=True)
    support_ids = data.pop("support_user_ids", _MISSING)
    # Map API field to DB field
    if "matter_description" in data:
        data["title"] = data.pop("matter_description")
    if "portal_enabled" in data and data["portal_enabled"]:
        from app.portal_case import firm_client_portal_enabled

        if not firm_client_portal_enabled(db):
            data["portal_enabled"] = False

    if (
        "fee_earner_user_id" in data
        and data["fee_earner_user_id"] != case.fee_earner_user_id
        and not (user_effective_admin(user, db) or user.id == case.fee_earner_user_id)
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the fee earner or an administrator may reassign the fee earner.",
        )

    if "fee_earner_user_id" in data:
        if data["fee_earner_user_id"] is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fee earner is required; it cannot be cleared.",
            )
        _require_active_fee_earner(db, data["fee_earner_user_id"])

    access_mode_keys = {"lock_mode", "is_locked"}
    if access_mode_keys & set(data.keys()):
        if not (
            user_effective_admin(user, db)
            or (case.fee_earner_user_id is not None and user.id == case.fee_earner_user_id)
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the fee earner or an administrator may change case access mode.",
            )

    old_lock_mode = case.lock_mode
    if "lock_mode" in data and data["lock_mode"] is not None and data["lock_mode"] != old_lock_mode:
        new_lm = data["lock_mode"]
        if new_lm == CaseLockMode.none:
            db.execute(delete(CaseAccessRule).where(CaseAccessRule.case_id == case_id))
        elif new_lm == CaseLockMode.allow_list:
            db.execute(
                delete(CaseAccessRule).where(
                    CaseAccessRule.case_id == case_id,
                    CaseAccessRule.mode == CaseAccessMode.deny,
                )
            )
        elif new_lm == CaseLockMode.open_by_default:
            db.execute(
                delete(CaseAccessRule).where(
                    CaseAccessRule.case_id == case_id,
                    CaseAccessRule.mode == CaseAccessMode.allow,
                )
            )
        db.flush()
        if new_lm == CaseLockMode.allow_list:
            case.is_locked = True
        elif new_lm == CaseLockMode.open_by_default:
            n_deny = db.scalar(
                select(func.count())
                .select_from(CaseAccessRule)
                .where(CaseAccessRule.case_id == case_id, CaseAccessRule.mode == CaseAccessMode.deny)
            ) or 0
            case.is_locked = int(n_deny) > 0
        else:
            case.is_locked = False
        if "is_locked" in data:
            data.pop("is_locked", None)

    ms = data.pop("matter_sub_type_id", _MISSING)
    mh = data.pop("matter_head_type_id", _MISSING)
    if ms is not _MISSING or mh is not _MISSING:
        if ms is not _MISSING and ms is not None:
            sub = db.get(MatterSubType, ms)
            if not sub:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Matter sub-type not found")
            case.matter_sub_type_id = sub.id
            case.matter_head_type_id = sub.head_type_id
        elif ms is not _MISSING and ms is None:
            case.matter_sub_type_id = None
            if mh is not _MISSING:
                if mh is not None:
                    if db.get(MatterHeadType, mh) is None:
                        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Matter head type not found")
                    case.matter_head_type_id = mh
                else:
                    case.matter_head_type_id = None
            else:
                case.matter_head_type_id = None
        elif mh is not _MISSING:
            if case.matter_sub_type_id is not None:
                pass
            else:
                if mh is not None and db.get(MatterHeadType, mh) is None:
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Matter head type not found")
                case.matter_head_type_id = mh

        _raise_if_hidden_matter_head_for_user(case.matter_sub_type_id, case.matter_head_type_id, user, db)
        from app.matter_type_snapshot import sync_case_matter_type_snapshot

        sync_case_matter_type_snapshot(case, db)

    if "status" in data and data["status"] == CaseStatus.quote:
        if case.status != CaseStatus.quote:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "A matter that is no longer a quote cannot be set back to Quote. "
                    "Use Active or another status, or keep the matter as a quote until it is instructed."
                ),
            )

    if "status" in data and data["status"] == CaseStatus.quote_closed:
        if case.status != CaseStatus.quote:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only an open quote can be closed from the Quotes menu.",
            )

    if "status" in data and data["status"] in (CaseStatus.closed, CaseStatus.archived, CaseStatus.quote_closed):
        ledger = get_ledger(case_id, db)
        c_bal = ledger.client.balance_pence
        o_bal = ledger.office.balance_pence
        if c_bal != 0 or o_bal != 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "Cannot set a matter to Closed or Archived while the client or office account "
                    "has a non-zero balance."
                ),
            )

    if "source_id" in data or "source_name" in data:
        sid = data.pop("source_id") if "source_id" in data else None
        sname = data.pop("source_name") if "source_name" in data else None
        case.source_id = _resolve_case_source_id(db, source_id=sid, source_name=sname)

    for key, value in data.items():
        setattr(case, key, value)
    from app.matter_support import (
        drop_fee_earner_from_support,
        include_support_on_whitelist,
        replace_case_support,
        support_ids_by_case,
    )

    previous_support = support_ids_by_case(db, [case.id]).get(case.id, []) if support_ids is not _MISSING else []
    if support_ids is not _MISSING:
        replace_case_support(db, case, list(support_ids or []), strict=True)
    elif "fee_earner_user_id" in data:
        drop_fee_earner_from_support(db, case)
    switched_to_whitelist = (
        "lock_mode" in data
        and case.lock_mode == CaseLockMode.allow_list
        and old_lock_mode != CaseLockMode.allow_list
    )
    if case.lock_mode == CaseLockMode.allow_list and (switched_to_whitelist or support_ids is not _MISSING):
        current_support = support_ids_by_case(db, [case.id]).get(case.id, [])
        to_include = current_support if switched_to_whitelist else [
            user_id for user_id in current_support if user_id not in previous_support
        ]
        include_support_on_whitelist(db, case, to_include, actor_user_id=user.id)
    case.updated_at = datetime.utcnow()

    db.add(case)
    if "status" in data and data["status"] in (CaseStatus.closed, CaseStatus.archived, CaseStatus.quote_closed):
        from app.portal_service import revoke_matter_portal_access_for_case

        revoke_matter_portal_access_for_case(db, case.id)
    if "status" in data:
        # Phase 5: firm lifecycle - closed/archived (no hard-delete in product).
        from app.firm_module_runtime import process_matter_status_changed

        process_matter_status_changed(
            db,
            case_id=case.id,
            status=str(data["status"].value if hasattr(data["status"], "value") else data["status"]),
            actor_user_id=user.id,
        )
    log_event(
        db,
        actor_user_id=user.id,
        action="case.update",
        entity_type="case",
        entity_id=str(case.id),
        meta=payload.model_dump(exclude_unset=True),
    )
    db.commit()
    db.refresh(case)
    return _case_out(case, db)
