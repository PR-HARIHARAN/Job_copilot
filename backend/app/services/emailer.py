import html
from datetime import datetime, timezone
import resend
from app.config import get_settings


def _score_styles(score: int) -> tuple[str, str, str]:
    """Return (text_color, bg_color, border_color) harmonized with Origin palette."""
    if score >= 80:
        return "#0f766e", "#f0fdfa", "#99f6e4"
    if score >= 65:
        return "#045991", "#eef6fb", "#bcd1de"
    return "#b45309", "#fffbeb", "#fde68a"


def build_digest_html(jobs: list[dict], frontend_url: str) -> str:
    """Render Origin-inspired cerulean sky & editorial serif HTML digest."""
    base_url = frontend_url.rstrip("/")
    date_label = datetime.now(timezone.utc).strftime("%b %d").upper()
    cards_html = []

    for job in jobs:
        job_id = html.escape(str(job.get("id", "")))
        title = html.escape(str(job.get("title", "Role")))
        company_raw = str(job.get("company") or "Company").strip()
        company = html.escape(company_raw.upper())
        monogram = html.escape(company_raw[:1].upper() if company_raw else "C")
        score = int(job.get("match_score", 0))
        comp = html.escape(str(job.get("compensation") or "Not disclosed"))
        location = html.escape(str(job.get("location") or "Remote"))
        posting_year = html.escape(str(job.get("posting_year") or "Recently posted"))
        summary = html.escape(str(job.get("summary", "")))
        missing = [str(k) for k in (job.get("missing_keywords") or []) if str(k).strip()]
        apply_url = html.escape(str(job.get("url") or f"{base_url}/jobs/{job_id}"))
        deep_link = f"{base_url}/jobs/{job_id}"

        score_color, score_bg, score_border = _score_styles(score)

        visible_kw = missing[:6]
        extra_count = max(0, len(missing) - 6)
        keywords_html = "".join(
            f'<span style="display:inline-block;font-family:\'Roboto Mono\',ui-monospace,SFMono-Regular,Menlo,monospace;'
            f'background:#ffffff;color:#b45309;border:1px solid #fde68a;'
            f'border-radius:999px;padding:4px 10px;font-size:11px;font-weight:500;margin:0 6px 6px 0;">'
            f'+ {html.escape(kw)}</span>'
            for kw in visible_kw
        )
        if extra_count > 0:
            keywords_html += (
                f'<span style="display:inline-block;font-family:\'Roboto Mono\',ui-monospace,monospace;'
                f'background:#f0f5f9;color:#4d6478;border:1px solid #bcd1de;'
                f'border-radius:999px;padding:4px 10px;font-size:11px;margin:0 0 6px 0;">'
                f'+{extra_count} more</span>'
            )

        ats_box = (
            f"""
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:14px;padding:14px;margin-top:16px;">
              <div style="font-family:'Roboto Mono',ui-monospace,monospace;font-size:11px;font-weight:600;color:#b45309;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:10px;">
                MISSING ATS KEYWORDS &mdash; ADD BEFORE APPLYING
              </div>
              <div>{keywords_html}</div>
            </div>
            """
            if keywords_html
            else ""
        )

        cards_html.append(
            f"""
            <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;border:1px solid #bcd1de;border-radius:20px;margin-bottom:16px;">
              <tr>
                <td style="padding:26px;">
                  <!-- Header Row -->
                  <table width="100%" cellpadding="0" cellspacing="0" border="0">
                    <tr>
                      <td align="left" valign="middle">
                        <span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;background:#045991;border-radius:999px;color:#ffffff;font-family:Georgia,'Times New Roman',serif;font-size:13px;font-weight:500;vertical-align:middle;margin-right:8px;">
                          {monogram}
                        </span>
                        <span style="font-family:'Roboto Mono',ui-monospace,monospace;font-size:11px;font-weight:500;color:#4d6478;letter-spacing:0.06em;vertical-align:middle;">
                          {company}
                        </span>
                        <span style="color:#84b4cc;font-size:12px;margin:0 6px;vertical-align:middle;">&middot;</span>
                        <span style="font-size:12px;font-weight:600;color:#0f766e;vertical-align:middle;">
                          &#9679; Verified Open
                        </span>
                      </td>
                      <td align="right" valign="middle">
                        <span style="display:inline-block;font-family:'Roboto Mono',ui-monospace,SFMono-Regular,Menlo,monospace;background:{score_bg};color:{score_color};border:1px solid {score_border};border-radius:999px;padding:4px 12px;font-size:11px;font-weight:600;">
                          {score}% MATCH
                        </span>
                      </td>
                    </tr>
                  </table>

                  <!-- Job Title (Editorial Serif) -->
                  <h2 style="margin:14px 0 12px 0;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:400;line-height:1.2;letter-spacing:-0.01em;color:#0b1926;">
                    {title}
                  </h2>

                  <!-- Metadata Pills -->
                  <div style="margin-bottom:16px;">
                    <span style="display:inline-block;background:#f0f5f9;border:1px solid #bcd1de;border-radius:999px;padding:4px 11px;font-size:12px;font-weight:500;color:#0b1926;margin:0 6px 6px 0;">
                      {location}
                    </span>
                    <span style="display:inline-block;background:#f0f5f9;border:1px solid #bcd1de;border-radius:999px;padding:4px 11px;font-size:12px;font-weight:500;color:#4d6478;margin:0 6px 6px 0;">
                      {comp}
                    </span>
                    <span style="display:inline-block;background:#f0f5f9;border:1px solid #bcd1de;border-radius:999px;padding:4px 11px;font-size:12px;font-weight:500;color:#4d6478;margin:0 0 6px 0;">
                      {posting_year}
                    </span>
                  </div>

                  <!-- Divider -->
                  <div style="height:1px;background:#e2ecf3;margin-bottom:16px;"></div>

                  <!-- AI Fit Summary -->
                  <div style="font-family:'Roboto Mono',ui-monospace,monospace;font-size:11px;font-weight:500;color:#658ba5;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">
                    AI FIT SUMMARY
                  </div>
                  <p style="margin:0;font-size:14px;line-height:1.6;color:#4d6478;">
                    {summary}
                  </p>

                  {ats_box}

                  <!-- Action Footer -->
                  <div style="margin-top:22px;">
                    <a href="{deep_link}" style="display:inline-block;background:#045991;color:#ffffff;text-decoration:none;border-radius:999px;padding:11px 20px;font-family:'Roboto Mono',ui-monospace,monospace;font-size:12px;font-weight:500;letter-spacing:0.05em;text-transform:uppercase;margin:0 8px 8px 0;">
                      OPEN COPILOT &amp; TAILOR &rarr;
                    </a>
                    <a href="{apply_url}" style="display:inline-block;background:#ffffff;color:#045991;text-decoration:none;border:1px solid #658ba5;border-radius:999px;padding:10px 18px;font-family:'Roboto Mono',ui-monospace,monospace;font-size:12px;font-weight:500;letter-spacing:0.05em;text-transform:uppercase;margin:0 0 8px 0;">
                      DIRECT APPLY &#8599;
                    </a>
                  </div>
                </td>
              </tr>
            </table>
            """
        )

    body_cards = "\n".join(cards_html)
    role_word = "Role" if len(jobs) == 1 else "Roles"
    return f"""
    <!DOCTYPE html>
    <html>
      <body style="margin:0;padding:28px 16px;background:#f6f9fc;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#0b1926;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td align="center">
              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
                <tr>
                  <td>
                    <!-- Origin Cerulean Sky Marquee Hero -->
                    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(180deg, #045991 0%, #0c649c 62%, #84b4cc 100%);background-color:#0c649c;border-radius:24px;margin-bottom:20px;">
                      <tr>
                        <td align="center" style="padding:34px 26px;">
                          <div style="display:inline-block;font-family:'Roboto Mono',ui-monospace,monospace;background:rgba(255,255,255,0.16);border:1px solid rgba(255,255,255,0.35);border-radius:999px;padding:5px 14px;font-size:11px;font-weight:500;letter-spacing:0.06em;text-transform:uppercase;color:#ffffff;margin-bottom:16px;">
                            PROACTIVE DIGEST &middot; {date_label} &middot; {len(jobs)} {role_word.upper()}
                          </div>
                          <h1 style="margin:0 0 10px 0;font-family:Georgia,'Times New Roman',serif;font-size:34px;font-weight:300;line-height:1.15;letter-spacing:-0.01em;color:#ffffff;">
                            {len(jobs)} High-Priority {role_word} Found Today
                          </h1>
                          <p style="margin:0 auto;max-width:440px;font-size:14px;line-height:1.55;color:rgba(255,255,255,0.88);">
                            Verified open postings matched to your master resume and Knowledge Base. Apply early before cohorts close.
                          </p>
                        </td>
                      </tr>
                    </table>

                    {body_cards}

                    <p style="text-align:center;font-family:'Roboto Mono',ui-monospace,monospace;font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:#658ba5;margin-top:20px;">
                      Job Copilot &middot; Proactive AI Career Studio
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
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
    msg["From"] = f"Job Copilot <{smtp_email}>"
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
) -> str:
    """Send the Origin-styled HTML digest via the user's Gmail SMTP or Resend key."""
    if not to_email:
        return "skipped_no_recipient"
    if not jobs:
        return "skipped_no_jobs"

    settings = get_settings()
    html_body = build_digest_html(jobs, frontend_url)
    role_word = "Role" if len(jobs) == 1 else "Roles"
    subject = f"{len(jobs)} High-Priority {role_word} Matched Today"

    if keys and keys.email_provider == "smtp" and keys.smtp_email and keys.smtp_app_password:
        return _send_via_gmail_smtp(
            smtp_email=keys.smtp_email,
            smtp_app_password=keys.smtp_app_password,
            to_email=to_email,
            subject=subject,
            html_body=html_body,
        )

    resend_key = (keys.resend_api_key if keys else "") or settings.RESEND_API_KEY
    from_email = (keys.from_email if keys else "") or settings.FROM_EMAIL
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

    resend.api_key = resend_key
    resend.Emails.send(
        {
            "from": from_email,
            "to": [to_email],
            "subject": subject,
            "html": html_body,
        }
    )
    return "sent_resend"
