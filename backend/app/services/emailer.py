import html
from datetime import datetime, timezone
from urllib.parse import quote, urlsplit

import httpx


FONT = "Inter,'Segoe UI',Arial,sans-serif"
DISPLAY = "Georgia,'Times New Roman',serif"
MONO = "'Cascadia Code',Consolas,monospace"
TEXT = "#ededee"
MUTED = "#a5a5ad"
CANVAS = "#151519"
SURFACE = "#222226"
LINE = "#37373d"
BLUE = "#8db8f7"
ACTION_WASH = "#253348"


def _pill(text: str, ink: str = MUTED, background: str = "#29292e") -> str:
    return (
        f'<span style="display:inline-block;background-color:{background};color:{ink};'
        f'border:1px solid {LINE};border-radius:999px;padding:5px 11px;margin:0 6px 6px 0;font-size:12px;">'
        f'{html.escape(text)}</span>'
    )


def _safe_posting_url(raw: str) -> str | None:
    try:
        url = urlsplit(raw)
        if url.scheme in ("https", "http") and url.hostname and not url.username and not url.password:
            return html.escape(raw, quote=True)
    except ValueError:
        pass
    return None


def _job_card(job: dict, base_url: str, *, preview: bool) -> str:
    job_id = quote(str(job.get("id") or ""), safe="")
    workspace_url = html.escape(f"{base_url}/jobs/{job_id}" if job_id else f"{base_url}/scraped", quote=True)
    posting_url = _safe_posting_url(str(job.get("url") or ""))
    title = html.escape(str(job.get("title") or "Role"))
    company_name = str(job.get("company") or "Company").strip() or "Company"
    company = html.escape(company_name.upper())
    initial = html.escape(company_name[0].upper())
    score = int(job.get("match_score") or 0)
    score_ink, score_surface = (
        ("#a8d8ba", "#21392f") if score >= 80 else
        (BLUE, ACTION_WASH) if score >= 65 else ("#efcc94", "#3b3022")
    )
    score_pill = _pill(f"{score}% MATCH", score_ink, score_surface)
    metadata = "".join(
        _pill(str(value)) for value in (job.get("location"), job.get("compensation"), job.get("posting_year"))
        if value and value != "Not listed"
    )
    summary = html.escape(str(job.get("why_match") or job.get("summary") or ""))
    fit = f"""
      <p style="margin:0 0 8px;color:{BLUE};font:12px {MONO};letter-spacing:.05em;">AI FIT SUMMARY</p>
      <p style="margin:0 0 18px;color:{TEXT};font-size:15px;line-height:1.65;">{summary}</p>
    """ if summary else ""
    keywords = [str(word).strip() for word in job.get("missing_keywords") or [] if str(word).strip()]
    keyword_pills = "".join(_pill(word, "#efcc94", "#3b3022") for word in keywords[:6])
    if len(keywords) > 6:
        keyword_pills += _pill(f"+{len(keywords) - 6} more")
    gaps = f"""
      <div style="margin:0 0 16px;padding:13px 14px;background-color:#2d2723;border:1px solid #594934;border-radius:12px;">
        <p style="margin:0 0 8px;color:#efcc94;font:12px {MONO};letter-spacing:.04em;">MISSING ATS KEYWORDS</p>
        <div>{keyword_pills}</div>
      </div>
    """ if keyword_pills else ""
    status = "" if preview else " &nbsp; <span style='color:#a8d8ba;'>&#9679; Verified Open</span>"
    posting_link = f"""
      <a href="{posting_url}" style="display:inline-block;margin:0 0 8px;padding:9px 12px;border:1px solid {LINE};
        border-radius:999px;color:{BLUE};text-decoration:none;font:12px {MONO};">VIEW ORIGINAL POSTING &#8599;</a>
    """ if posting_url else ""
    return f"""
      <tr><td style="padding:0 0 20px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="{SURFACE}"
          style="background-color:{SURFACE};border:1px solid {LINE};border-radius:20px;">
          <tr><td style="padding:26px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td valign="top" style="padding:0 8px 0 0;color:{MUTED};font-size:13px;line-height:1.5;">
                  <span style="display:inline-block;background-color:{ACTION_WASH};color:{BLUE};border-radius:999px;
                    text-align:center;line-height:28px;width:28px;font:700 14px/28px {DISPLAY};margin-right:8px;">{initial}</span>
                  <span style="font:12px {MONO};letter-spacing:.07em;">{company}</span>{status}
                </td>
                <td align="right" valign="top" style="white-space:nowrap;">{score_pill}</td>
              </tr>
            </table>
            <h2 style="margin:15px 0 13px;color:{TEXT};font:400 27px/1.24 {DISPLAY};">{title}</h2>
            <div style="margin:0 0 14px;">{metadata}</div>
            <div style="border-top:1px solid {LINE};padding-top:17px;">{fit}{gaps}</div>
            <a href="{workspace_url}" style="display:inline-block;margin:0 8px 8px 0;padding:11px 15px;
              background-color:{BLUE};color:#14243a;border-radius:999px;text-decoration:none;
              font:600 12px {MONO};">OPEN COPILOT &amp; TAILOR &rarr;</a>
            {posting_link}
          </td></tr>
        </table>
      </td></tr>
    """


