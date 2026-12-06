"""Fee-earner choice of who is notified for each case menu."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user, require_case_access
from app.models import Case, CaseNotificationAudience, MatterSubTypeMenu, User
from app.portal_notifications import MENU_AUDIENCE_DEFAULTS

router = APIRouter(prefix="/cases/{case_id}/notifications", tags=["case-notifications"])

NOTIFICATION_MENUS = (
    {
        "key": "portal",
        "label": "Portal",
        "summary": "Client uploads, forms, quotes, and Canary Sign.",
        "owner_help": "The team member who shared the folder, sent the form or quote, or sent the Canary Sign request.",
        "menu": None,
    },
    {
        "key": "calendar",
        "label": "Calendar",
        "summary": "Reminders for events on this file that someone has turned on.",
        "owner_help": "The team member who turned reminders on for the event.",
        "menu": "calendar",
    },
    {
        "key": "anticipated_payments",
        "label": "Anticipated payments",
        "summary": "Accepted, rejected, and amended anticipated payments.",
        "owner_help": "The team member who posted the payment.",
        "menu": "finance",
    },
    {
        "key": "invoices",
        "label": "Invoices",
        "summary": "Approved and refused invoices.",
        "owner_help": "The team member who created the invoice.",
        "menu": "finance",
    },
)


class CaseNotificationMenuIn(BaseModel):
    key: str
    notify_fee_earner: bool = True
    notify_support: bool = False
    notify_process_owner: bool = False


class CaseNotificationMenusIn(BaseModel):
    menus: list[CaseNotificationMenuIn] = Field(default_factory=list)


def _require_fee_earner(case_id: uuid.UUID, user: User, db: Session) -> Case:
    require_case_access(case_id, user, db)
    case = db.get(Case, case_id)
    if case is None or case.fee_earner_user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the fee earner can set who is notified on this file.")
    return case


def _case_menu_names(db: Session, case: Case) -> set[str]:
    if case.matter_sub_type_id is None:
        return set()
    names = db.execute(
        select(MatterSubTypeMenu.name).where(MatterSubTypeMenu.sub_type_id == case.matter_sub_type_id)
    ).scalars()
    return {name.strip().lower() for name in names}


def _menus_for_case(db: Session, case: Case) -> tuple[dict, ...]:
    names = _case_menu_names(db, case)
    has_calendar = bool(names & {"events", "calendar"})
    has_finance = "finance" in names
    chosen = []
    for menu in NOTIFICATION_MENUS:
        needed = menu["menu"]
        if needed == "calendar" and not has_calendar:
            continue
        if needed == "finance" and not has_finance:
            continue
        chosen.append(menu)
    return tuple(chosen)


def _menu_out(menu: dict, row: CaseNotificationAudience | None) -> dict:
    if row is None:
        flags = MENU_AUDIENCE_DEFAULTS.get(menu["key"], (True, False, False))
    else:
        flags = (bool(row.notify_fee_earner), bool(row.notify_support), bool(row.notify_process_owner))
    return {
        "key": menu["key"],
        "label": menu["label"],
        "summary": menu["summary"],
        "owner_help": menu["owner_help"],
        "notify_fee_earner": flags[0],
        "notify_support": flags[1],
        "notify_process_owner": flags[2],
    }


@router.get("")
def get_case_notifications(
    case_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    case = _require_fee_earner(case_id, user, db)
    menus = _menus_for_case(db, case)
    rows = {
        menu["key"]: db.get(CaseNotificationAudience, (case_id, menu["key"]))
        for menu in menus
    }
    return {"menus": [_menu_out(menu, rows[menu["key"]]) for menu in menus]}


@router.put("")
def put_case_notifications(
    case_id: uuid.UUID,
    payload: CaseNotificationMenusIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    case = _require_fee_earner(case_id, user, db)
    menus = _menus_for_case(db, case)
    allowed = {menu["key"] for menu in menus}
    chosen = {item.key: item for item in payload.menus}
    if set(chosen) != allowed:
        raise HTTPException(status_code=422, detail="Each notification type has to belong to a case menu.")
    saved: list[CaseNotificationAudience] = []
    for menu in menus:
        item = chosen[menu["key"]]
        row = db.get(CaseNotificationAudience, (case_id, menu["key"]))
        if row is None:
            row = CaseNotificationAudience(case_id=case_id, menu_key=menu["key"])
            db.add(row)
        row.notify_fee_earner = item.notify_fee_earner
        row.notify_support = item.notify_support
        row.notify_process_owner = item.notify_process_owner
        saved.append(row)
    db.commit()
    for row in saved:
        db.refresh(row)
    by_key = {row.menu_key: row for row in saved}
    return {"menus": [_menu_out(menu, by_key[menu["key"]]) for menu in menus]}
