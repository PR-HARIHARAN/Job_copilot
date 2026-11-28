import html
from datetime import datetime, timezone
import resend
from app.config import get_settings


def _score_styles(score: int) -> tuple[str, str, str]:
    """Return (text_color, bg_color, border_color) based on semantic match score."""
    if score >= 80:
        return "#10B981", "rgba(16,185,129,0.12)", "rgba(16,185,129,0.28)"
    if score >= 65:
        return "#38BDF8", "rgba(56,189,248,0.12)", "rgba(56,189,248,0.28)"
    return "#F59E0B", "rgba(245,158,11,0.12)", "rgba(245,158,11,0.28)"


def build_digest_html(jobs: list[dict], frontend_url: str) -> str:
    """Render 'Calm Precision' dark executive HTML digest per email_design.md."""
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
            f'<span style="display:inline-block;font-family:\'JetBrains Mono\',ui-monospace,SFMono-Regular,Menlo,monospace;'
            f'background:rgba(245,158,11,0.10);color:#FDE68A;border:1px solid rgba(245,158,11,0.22);'
            f'border-radius:6px;padding:4px 9px;font-size:12px;font-weight:500;margin:0 6px 6px 0;">'
            f'+ {html.escape(kw)}</span>'
            for kw in visible_kw
        )
        if extra_count > 0:
            keywords_html += (
                f'<span style="display:inline-block;font-family:\'JetBrains Mono\',ui-monospace,monospace;'
                f'background:#18181B;color:#A1A1AA;border:1px solid #27272A;'
                f'border-radius:6px;padding:4px 9px;font-size:12px;margin:0 0 6px 0;">'
                f'+{extra_count} more</span>'
            )

        ats_box = (
            f"""
            <div style="background:rgba(245,158,11,0.04);border:1px solid rgba(245,158,11,0.18);border-radius:12px;padding:14px;margin-top:16px;">
              <div style="font-size:11px;font-weight:600;color:#F59E0B;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:10px;">
                &#9888; MISSING ATS KEYWORDS &mdash; ADD BEFORE APPLYING
              </div>
              <div>{keywords_html}</div>
            </div>
            """
            if keywords_html
            else ""
        )

        cards_html.append(
            f"""
            <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#111114;border:1px solid #27272A;border-radius:16px;margin-bottom:16px;">
              <tr>
                <td style="padding:24px;">
                  <!-- Header Row -->
                  <table width="100%" cellpadding="0" cellspacing="0" border="0">
                    <tr>
                      <td align="left" valign="middle">
                        <span style="display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;background:#18181B;border:1px solid #27272A;border-radius:6px;color:#FAFAFA;font-size:12px;font-weight:700;vertical-align:middle;margin-right:8px;">
                          {monogram}
                        </span>
                        <span style="font-size:12px;font-weight:600;color:#E4E4E7;letter-spacing:0.04em;vertical-align:middle;">
                          {company}
                        </span>
                        <span style="color:#71717A;font-size:12px;margin:0 6px;vertical-align:middle;">&middot;</span>
                        <span style="font-size:12px;font-weight:500;color:#10B981;vertical-align:middle;">
                          &#9679; Verified Open
                        </span>
                      </td>
                      <td align="right" valign="middle">
                        <span style="display:inline-block;font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;background:{score_bg};color:{score_color};border:1px solid {score_border};border-radius:6px;padding:4px 10px;font-size:12px;font-weight:600;">
                          {score}% MATCH
                        </span>
                      </td>
                    </tr>
                  </table>

                  <!-- Job Title -->
                  <h2 style="margin:14px 0 12px 0;font-size:20px;font-weight:600;line-height:1.3;letter-spacing:-0.02em;color:#FAFAFA;">
                    {title}
                  </h2>

                  <!-- Metadata Pills -->
                  <div style="margin-bottom:16px;">
                    <span style="display:inline-block;background:#18181B;border:1px solid #27272A;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:500;color:#D4D4D8;margin:0 6px 6px 0;">
                      &#127760; {location}
                    </span>
                    <span style="display:inline-block;background:#18181B;border:1px solid #27272A;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:500;color:#A1A1AA;margin:0 6px 6px 0;">
                      &#128188; {comp}
                    </span>
                    <span style="display:inline-block;background:#18181B;border:1px solid #27272A;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:500;color:#A1A1AA;margin:0 0 6px 0;">
                      &#128339; {posting_year}
                    </span>
                  </div>

                  <!-- Divider -->
                  <div style="height:1px;background:#27272A;margin-bottom:16px;"></div>

                  <!-- AI Fit Summary -->
                  <div style="font-size:11px;font-weight:600;color:#71717A;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:6px;">
                    AI FIT SUMMARY
                  </div>
                  <p style="margin:0;font-size:14px;line-height:1.6;color:#A1A1AA;">
                    {summary}
                  </p>

                  {ats_box}

                  <!-- Action Footer -->
                  <div style="margin-top:20px;">
                    <a href="{deep_link}" style="display:inline-block;background:#FAFAFA;color:#09090B;text-decoration:none;border-radius:10px;padding:11px 18px;font-size:14px;font-weight:600;letter-spacing:-0.01em;margin:0 8px 8px 0;">
                      &#10024; Open Copilot &amp; Draft Answers &rarr;
                    </a>
                    <a href="{apply_url}" style="display:inline-block;background:transparent;color:#E4E4E7;text-decoration:none;border:1px solid #27272A;border-radius:10px;padding:10px 16px;font-size:14px;font-weight:500;margin:0 0 8px 0;">
                      Direct Apply &#8599;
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
      <body style="margin:0;padding:24px 16px;background:#09090B;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#FAFAFA;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td align="center">
              <table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
                <tr>
                  <td>
                    <!-- Hero Digest Header -->
                    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#111114;border:1px solid #27272A;border-top:2px solid #6366F1;border-radius:16px;margin-bottom:16px;">
                      <tr>
                        <td style="padding:24px;">
                          <table width="100%" cellpadding="0" cellspacing="0" border="0">
                            <tr>
                              <td align="left" style="font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#A1A1AA;">
                                <span style="color:#F43F5E;margin-right:6px;">&#9679;</span> HIGH-PRIORITY DIGEST &middot; {date_label}
                              </td>
                              <td align="right">
                                <span style="display:inline-block;font-family:'JetBrains Mono',ui-monospace,monospace;background:#18181B;border:1px solid #27272A;border-radius:999px;padding:3px 10px;font-size:11px;font-weight:600;color:#E4E4E7;">
                                  {len(jobs)} NEW {role_word.upper()}
                                </span>
                              </td>
                            </tr>
                          </table>
                          <h1 style="margin:12px 0 6px 0;font-size:24px;font-weight:700;line-height:1.25;letter-spacing:-0.025em;color:#FAFAFA;">
                            {len(jobs)} High-Priority {role_word} Found Today
                          </h1>
                          <p style="margin:0;font-size:13px;line-height:1.5;color:#A1A1AA;">
                            Verified open postings matched to your resume. Apply early before cohorts close.
                          </p>
                        </td>
                      </tr>
                    </table>

                    {body_cards}

                    <p style="text-align:center;font-size:11px;color:#71717A;margin-top:20px;">
                      Job Copilot &middot; Automated Career Intelligence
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


def send_daily_digest_email(to_email: str, jobs: list[dict], frontend_url: str) -> str:
    """Send the Calm Precision HTML digest via Resend and return a status string."""
    settings = get_settings()
    if not settings.RESEND_API_KEY:
        return "skipped_no_api_key"
    if not to_email:
        return "skipped_no_recipient"
    if not jobs:
        return "skipped_no_jobs"

    resend.api_key = settings.RESEND_API_KEY
    html_body = build_digest_html(jobs, frontend_url)
    role_word = "Role" if len(jobs) == 1 else "Roles"
    resend.Emails.send(
        {
            "from": settings.FROM_EMAIL,
            "to": [to_email],
            "subject": f"{len(jobs)} High-Priority {role_word} Matched Today",
            "html": html_body,
        }
    )
    return "sent"
