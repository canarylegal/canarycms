"""HTML and plain-text templates for automated internal and external alerts."""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator

from app.firm_portal_email import PortalEmailBranding

_EMAIL_MUTED = "#64748B"
_EMAIL_INK = "#0F172A"

_branding_ctx: ContextVar[PortalEmailBranding | None] = ContextVar("portal_email_branding", default=None)
_intro_ctx: ContextVar[str] = ContextVar("portal_email_intro", default="")


def _branding() -> PortalEmailBranding:
    return _branding_ctx.get() or PortalEmailBranding()


_logo_url_ctx: ContextVar[str | None] = ContextVar("alert_email_logo_url", default=None)


@contextmanager
def email_branding(*, logo_url: str | None, branding: PortalEmailBranding | None = None, kind: str = "") -> Iterator[None]:
    """Attach firm portal logo URL for HTML shells built inside the block."""
    token = _logo_url_ctx.set((logo_url or "").strip() or None)
    theme_token = _branding_ctx.set(branding)
    intro_token = _intro_ctx.set(branding.introductions.get(kind, "") if branding else "")
    try:
        yield
    finally:
        _intro_ctx.reset(intro_token)
        _branding_ctx.reset(theme_token)
        _logo_url_ctx.reset(token)


def _firm_line(firm_name: str) -> str:
    name = (firm_name or "").strip()
    return name or "Your firm"


def _html_email(*, firm_name: str, paragraphs: list[str], bullets: list[str] | None = None) -> str:
    inner_parts: list[str] = []
    for p in paragraphs:
        inner_parts.append(f"<p>{_escape_html(p)}</p>")
    if bullets:
        inner_parts.append("<ul>")
        for b in bullets:
            inner_parts.append(f"<li>{_escape_html(b)}</li>")
        inner_parts.append("</ul>")
    return _html_email_shell(firm_name=firm_name, inner_html="".join(inner_parts))