def build_digest_html(jobs: list[dict], frontend_url: str, *, preview: bool = False) -> str:
    """Render the JobCopilot digest with inline styles for email clients."""
    base_url = frontend_url.rstrip("/")
    cards = "".join(_job_card(job, base_url, preview=preview) for job in jobs)
    date_label = datetime.now(timezone.utc).strftime("%b %d").upper()
    role_word = "Role" if len(jobs) == 1 else "Roles"
    heading = f"{len(jobs)} Recent Matching {role_word}" if preview else f"{len(jobs)} High-Priority {role_word} Found Today"
    subtitle = (
        "A preview using recent matches from your Jobs list."
        if preview else "Verified open postings matched to your master resume and Knowledge Base."
    )
    label = "Digest preview" if preview else "Proactive digest"
    jobs_url = html.escape(f"{base_url}/scraped", quote=True)
    return f"""
    <!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>@media only screen and (max-width:480px) {{ .digest-hero {{ padding:24px 16px !important; }} .digest-heading {{ font-size:30px !important; }} }}</style>
        <title>JobCopilot {label}</title>
      </head>
      <body bgcolor="{CANVAS}" style="margin:0;padding:0;background-color:{CANVAS};color:{TEXT};font-family:{FONT};">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="{CANVAS}">
          <tr><td align="center" style="padding:24px 12px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:660px;">
              <tr><td align="center" class="digest-hero" bgcolor="{ACTION_WASH}"
                style="padding:34px 26px;background-color:{ACTION_WASH};
                  background-image:linear-gradient(180deg,#222226 0%,{ACTION_WASH} 70%,#344b69 100%);
                  border:1px solid #627fa8;border-radius:24px;">
                <p style="display:inline-block;margin:0 0 17px;padding:6px 13px;border:1px solid #627fa8;
                  border-radius:999px;background-color:{ACTION_WASH};color:{TEXT};font:12px {MONO};
                  letter-spacing:.04em;text-transform:uppercase;">{label} &middot; {date_label} &middot; {len(jobs)} {role_word}</p>
                <h1 class="digest-heading" style="margin:0 0 11px;color:{TEXT};font:400 37px/1.16 {DISPLAY};">{heading}</h1>
                <p style="margin:0 auto;max-width:490px;color:{TEXT};font-size:15px;line-height:1.55;">{subtitle}</p>
              </td></tr>
              <tr><td height="22" style="font-size:0;line-height:0;">&nbsp;</td></tr>
              {cards}
              <tr><td align="center" style="padding:4px 0 8px;font-size:13px;">
                <a href="{jobs_url}" style="color:{BLUE};text-decoration:underline;">View all jobs in JobCopilot</a>
              </td></tr>
            </table>
          </td></tr>
        </table>
      </body>
    </html>
    """


def _send_via_gmail_smtp(
    smtp_email: str,
    smtp_app_password: str,
    to_email: str,
    subject: str,
    html_body: str,
) -> str:
    """Send HTML email directly from the user's personal Gmail via STARTTLS."""
    import smtplib
    from email.message import EmailMessage

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"JobCopilot <{smtp_email}>"
    msg["To"] = to_email
    msg.set_content("View this job digest in an HTML-capable email client.")
    msg.add_alternative(html_body, subtype="html")

    with smtplib.SMTP("smtp.gmail.com", 587, timeout=25) as server:
        server.starttls()
        server.login(smtp_email, smtp_app_password)
        server.send_message(msg)
    return "sent_smtp"


def send_daily_digest_email(
    to_email: str,
    jobs: list[dict],
    frontend_url: str,
    keys: "UserRuntimeKeys | None" = None,
    *,
    preview: bool = False,
    idempotency_key: str = "",
) -> str:
    """Send the JobCopilot digest via the user's Gmail SMTP or Resend key."""
    if not to_email:
        return "skipped_no_recipient"
    if not jobs:
        return "skipped_no_jobs"

    html_body = build_digest_html(jobs, frontend_url, preview=preview)
    role_word = "Role" if len(jobs) == 1 else "Roles"
    subject = f"JobCopilot digest · {len(jobs)} matching {role_word.lower()}"
    if preview:
        subject = f"Preview: {subject}"

    if keys and keys.email_provider == "smtp" and keys.smtp_email and keys.smtp_app_password:
        return _send_via_gmail_smtp(
            smtp_email=keys.smtp_email,
            smtp_app_password=keys.smtp_app_password,
            to_email=to_email,
            subject=subject,
            html_body=html_body,
        )

    resend_key = keys.resend_api_key if keys else ""
    from_email = (keys.from_email if keys else "") or "JobCopilot <onboarding@resend.dev>"
    if not resend_key:
        if keys and keys.smtp_email and keys.smtp_app_password:
            return _send_via_gmail_smtp(
                smtp_email=keys.smtp_email,
                smtp_app_password=keys.smtp_app_password,
                to_email=to_email,
                subject=subject,
                html_body=html_body,
            )
        return "skipped_no_email_credentials"

    # The SDK's global API key is shared by concurrent worker threads.
    headers = {"Authorization": f"Bearer {resend_key}"}
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    response = httpx.post(
        "https://api.resend.com/emails",
        headers=headers,
        timeout=20,
        json={
            "from": from_email,
            "to": [to_email],
            "subject": subject,
            "html": html_body,
        },
    )
    response.raise_for_status()
    return "sent_resend"