def _escape_html(s: str) -> str:
    return (
        s.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _html_cta_button(url: str, label: str) -> str:
    safe_url = _escape_html(url)
    safe_label = _escape_html(label)
    return (
        '<p style="margin:1.25em 0 0.75em;">'
        f'<a href="{safe_url}" style="display:inline-block;padding:12px 22px;background-color:{_branding().accent_colour};'
        'color:#ffffff;text-decoration:none;font-weight:600;border-radius:6px;font-size:15px;">'
        f"{safe_label}</a></p>"
    )


def _html_fallback_link(url: str) -> str:
    return (
        f'<p style="font-size:13px;color:{_EMAIL_MUTED};margin:0;">'
        "If the button does not work, open this link:<br>"
        f'<a href="{_escape_html(url)}" style="color:{_branding().accent_colour};overflow-wrap:anywhere;word-break:break-all;">{_escape_html(url)}</a>'
        "</p>"
    )


def _html_highlight_code(label: str, code: str) -> str:
    return (
        f'<p style="margin:1em 0 0.5em;font-size:14px;color:#334155;">{_escape_html(label)}</p>'
        '<p style="margin:0 0 1em;font-family:ui-monospace,monospace;font-size:22px;font-weight:700;'
        f'letter-spacing:0.08em;color:{_EMAIL_INK};background:{_branding().highlight_colour};padding:12px 16px;border-radius:6px;'
        f'display:inline-block;">{_escape_html(code)}</p>'
    )


def _html_bullet_list(items: list[str]) -> str:
    lis = "".join(f"<li>{_escape_html(item)}</li>" for item in items)
    return f'<ul style="margin:0.75em 0 1em;padding-left:1.25em;color:#334155;">{lis}</ul>'


def _html_info_block(*, title: str, lines: list[str]) -> str:
    body = "".join(
        f'<p style="margin:0 0 6px;color:#334155;">{_escape_html(line)}</p>' for line in lines
    )
    return (
        f'<p style="margin:0 0 8px;font-weight:600;color:{_EMAIL_INK};">{_escape_html(title)}</p>'
        f"{body}"
    )


def _html_email_shell(*, inner_html: str, firm_name: str) -> str:
    firm = _firm_line(firm_name)
    intro = _intro_ctx.get()
    if intro:
        inner_html = f"<p>{_escape_html(intro)}</p>" + inner_html
    footer_text = "".join(
        f'<p style="margin:8px 0 0;font-size:13px;color:{_EMAIL_MUTED};">{_escape_html(line)}</p>'
        for line in _branding().footer_lines if line
    )
    logo_url = _logo_url_ctx.get()
    footer_logo = ""
    if logo_url:
        footer_logo = (
            '<div style="margin:0 0 12px;">'
            f'<img src="{_escape_html(logo_url)}" alt="{_escape_html(firm)}" '
            'width="160" style="max-width:160px;height:auto;display:block;border:0;" />'
            "</div>"
        )
    return (
        "<!DOCTYPE html><html><body "
        'style="margin:0;padding:0;background:#F4F6F8;'
        f'color:{_EMAIL_INK};">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="background:#F4F6F8;padding:24px 12px;">'
        '<tr><td align="center">'
        '<table role="presentation" width="560" cellpadding="0" cellspacing="0" '
        'style="max-width:560px;width:100%;background:#ffffff;border:1px solid #E2E8F0;'
        'border-radius:8px;overflow:hidden;">'
        f'<tr><td style="height:4px;background:{_branding().accent_colour};font-size:0;line-height:0;">&nbsp;</td></tr>'
        '<tr><td style="padding:28px 28px 8px;font-family:system-ui,-apple-system,\'Segoe UI\',sans-serif;">'
        f'<p style="margin:0 0 18px;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;'
        f'color:{_branding().accent_colour};font-weight:700;">{_escape_html(firm)}</p>'
        f'<div style="font-size:15px;line-height:1.55;color:{_EMAIL_INK};">{inner_html}</div>'
        "</td></tr>"
        f'<tr><td style="padding:16px 28px 24px;border-top:1px solid {_branding().highlight_colour};'
        "font-family:system-ui,-apple-system,'Segoe UI',sans-serif;\">"
        f"{footer_logo}"
        f'<p style="margin:0;font-size:13px;color:{_EMAIL_MUTED};">- {_escape_html(firm)}</p>'
        f"{footer_text}"
        "</td></tr>"
        "</table>"
        "</td></tr></table>"
        "</body></html>"
    )


def calendar_event_reminder(*, title: str, anchor_label: str) -> tuple[str, str]:
    subject = f"Calendar reminder: {title or 'Event'}"
    body = "\n".join(
        [
            "This is a reminder for your Canary calendar event:",
            "",
            title or "(no title)",
            "",
            f"Event date (UTC): {anchor_label}",
            "",
            "You are receiving this because e-mail alerts are enabled for this event in Canary.",
        ]
    )
    return subject, body


def portal_staff_upload(
    *,
    firm_name: str,
    contact_name: str,
    area_label: str,
    filename: str,
    matter_label: str = "",
    matter_url: str = "",
) -> tuple[str, str, str]:
    matter = (matter_label or "").strip() or "matter"
    subject = f"Portal upload - {matter}: {filename}"
    next_step = "Review the upload on the matter in Canary."
    body_lines = [
        f"{contact_name} uploaded a file via Canary Portal.",
        "",
        f"Matter: {matter}",
        f"Area: {area_label}",
        f"File: {filename}",
        "",
        next_step,
    ]
    if matter_url:
        body_lines.extend(["", f"Open matter: {matter_url}"])
    body_lines.extend(["", f"- {_firm_line(firm_name)}"])
    body = "\n".join(body_lines)
    info = [f"Matter: {matter}", f"Area: {area_label}", f"File: {filename}"]
    html_inner = _html_info_block(
        title=f"{contact_name} uploaded a file via Canary Portal",
        lines=info,
    ) + f"<p>{_escape_html(next_step)}</p>"
    if matter_url:
        html_inner += _html_cta_button(matter_url, "Open matter in Canary") + _html_fallback_link(matter_url)
    html = _html_email_shell(firm_name=firm_name, inner_html=html_inner)
    return subject, body, html


def portal_contact_access_granted(
    *,
    firm_name: str,
    contact_name: str,
    portal_url: str,
    access_code: str,
) -> tuple[str, str, str]:
    subject = f"Your {_firm_line(firm_name)} client portal access"
    cta_label = "Open client portal"
    body = "\n".join(
        [
            f"Dear {contact_name},",
            "",
            f"{_firm_line(firm_name)} has given you access to Canary Portal so you can view shared documents online.",
            "",
            f"{cta_label}: {portal_url}",
            f"Your access code: {access_code}",
            "",
            "Sign in with this access code. Keep it confidential and do not forward it.",
            "",
            "If the code does not work, use Forgotten access code on the portal sign-in page, or contact the firm.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>{_escape_html(_firm_line(firm_name))} has given you access to Canary Portal so you can view "
            "shared documents online.</p>"
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            f"{_html_highlight_code('Your access code', access_code)}"
            '<p style="font-size:13px;color:#64748b;margin:0 0 8px;">'
            "Sign in with this access code. Keep it confidential and do not forward it."
            "</p>"
            '<p style="font-size:13px;color:#64748b;margin:0;">'
            "If the code does not work, use Forgotten access code on the portal sign-in page, or contact the firm."
            "</p>"
        ),
    )
    return subject, body, html


def portal_matter_exchange_shared(
    *,
    firm_name: str,
    contact_name: str,
    matter_label: str,
    area_label: str,
    portal_url: str,
    access_code: str,
) -> tuple[str, str, str]:
    subject = f"Documents shared - {matter_label} - {_firm_line(firm_name)}"
    cta_label = "Open client portal"
    body = "\n".join(
        [
            f"Dear {contact_name},",
            "",
            f"{_firm_line(firm_name)} has shared documents with you for: {matter_label}",
            f"Shared folder: {area_label}",
            "",
            f"{cta_label}: {portal_url}",
            f"Your access code: {access_code}",
            "",
            "Sign in with this access code. Keep it confidential and do not forward it.",
            "",
            "If the code does not work, reply to this e-mail or contact the firm and ask them to send a new code.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>{_escape_html(_firm_line(firm_name))} has shared documents with you for: "
            f"<strong>{_escape_html(matter_label)}</strong></p>"
            f"<p>Shared folder: <strong>{_escape_html(area_label)}</strong></p>"
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            f"{_html_highlight_code('Your access code', access_code)}"
            '<p style="font-size:13px;color:#64748b;margin:0 0 8px;">'
            "Sign in with this access code. Keep it confidential and do not forward it."
            "</p>"
            '<p style="font-size:13px;color:#64748b;margin:0;">'
            "If the code does not work, reply to this e-mail or contact the firm and ask them to send a new code."
            "</p>"
        ),
    )
    return subject, body, html


def password_reset_email(
    *,
    firm_name: str,
    display_name: str,
    reset_url: str,
) -> tuple[str, str]:
    subject = f"Reset your password - {_firm_line(firm_name)}"
    body = "\n".join(
        [
            f"Dear {display_name},",
            "",
            "We received a request to reset your Canary password.",
            "",
            f"Reset link (valid for one hour): {reset_url}",
            "",
            "If you did not request this, you can ignore this e-mail. Your password will not change until you use the link above.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    return subject, body


def portal_contact_folder_granted(
    *,
    firm_name: str,
    contact_name: str,
    area_label: str,
    portal_url: str,
) -> tuple[str, str, str]:
    subject = f"Documents shared with you - {_firm_line(firm_name)}"
    cta_label = "View documents"
    body = "\n".join(
        [
            f"Dear {contact_name},",
            "",
            f"{_firm_line(firm_name)} has shared documents with you in Canary Portal:",
            area_label,
            "",
            f"{cta_label}: {portal_url}",
            "",
            "Sign in with your personal access code. If you cannot sign in, use Forgotten access code on the portal "
            "sign-in page, or contact the firm.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>{_escape_html(_firm_line(firm_name))} has shared documents with you in Canary Portal:</p>"
            f"<p><strong>{_escape_html(area_label)}</strong></p>"
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            '<p style="font-size:13px;color:#64748b;margin:0;">'
            "Sign in with your personal access code. If you cannot sign in, use Forgotten access code on the portal "
            "sign-in page, or contact the firm."
            "</p>"
        ),
    )
    return subject, body, html


def portal_contact_files_added(
    *,
    firm_name: str,
    contact_name: str,
    area_label: str,
    filenames: list[str],
    portal_url: str,
) -> tuple[str, str, str]:
    subject = f"New documents - {area_label} - {_firm_line(firm_name)}"
    cta_label = "View documents"
    lines = [
        f"Dear {contact_name},",
        "",
        f"{_firm_line(firm_name)} has added new file(s) for you in {area_label}:",
        "",
    ]
    for fn in filenames:
        lines.append(f"• {fn}")
    lines.extend(
        [
            "",
            f"{cta_label}: {portal_url}",
            "",
            "Sign in with your access code. If you cannot sign in, use Forgotten access code on the portal "
            "sign-in page, or contact the firm.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    body = "\n".join(lines)
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>{_escape_html(_firm_line(firm_name))} has added new file(s) for you in "
            f"<strong>{_escape_html(area_label)}</strong>:</p>"
            f"{_html_bullet_list(filenames)}"
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            '<p style="font-size:13px;color:#64748b;margin:0;">'
            "Sign in with your access code. If you cannot sign in, use Forgotten access code on the portal "
            "sign-in page, or contact the firm."
            "</p>"
        ),
    )
    return subject, body, html


def portal_form_completed_staff(
    *,
    firm_name: str,
    contact_name: str,
    form_name: str,
    matter_label: str,
    matter_url: str = "",
) -> tuple[str, str, str]:
    matter = (matter_label or "").strip() or "matter"
    subject = f"Portal form completed - {matter}: {form_name}"
    next_step = "Open the matter in Canary to review the completed form."
    body_lines = [
        f"{contact_name} completed a portal form.",
        "",
        f"Form: {form_name}",
        f"Matter: {matter}",
        "",
        next_step,
    ]
    if matter_url:
        body_lines.extend(["", f"Open matter: {matter_url}"])
    body_lines.extend(["", f"- {_firm_line(firm_name)}"])
    body = "\n".join(body_lines)
    html_inner = _html_info_block(
        title=f"{contact_name} completed a portal form",
        lines=[f"Form: {form_name}", f"Matter: {matter}"],
    ) + f"<p>{_escape_html(next_step)}</p>"
    if matter_url:
        html_inner += _html_cta_button(matter_url, "Open matter in Canary") + _html_fallback_link(matter_url)
    html = _html_email_shell(firm_name=firm_name, inner_html=html_inner)
    return subject, body, html


def _optional_access_code_blocks(access_code: str | None) -> tuple[list[str], str]:
    """Plain-text lines and HTML snippet when portal access was just provisioned."""
    code = (access_code or "").strip()
    if not code:
        return [], ""
    lines = [
        "",
        "Portal access has been enabled for you so you can open this link.",
        f"Your access code: {code}",
        "Keep this code confidential and do not forward it.",
        "If the code does not work, use Forgotten access code on the portal sign-in page, or contact the firm.",
    ]
    html = (
        "<p>Portal access has been enabled for you so you can open this link.</p>"
        f"{_html_highlight_code('Your access code', code)}"
        "<p style=\"margin:12px 0 0;color:#64748b;font-size:13px;\">"
        "Keep this code confidential and do not forward it. "
        "If the code does not work, use Forgotten access code on the portal sign-in page, or contact the firm."
        "</p>"
    )
    return lines, html


def portal_form_sent(
    *,
    firm_name: str,
    contact_name: str,
    form_name: str,
    matter_label: str,
    portal_url: str,
    access_code: str | None = None,
) -> tuple[str, str, str]:
    subject = f"Form to complete - {matter_label} - {_firm_line(firm_name)}"
    cta_label = "Complete form"
    code_lines, code_html = _optional_access_code_blocks(access_code)
    body = "\n".join(
        [
            f"Dear {contact_name},",
            "",
            f"{_firm_line(firm_name)} has asked you to complete a form:",
            form_name,
            f"Matter: {matter_label}",
            "",
            f"{cta_label}: {portal_url}",
            *code_lines,
            "",
            "If you cannot open the link, reply to this e-mail or contact the firm.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>{_escape_html(_firm_line(firm_name))} has asked you to complete a form:</p>"
            f"<p><strong>{_escape_html(form_name)}</strong></p>"
            f'<p style="margin:0 0 4px;color:#64748b;">Matter: {_escape_html(matter_label)}</p>'
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            f"{code_html}"
            '<p style="font-size:13px;color:#64748b;margin:12px 0 0;">'
            "If you cannot open the link, reply to this e-mail or contact the firm."
            "</p>"
        ),
    )
    return subject, body, html


def portal_quote_sent(
    *,
    firm_name: str,
    contact_name: str,
    quote_filename: str,
    matter_label: str,
    portal_url: str,
    access_code: str | None = None,
) -> tuple[str, str, str]:
    subject = f"Quote - {matter_label} - {_firm_line(firm_name)}"
    cta_label = "View your quote"
    code_lines, code_html = _optional_access_code_blocks(access_code)
    body = "\n".join(
        [
            f"Dear {contact_name},",
            "",
            f"{_firm_line(firm_name)} has sent you a quote for {matter_label}:",
            quote_filename,
            "",
            f"{cta_label}: {portal_url}",
            *code_lines,
            "",
            "If you cannot open the link, reply to this e-mail or contact the firm.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>{_escape_html(_firm_line(firm_name))} has sent you a quote for "
            f"<strong>{_escape_html(matter_label)}</strong>:</p>"
            f'<p style="margin:0 0 4px;color:#64748b;">{_escape_html(quote_filename)}</p>'
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            f"{code_html}"
            '<p style="font-size:13px;color:#64748b;margin:12px 0 0;">'
            "If you cannot open the link, reply to this e-mail or contact the firm."
            "</p>"
        ),
    )
    return subject, body, html


def portal_quote_accepted(
    *,
    firm_name: str,
    contact_name: str,
    quote_filename: str,
    matter_label: str = "",
    matter_url: str = "",
) -> tuple[str, str, str]:
    matter = (matter_label or "").strip() or "matter"
    subject = f"Quote accepted - {matter}: {quote_filename}"
    next_step = "Open the matter in Canary to continue the next steps."
    body_lines = [
        f"{contact_name} accepted the quote via Canary Portal.",
        "",
        f"Matter: {matter}",
        f"File: {quote_filename}",
        "",
        next_step,
    ]
    if matter_url:
        body_lines.extend(["", f"Open matter: {matter_url}"])
    body_lines.extend(["", f"- {_firm_line(firm_name)}"])
    body = "\n".join(body_lines)
    html_inner = _html_info_block(
        title=f"{contact_name} accepted the quote via Canary Portal",
        lines=[f"Matter: {matter}", f"File: {quote_filename}"],
    ) + f"<p>{_escape_html(next_step)}</p>"
    if matter_url:
        html_inner += _html_cta_button(matter_url, "Open matter in Canary") + _html_fallback_link(matter_url)
    html = _html_email_shell(firm_name=firm_name, inner_html=html_inner)
    return subject, body, html


def portal_quote_declined(
    *,
    firm_name: str,
    contact_name: str,
    quote_filename: str,
    decline_reason: str,
    matter_label: str = "",
    matter_url: str = "",
) -> tuple[str, str, str]:
    matter = (matter_label or "").strip() or "matter"
    subject = f"Quote declined - {matter}: {quote_filename}"
    next_step = "Open the matter in Canary to follow up with the client."
    lines = [
        f"{contact_name} declined the quote via Canary Portal.",
        "",
        f"Matter: {matter}",
        f"File: {quote_filename}",
    ]
    info_lines = [f"Matter: {matter}", f"File: {quote_filename}"]
    if decline_reason.strip():
        lines.extend(["", f"Reason: {decline_reason.strip()}"])
        info_lines.append(f"Reason: {decline_reason.strip()}")
    lines.extend(["", next_step])
    if matter_url:
        lines.extend(["", f"Open matter: {matter_url}"])
    body = "\n".join(lines + ["", f"- {_firm_line(firm_name)}"])
    html_inner = _html_info_block(
        title=f"{contact_name} declined the quote via Canary Portal",
        lines=info_lines,
    ) + f"<p>{_escape_html(next_step)}</p>"
    if matter_url:
        html_inner += _html_cta_button(matter_url, "Open matter in Canary") + _html_fallback_link(matter_url)
    html = _html_email_shell(firm_name=firm_name, inner_html=html_inner)
    return subject, body, html


def portal_login_otp(
    *,
    firm_name: str,
    contact_name: str,
    portal_url: str,
    otp_code: str,
) -> tuple[str, str, str]:
    """E-mail verification code for Forgotten access code (not a login credential)."""
    subject = f"Reset your Canary Portal access code - {_firm_line(firm_name)}"
    cta_label = "Open portal"
    body = "\n".join(
        [
            f"Dear {contact_name},",
            "",
            f"Use this verification code to reset your {_firm_line(firm_name)} Canary Portal access code:",
            "",
            f"Your verification code: {otp_code}",
            "",
            f"{cta_label}: {portal_url}",
            "",
            "This code is valid for 15 minutes.",
            "",
            "If you did not request a reset, you can ignore this e-mail.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>Use this verification code to reset your {_escape_html(_firm_line(firm_name))} "
            "Canary Portal access code:</p>"
            f"{_html_highlight_code('Your verification code', otp_code)}"
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            '<p style="font-size:13px;color:#64748b;margin:0;">'
            "This code is valid for 15 minutes. If you did not request a reset, you can ignore this e-mail."
            "</p>"
        ),
    )
    return subject, body, html


def portal_access_code_reset(
    *,
    firm_name: str,
    contact_name: str,
    portal_url: str,
    access_code: str,
) -> tuple[str, str, str]:
    subject = f"Your new Canary Portal access code - {_firm_line(firm_name)}"
    cta_label = "Open client portal"
    body = "\n".join(
        [
            f"Dear {contact_name},",
            "",
            f"Your {_firm_line(firm_name)} Canary Portal access code has been reset.",
            "",
            f"{cta_label}: {portal_url}",
            f"Your new access code: {access_code}",
            "",
            "Sign in with this access code. Your previous code no longer works.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(contact_name)},</p>"
            f"<p>Your {_escape_html(_firm_line(firm_name))} Canary Portal access code has been reset.</p>"
            f"{_html_cta_button(portal_url, cta_label)}"
            f"{_html_fallback_link(portal_url)}"
            f"{_html_highlight_code('Your new access code', access_code)}"
            '<p style="font-size:13px;color:#64748b;margin:0;">'
            "Sign in with this access code. Your previous code no longer works."
            "</p>"
        ),
    )
    return subject, body, html


def docusign_sign_requested(
    *,
    firm_name: str,
    recipient_name: str,
    document_name: str,
    matter_label: str,
    sign_url: str,
) -> tuple[str, str, str]:
    subject = f"Please sign - {matter_label}"
    body = "\n".join(
        [
            f"Dear {recipient_name},",
            "",
            f"You have a document to sign for matter {matter_label}:",
            document_name,
            "",
            f"Sign here: {sign_url}",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email(
        firm_name=firm_name,
        paragraphs=[
            f"Dear {recipient_name},",
            f"You have a document to sign for matter {matter_label}: {document_name}",
            f'Sign here: <a href="{_escape_html(sign_url)}">{_escape_html(sign_url)}</a>',
        ],
    )
    return subject, body, html


def docusign_sign_sent_staff(
    *,
    firm_name: str,
    staff_name: str,
    document_name: str,
    sender_name: str,
) -> tuple[str, str, str]:
    subject = f"DocuSign sent: {document_name}"
    body = "\n".join(
        [
            f"{sender_name} sent a document for signature via DocuSign:",
            "",
            document_name,
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email(
        firm_name=firm_name,
        paragraphs=[f"{sender_name} sent {document_name} for signature via DocuSign."],
    )
    return subject, body, html


def docusign_sign_completed_staff(
    *,
    firm_name: str,
    staff_name: str,
    document_name: str,
) -> tuple[str, str, str]:
    subject = f"DocuSign completed: {document_name}"
    body = "\n".join(
        [
            "A DocuSign envelope has been completed:",
            "",
            document_name,
            "",
            "The signed document has been filed on the matter in Canary.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email(
        firm_name=firm_name,
        paragraphs=[
            f"The DocuSign envelope for {document_name} is complete.",
            "The signed document has been filed on the matter in Canary.",
        ],
    )
    return subject, body, html


def canary_sign_requested(
    *,
    firm_name: str,
    recipient_name: str,
    document_name: str,
    matter_label: str,
    sign_url: str,
    access_code: str | None = None,
) -> tuple[str, str, str]:
    subject = f"Please sign - {matter_label}"
    cta_label = "Review and sign"
    code_lines, code_html = _optional_access_code_blocks(access_code)
    body = "\n".join(
        [
            f"Dear {recipient_name},",
            "",
            f"You have a document to sign for {matter_label}:",
            document_name,
            "",
            f"{cta_label}: {sign_url}",
            *code_lines,
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(recipient_name)},</p>"
            f"<p>You have a document to sign for <strong>{_escape_html(matter_label)}</strong>:</p>"
            f'<p style="margin:0 0 4px;color:#64748b;">{_escape_html(document_name)}</p>'
            f"{_html_cta_button(sign_url, cta_label)}"
            f"{_html_fallback_link(sign_url)}"
            f"{code_html}"
        ),
    )
    return subject, body, html


def canary_sign_reminded(
    *,
    firm_name: str,
    recipient_name: str,
    document_name: str,
    matter_label: str,
    sign_url: str,
) -> tuple[str, str, str]:
    subject = f"Reminder: please sign - {matter_label}"
    cta_label = "Review and sign"
    body = "\n".join(
        [
            f"Dear {recipient_name},",
            "",
            "This is a reminder that you still have a document to sign:",
            document_name,
            f"Matter: {matter_label}",
            "",
            f"{cta_label}: {sign_url}",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=(
            f"<p>Dear {_escape_html(recipient_name)},</p>"
            f"<p>This is a reminder that you still have a document to sign for "
            f"<strong>{_escape_html(matter_label)}</strong>:</p>"
            f'<p style="margin:0 0 4px;color:#64748b;">{_escape_html(document_name)}</p>'
            f"{_html_cta_button(sign_url, cta_label)}"
            f"{_html_fallback_link(sign_url)}"
        ),
    )
    return subject, body, html


def canary_sign_sent_staff(
    *,
    firm_name: str,
    staff_name: str,
    document_name: str,
    sender_name: str,
) -> tuple[str, str, str]:
    subject = f"Canary Sign sent: {document_name}"
    body = "\n".join(
        [
            f"{sender_name} sent a document for signature via Canary Sign:",
            "",
            document_name,
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(
            title=f"{sender_name} sent a document for signature via Canary Sign",
            lines=[f"Document: {document_name}"],
        ),
    )
    return subject, body, html


def canary_sign_completed_staff(
    *,
    firm_name: str,
    staff_name: str,
    document_name: str,
) -> tuple[str, str, str]:
    subject = f"Canary Sign completed: {document_name}"
    body = "\n".join(
        [
            "A Canary Sign request has been completed:",
            "",
            document_name,
            "",
            "The signed document has been filed on the matter in Canary.",
            "",
            f"- {_firm_line(firm_name)}",
        ]
    )
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(
            title="A Canary Sign request has been completed",
            lines=[
                f"Document: {document_name}",
                "The signed document has been filed on the matter in Canary.",
            ],
        ),
    )
    return subject, body, html


def canary_sign_declined_staff(
    *,
    firm_name: str,
    staff_name: str,
    document_name: str,
    recipient_name: str,
    decline_reason: str,
) -> tuple[str, str, str]:
    subject = f"Canary Sign declined: {document_name}"
    reason = (decline_reason or "").strip()
    body_lines = [
        f"{recipient_name} declined a Canary Sign request:",
        "",
        document_name,
    ]
    info_lines = [f"Document: {document_name}"]
    if reason:
        body_lines.extend(["", "Reason:", reason])
        info_lines.append(f"Reason: {reason}")
    body_lines.extend(["", f"- {_firm_line(firm_name)}"])
    body = "\n".join(body_lines)
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(
            title=f"{recipient_name} declined a Canary Sign request",
            lines=info_lines,
        ),
    )
    return subject, body, html


def _matter_lines(*, case_number: str, matter_label: str) -> list[str]:
    lines: list[str] = []
    if case_number:
        lines.append(f"Matter: {case_number}")
    if matter_label and matter_label != case_number:
        lines.append(matter_label)
    return lines


def _optional_comment_lines(comment: str) -> list[str]:
    text = (comment or "").strip()
    if not text:
        return []
    return ["", "Comment:", text]


def anticipated_payment_approved(
    *,
    firm_name: str,
    staff_name: str,
    decider_name: str,
    case_number: str,
    matter_label: str,
    description: str,
    amount_gbp: str,
    reference: str,
) -> tuple[str, str, str]:
    ref = (reference or "").strip()
    subject = f"Anticipated payment accepted - {case_number or matter_label or 'matter'}"
    body_lines = [
        f"Hello {staff_name},",
        "",
        f"{decider_name} has accepted your anticipated payment in Canary.",
        "",
        description,
        f"Amount: {amount_gbp}",
    ]
    if ref:
        body_lines.append(f"Reference: {ref}")
    body_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    body_lines.append("")
    body_lines.append(f"- {_firm_line(firm_name)}")
    body = "\n".join(body_lines)
    html_lines = [
        f"{decider_name} has accepted your anticipated payment.",
        description,
        f"Amount: {amount_gbp}",
    ]
    if ref:
        html_lines.append(f"Reference: {ref}")
    html_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(title=f"Hello {staff_name}", lines=html_lines),
    )
    return subject, body, html


def anticipated_payment_rejected(
    *,
    firm_name: str,
    staff_name: str,
    decider_name: str,
    case_number: str,
    matter_label: str,
    description: str,
    amount_gbp: str,
    reference: str,
    comment: str,
) -> tuple[str, str, str]:
    ref = (reference or "").strip()
    subject = f"Anticipated payment not accepted - {case_number or matter_label or 'matter'}"
    body_lines = [
        f"Hello {staff_name},",
        "",
        f"{decider_name} has not accepted your anticipated payment in Canary.",
        "",
        description,
        f"Amount: {amount_gbp}",
    ]
    if ref:
        body_lines.append(f"Reference: {ref}")
    body_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    body_lines.extend(_optional_comment_lines(comment))
    body_lines.append("")
    body_lines.append(f"- {_firm_line(firm_name)}")
    body = "\n".join(body_lines)
    html_lines = [
        f"{decider_name} has not accepted your anticipated payment.",
        description,
        f"Amount: {amount_gbp}",
    ]
    if ref:
        html_lines.append(f"Reference: {ref}")
    html_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    comment_text = (comment or "").strip()
    if comment_text:
        html_lines.append(f"Comment: {comment_text}")
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(title=f"Hello {staff_name}", lines=html_lines),
    )
    return subject, body, html


def anticipated_payment_amended(
    *,
    firm_name: str,
    staff_name: str,
    editor_name: str,
    poster_name: str,
    case_number: str,
    matter_label: str,
    description: str,
    amount_gbp: str,
    reference: str,
) -> tuple[str, str, str]:
    ref = (reference or "").strip()
    subject = f"Anticipated payment amended - {case_number or matter_label or 'matter'}"
    body_lines = [
        f"Hello {staff_name},",
        "",
        f"{editor_name} has amended an anticipated payment on your matter in Canary.",
        f"It was originally posted by {poster_name}.",
        "",
        description,
        f"Amount: {amount_gbp}",
    ]
    if ref:
        body_lines.append(f"Reference: {ref}")
    body_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    body_lines.append("")
    body_lines.append(f"- {_firm_line(firm_name)}")
    body = "\n".join(body_lines)
    html_lines = [
        f"{editor_name} has amended an anticipated payment originally posted by {poster_name}.",
        description,
        f"Amount: {amount_gbp}",
    ]
    if ref:
        html_lines.append(f"Reference: {ref}")
    html_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(title=f"Hello {staff_name}", lines=html_lines),
    )
    return subject, body, html


def invoice_approved_staff(
    *,
    firm_name: str,
    staff_name: str,
    decider_name: str,
    case_number: str,
    matter_label: str,
    invoice_number: str,
    amount_gbp: str,
) -> tuple[str, str, str]:
    subject = f"Invoice {invoice_number} approved"
    body_lines = [
        f"Hello {staff_name},",
        "",
        f"{decider_name} has approved invoice {invoice_number} in Canary.",
        f"Total: {amount_gbp}",
    ]
    body_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    body_lines.append("")
    body_lines.append(f"- {_firm_line(firm_name)}")
    body = "\n".join(body_lines)
    html_lines = [
        f"{decider_name} has approved invoice {invoice_number}.",
        f"Total: {amount_gbp}",
    ]
    html_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(title=f"Hello {staff_name}", lines=html_lines),
    )
    return subject, body, html


def invoice_rejected_staff(
    *,
    firm_name: str,
    staff_name: str,
    decider_name: str,
    case_number: str,
    matter_label: str,
    invoice_number: str,
    amount_gbp: str,
    comment: str,
) -> tuple[str, str, str]:
    subject = f"Invoice {invoice_number} not approved"
    body_lines = [
        f"Hello {staff_name},",
        "",
        f"{decider_name} has not approved invoice {invoice_number} in Canary.",
        f"Total: {amount_gbp}",
    ]
    body_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    body_lines.extend(_optional_comment_lines(comment))
    body_lines.append("")
    body_lines.append(f"- {_firm_line(firm_name)}")
    body = "\n".join(body_lines)
    html_lines = [
        f"{decider_name} has not approved invoice {invoice_number}.",
        f"Total: {amount_gbp}",
    ]
    html_lines.extend(_matter_lines(case_number=case_number, matter_label=matter_label))
    comment_text = (comment or "").strip()
    if comment_text:
        html_lines.append(f"Comment: {comment_text}")
    html = _html_email_shell(
        firm_name=firm_name,
        inner_html=_html_info_block(title=f"Hello {staff_name}", lines=html_lines),
    )
    return subject, body, html


def casera_search_result_ready(
    *,
    firm_name: str,
    product_name: str,
    matter_label: str = "",
    matter_url: str = "",
    file_count: int = 1,
) -> tuple[str, str, str]:
    """Staff alert when a Casera search result file has landed on the matter."""
    matter = (matter_label or "").strip() or "matter"
    product = (product_name or "").strip() or "Search"
    subject = f"Search result ready - {matter}: {product}"
    files_note = "The result is on the matter in Searches."
    if file_count > 1:
        files_note = f"{file_count} result files are on the matter in Searches."
    next_step = "Open the matter in Canary to review the document(s)."
    body_lines = [
        "A Casera search result is ready.",
        "",
        f"Matter: {matter}",
        f"Search: {product}",
        files_note,
        "",
        next_step,
    ]
    if matter_url:
        body_lines.extend(["", f"Open matter: {matter_url}"])
    body_lines.extend(["", f"- {_firm_line(firm_name)}"])
    body = "\n".join(body_lines)
    html_inner = _html_info_block(
        title="A Casera search result is ready",
        lines=[f"Matter: {matter}", f"Search: {product}", files_note],
    ) + f"<p>{_escape_html(next_step)}</p>"
    if matter_url:
        html_inner += _html_cta_button(matter_url, "Open matter in Canary") + _html_fallback_link(matter_url)
    html = _html_email_shell(firm_name=firm_name, inner_html=html_inner)
    return subject, body, html
