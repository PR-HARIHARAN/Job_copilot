import io
import json
import logging
import pathlib
import re
import tempfile
from typing import Any, Literal, get_origin
from pydantic import BaseModel, Field, model_validator
from pypdf import PdfReader
from rendercv.renderer.pdf_png import generate_pdf
from rendercv.renderer.typst import generate_typst
from rendercv.schema.rendercv_model_builder import build_rendercv_model_from_commented_map

logger = logging.getLogger(__name__)

SupportedTheme = Literal[
    "engineeringresumes",
    "classic",
    "engineeringclassic",
    "sb2nov",
    "harvard",
]

VALID_THEMES: tuple[SupportedTheme, ...] = (
    "engineeringresumes",
    "classic",
    "engineeringclassic",
    "sb2nov",
    "harvard",
)

MASTER_CV_FORMAT = "rendercv_master_v1"

GITHUB_REPO_RE = re.compile(r"https?://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", re.I)


def extract_github_url(text: str) -> str:
    """Extract the first GitHub repository URL from a Knowledge Base entry."""
    match = GITHUB_REPO_RE.search(text or "")
    return match.group(0).rstrip(".,);]") if match else ""


class CleanSchemaModel(BaseModel):
    """Coerces LLM JSON quirks (nulls, list-where-str-expected, str-where-list-expected) safely."""

    @model_validator(mode="before")
    @classmethod
    def _coerce_llm_quirks(cls, raw: Any) -> Any:
        if not isinstance(raw, dict):
            return raw
        cleaned = dict(raw)
        for name, field in cls.model_fields.items():
            origin = get_origin(field.annotation)
            is_list = origin is list or field.annotation is list
            val = cleaned.get(name)

            if val is None:
                if is_list:
                    cleaned[name] = []
                elif field.annotation is str:
                    cleaned[name] = ""
                continue

            if field.annotation is str and isinstance(val, list):
                cleaned[name] = ", ".join(str(x).strip() for x in val if x is not None and str(x).strip())
            elif field.annotation is str and not isinstance(val, str):
                cleaned[name] = str(val)
            elif is_list and isinstance(val, str):
                cleaned[name] = [s.strip() for s in val.splitlines() if s.strip()] if val.strip() else []
            elif is_list and isinstance(val, list):
                cleaned[name] = [x for x in val if x is not None]
        return cleaned


class StructuredEducation(CleanSchemaModel):
    institution: str = Field(description="School or university name verbatim from user's resume.")
    area: str = Field(default="", description="Field of study / major.")
    degree: str = Field(default="", description="Degree type (e.g., B.Tech, B.S., M.S.).")
    date: str = Field(default="", description="Exact graduation/date range string.")
    location: str = Field(default="")
    highlights: list[str] = Field(default_factory=list, description="GPA/CGPA and relevant coursework.")


class StructuredExperience(CleanSchemaModel):
    company: str = Field(description="Employer/company name verbatim from user's resume.")
    position: str = Field(description="Role title verbatim from user's resume.")
    date: str = Field(default="", description="Exact employment date string.")
    location: str = Field(default="")
    highlights: list[str] = Field(default_factory=list, description="Achievement bullets (supports Markdown **bold**).")


class StructuredProject(CleanSchemaModel):
    name: str = Field(description="Clean project title without raw URLs or full tech stack crammed inside.")
    github_url: str = Field(default="", description="GitHub repository URL for clickable redirect link.")
    live_url: str = Field(default="", description="Optional deployed demo, PyPI, or docs URL.")
    tech_stack: str = Field(default="", description="Concise comma-separated technologies (rendered cleanly inline below title).")
    date: str = Field(default="", description="Optional short year/date (e.g. '2025').")
    summary: str = Field(default="", description="Optional concise 1-line summary sentence.")
    highlights: list[str] = Field(default_factory=list, description="2-3 metric-rich bullets grounded strictly in Knowledge Base / resume.")


class StructuredSkillRow(CleanSchemaModel):
    label: str = Field(description="Category label (e.g., Languages, AI Infrastructure, Backend & Cloud).")
    details: str = Field(description="Comma-separated skills in that category.")


class StructuredResumeData(CleanSchemaModel):
    name: str = Field(default="Candidate Name", description="Candidate full name.")
    headline: str = Field(default="", description="Target or current concise title (e.g., AI/ML Engineer).")
    location: str = Field(default="")
    email: str = Field(default="")
    phone: str = Field(default="")
    website: str = Field(default="")
    github_username: str = Field(default="")
    linkedin_username: str = Field(default="")
    extra_links: list[str] = Field(default_factory=list, description="Additional URLs such as LeetCode or Portfolio.")
    education: list[StructuredEducation] = Field(default_factory=list)
    experience: list[StructuredExperience] = Field(default_factory=list)
    projects: list[StructuredProject] = Field(
        default_factory=list,
        description="Selected/tailored projects prioritized from the Knowledge Base to match the target JD.",
    )
    achievements_and_opensource: list[str] = Field(
        default_factory=list,
        description="Achievements, certifications, or open-source bullets.",
    )
    skills: list[StructuredSkillRow] = Field(default_factory=list)


def _normalize_url(url: str) -> str:
    clean = (url or "").strip()
    if not clean:
        return ""
    if not re.match(r"^https?://", clean, re.I):
        return f"https://{clean}"
    return clean


def _normalize_username(val: str) -> str:
    clean = (val or "").strip().split("?", 1)[0].split("#", 1)[0].rstrip("/").lstrip("@")
    if not clean:
        return ""
    if "/" in clean:
        return clean.rsplit("/", 1)[-1]
    return clean


def _format_project_entry(pr: StructuredProject) -> dict:
    """Format a project entry cleanly so links sit right-aligned and tech stack never wraps clumsily."""
    right_links: list[str] = []
    gh = _normalize_url(pr.github_url)
    live = _normalize_url(pr.live_url)
    if gh:
        right_links.append(f"[GitHub]({gh})")
    if live:
        right_links.append(f"[Live]({live})")
    if pr.date.strip():
        right_links.append(pr.date.strip())

    summary_parts: list[str] = []
    if pr.tech_stack.strip():
        summary_parts.append(f"*Tech Stack: {pr.tech_stack.strip()}*")
    if pr.summary.strip():
        summary_parts.append(pr.summary.strip())

    entry: dict = {"name": pr.name.strip() or "Project"}
    if right_links:
        entry["date"] = " | ".join(right_links)
    if summary_parts:
        entry["summary"] = " — ".join(summary_parts)
    if pr.highlights:
        cleaned_hl = [h.strip() for h in pr.highlights if h.strip()]
        if cleaned_hl:
            entry["highlights"] = cleaned_hl
    return entry


_OPENSOURCE_RE = re.compile(
    r"\b(open[\s-]?source|opensource|github\s*issue|pull\s*request|pr\s*#|contributed\s+to|pandas)\b",
    re.I,
)


def order_achievements_opensource_first(items: list[str]) -> list[str]:
    """Place Open Source contribution bullet(s) first, followed by Achievements & Certifications."""
    cleaned = [item.strip() for item in (items or []) if item and item.strip()]
    os_items = [item for item in cleaned if _OPENSOURCE_RE.search(item)]
    other_items = [item for item in cleaned if not _OPENSOURCE_RE.search(item)]
    return os_items + other_items


def _build_cv_dict(data: StructuredResumeData) -> dict:
    """Convert StructuredResumeData into a validated RenderCV `cv` dictionary."""
    cv: dict = {
        "name": (data.name or "Candidate").strip(),
    }
    if data.headline.strip():
        cv["headline"] = data.headline.strip()
    if data.location.strip():
        cv["location"] = data.location.strip()
    email_clean = data.email.strip()
    if email_clean and "@" in email_clean and "." in email_clean.split("@", 1)[-1]:
        cv["email"] = email_clean

    custom_connections: list[dict] = []
    phone_raw = (data.phone or "").strip()
    if phone_raw:
        try:
            import phonenumbers

            parsed_num = phonenumbers.parse(phone_raw, None if phone_raw.startswith("+") else "US")
            if phonenumbers.is_valid_number(parsed_num):
                cv["phone"] = phonenumbers.format_number(
                    parsed_num, phonenumbers.PhoneNumberFormat.INTERNATIONAL
                )
        except Exception:
            if not data.location.strip():
                cv["location"] = phone_raw

    social_networks: list[dict] = []
    gh = _normalize_username(data.github_username)
    li = _normalize_username(data.linkedin_username)
    if gh:
        social_networks.append({"network": "GitHub", "username": gh})
    if li:
        social_networks.append({"network": "LinkedIn", "username": li})
    if social_networks:
        cv["social_networks"] = social_networks

    site = _normalize_url(data.website)
    if site:
        cv["website"] = site

    for extra in data.extra_links[:3]:
        u = _normalize_url(extra)
        if not u:
            continue
        label = re.sub(r"^https?://(?:www\.)?", "", u).rstrip("/")
        custom_connections.append(
            {
                "placeholder": label,
                "url": u,
                "fontawesome_icon": "link",
            }
        )
    if custom_connections:
        cv["custom_connections"] = custom_connections

    sections: dict = {}

    if data.education:
        edu_entries: list[dict] = []
        for ed in data.education:
            inst = ed.institution.strip()
            if not inst:
                continue
            area_val = ed.area.strip()
            degree_val = ed.degree.strip()
            # RenderCV EducationEntry requires `area`; if only degree (e.g. HSC) was entered, promote it to `area`
            if not area_val:
                if degree_val:
                    area_val = degree_val
                    degree_val = ""
                else:
                    area_val = "General Studies"
            entry: dict = {"institution": inst, "area": area_val}
            if degree_val:
                entry["degree"] = degree_val
            if ed.date.strip():
                entry["date"] = ed.date.strip()
            if ed.location.strip():
                entry["location"] = ed.location.strip()
            hl = [h.strip() for h in ed.highlights if h.strip()]
            if hl:
                entry["highlights"] = hl
            edu_entries.append(entry)
        if edu_entries:
            sections["education"] = edu_entries

    if data.experience:
        exp_entries = [
            {
                "company": ex.company.strip() or "Independent",
                "position": ex.position.strip() or "Contributor",
                **({"date": ex.date.strip()} if ex.date.strip() else {}),
                **({"location": ex.location.strip()} if ex.location.strip() else {}),
                **({"highlights": [h.strip() for h in ex.highlights if h.strip()]} if any(h.strip() for h in ex.highlights) else {}),
            }
            for ex in data.experience
            if ex.company.strip() or ex.position.strip()
        ]
        if exp_entries:
            sections["experience"] = exp_entries

    if data.projects:
        proj_entries = [_format_project_entry(pr) for pr in data.projects if pr.name.strip()]
        if proj_entries:
            sections["projects"] = proj_entries

    if data.skills:
        skill_entries = [
            {"label": sk.label.strip(), "details": sk.details.strip()}
            for sk in data.skills
            if sk.label.strip() and sk.details.strip()
        ]
        if skill_entries:
            sections["skills"] = skill_entries

    if data.achievements_and_opensource:
        ordered_ach = order_achievements_opensource_first(data.achievements_and_opensource)
        ach_entries = [{"bullet": item} for item in ordered_ach]
        if ach_entries:
            sections["achievements_&_certifications"] = ach_entries

    cv["sections"] = sections
    return cv


DENSITY_TIERS = ("standard", "compact", "tight", "ultra")

_DENSITY_SPECS: dict[str, dict[str, str]] = {
    "standard": {
        "margin_v": "0.35in",
        "margin_h": "0.42in",
        "line_spacing": "0.50em",
        "body": "9.8pt",
        "name": "22pt",
        "headline": "9.5pt",
        "connections": "9pt",
        "section_titles": "1.12em",
        "below_name": "0.16cm",
        "below_headline": "0.12cm",
        "below_connections": "0.20cm",
        "sec_above": "0.22cm",
        "sec_below": "0.12cm",
        "between_entries": "0.16cm",
        "between_text": "0.07cm",
        "hl_above": "0.04cm",
        "hl_between": "0.04cm",
    },
    "compact": {
        "margin_v": "0.28in",
        "margin_h": "0.36in",
        "line_spacing": "0.43em",
        "body": "9.2pt",
        "name": "20pt",
        "headline": "9pt",
        "connections": "8.5pt",
        "section_titles": "1.08em",
        "below_name": "0.12cm",
        "below_headline": "0.09cm",
        "below_connections": "0.15cm",
        "sec_above": "0.16cm",
        "sec_below": "0.09cm",
        "between_entries": "0.11cm",
        "between_text": "0.05cm",
        "hl_above": "0.03cm",
        "hl_between": "0.025cm",
    },
    "tight": {
        "margin_v": "0.23in",
        "margin_h": "0.32in",
        "line_spacing": "0.38em",
        "body": "8.7pt",
        "name": "18pt",
        "headline": "8.5pt",
        "connections": "8pt",
        "section_titles": "1.05em",
        "below_name": "0.10cm",
        "below_headline": "0.07cm",
        "below_connections": "0.12cm",
        "sec_above": "0.13cm",
        "sec_below": "0.07cm",
        "between_entries": "0.08cm",
        "between_text": "0.04cm",
        "hl_above": "0.02cm",
        "hl_between": "0.02cm",
    },
    "ultra": {
        "margin_v": "0.19in",
        "margin_h": "0.28in",
        "line_spacing": "0.34em",
        "body": "8.2pt",
        "name": "16.5pt",
        "headline": "8pt",
        "connections": "7.8pt",
        "section_titles": "1.02em",
        "below_name": "0.08cm",
        "below_headline": "0.05cm",
        "below_connections": "0.09cm",
        "sec_above": "0.10cm",
        "sec_below": "0.05cm",
        "between_entries": "0.06cm",
        "between_text": "0.03cm",
        "hl_above": "0.015cm",
        "hl_between": "0.015cm",
    },
}


def build_rendercv_dict(
    data: StructuredResumeData,
    theme: SupportedTheme = "engineeringresumes",
    compact: bool = False,
    density: str | None = None,
) -> dict:
    """Assemble full RenderCV dictionary using Formal ATS-clean design parameters (A4 portrait)."""
    safe_theme: SupportedTheme = theme if theme in VALID_THEMES else "engineeringresumes"
    tier = density if density in _DENSITY_SPECS else ("compact" if compact else "standard")
    spec = _DENSITY_SPECS[tier]

    use_navy = safe_theme in ("classic", "engineeringclassic")
    accent = "rgb(0, 79, 144)" if use_navy else "rgb(0, 0, 0)"
    link_color = "rgb(0, 79, 144)"

    design: dict = {
        "theme": safe_theme,
        "page": {
            "size": "a4",
            "top_margin": spec["margin_v"],
            "bottom_margin": spec["margin_v"],
            "left_margin": spec["margin_h"],
            "right_margin": spec["margin_h"],
            "show_footer": False,
            "show_top_note": False,
        },
        "colors": {
            "body": "rgb(0, 0, 0)",
            "name": accent,
            "headline": "rgb(45, 55, 72)" if use_navy else "rgb(0, 0, 0)",
            "connections": accent,
            "section_titles": accent,
            "links": link_color,
        },
        "typography": {
            "line_spacing": spec["line_spacing"],
            "alignment": "left",
            "date_and_location_column_alignment": "right",
            "font_size": {
                "body": spec["body"],
                "name": spec["name"],
                "headline": spec["headline"],
                "connections": spec["connections"],
                "section_titles": spec["section_titles"],
            },
            "bold": {
                "name": True,
                "section_titles": True,
            },
        },
        "links": {
            "underline": False,
            "show_external_link_icon": True,
        },
        "header": {
            "alignment": "center",
            "space_below_name": spec["below_name"],
            "space_below_headline": spec["below_headline"],
            "space_below_connections": spec["below_connections"],
            "connections": {
                "phone_number_format": "international",
                "hyperlink": True,
                "show_icons": False,
                "display_urls_instead_of_usernames": True,
                "separator": "|",
                "space_between_connections": "0.2cm",
            },
        },
        "section_titles": {
            "space_above": spec["sec_above"],
            "space_below": spec["sec_below"],
        },
        "sections": {
            "space_between_regular_entries": spec["between_entries"],
            "space_between_text_based_entries": spec["between_text"],
        },
        "entries": {
            "date_and_location_width": "4.2cm",
            "highlights": {
                "space_above": spec["hl_above"],
                "space_between_items": spec["hl_between"],
            },
        },
        "templates": {
            "normal_entry": {
                "main_column": "**NAME**\nSUMMARY\nHIGHLIGHTS",
                "date_and_location_column": "DATE",
            },
        },
    }

    # Prevent stray spaces before commas on degree column in single-column engineering themes
    if safe_theme in ("engineeringresumes", "engineeringclassic"):
        design["templates"]["education_entry"] = {
            "main_column": "**INSTITUTION** -- LOCATION\nDEGREE_WITH_AREA\nSUMMARY\nHIGHLIGHTS",
            "degree_column": None,
            "date_and_location_column": "DATE",
        }
        design["templates"]["experience_entry"] = {
            "main_column": "**POSITION** -- COMPANY (LOCATION)\nSUMMARY\nHIGHLIGHTS",
            "date_and_location_column": "DATE",
        }

    return {
        "cv": _build_cv_dict(data),
        "design": design,
    }


def serialize_master_cv(data: StructuredResumeData, theme: SupportedTheme = "engineeringresumes") -> str:
    """Serialize Master Resume structured JSON + chosen formal RenderCV theme for DB storage."""
    return json.dumps(
        {
            "format": MASTER_CV_FORMAT,
            "theme": theme if theme in VALID_THEMES else "engineeringresumes",
            "data": data.model_dump(),
        }
    )


def parse_master_cv(raw: str | None) -> tuple[StructuredResumeData, SupportedTheme] | None:
    """Parse stored Master Resume JSON payload from resumes.latex_content if present."""
    clean = (raw or "").strip()
    if not clean.startswith("{"):
        return None
    try:
        obj = json.loads(clean)
        if obj.get("format") != MASTER_CV_FORMAT:
            return None
        theme = obj.get("theme") or "engineeringresumes"
        if theme not in VALID_THEMES:
            theme = "engineeringresumes"
        data = StructuredResumeData.model_validate(obj.get("data") or {})
        return data, theme
    except Exception as exc:
        logger.warning("Failed to parse stored Master CV JSON: %s", exc)
        return None


def structured_cv_to_text(data: StructuredResumeData) -> str:
    """Serialize StructuredResumeData to clean plain text for storage and chat grounding."""
    lines: list[str] = [data.name]
    if data.headline:
        lines.append(data.headline)
    contact = [
        x
        for x in [
            data.location,
            data.email,
            data.phone,
            f"github.com/{_normalize_username(data.github_username)}" if data.github_username else "",
            f"linkedin.com/in/{_normalize_username(data.linkedin_username)}" if data.linkedin_username else "",
            *data.extra_links,
        ]
        if x
    ]
    if contact:
        lines.append(" | ".join(contact))

    if data.education:
        lines.append("\nEDUCATION")
        for ed in data.education:
            lines.append(f"{ed.institution} — {ed.degree} {ed.area} ({ed.date})".strip())
            lines.extend(f"- {h}" for h in ed.highlights)

    if data.experience:
        lines.append("\nEXPERIENCE")
        for ex in data.experience:
            lines.append(f"{ex.position}, {ex.company} ({ex.date})".strip())
            lines.extend(f"- {h}" for h in ex.highlights)

    if data.projects:
        lines.append("\nPROJECTS")
        for pr in data.projects:
            links = " | ".join(x for x in [pr.github_url, pr.live_url, pr.date] if x)
            lines.append(f"{pr.name}" + (f" ({links})" if links else ""))
            if pr.tech_stack:
                lines.append(f"Tech Stack: {pr.tech_stack}")
            if pr.summary:
                lines.append(pr.summary)
            lines.extend(f"- {h}" for h in pr.highlights)

    if data.skills:
        lines.append("\nSKILLS")
        for sk in data.skills:
            lines.append(f"{sk.label}: {sk.details}")

    if data.achievements_and_opensource:
        lines.append("\nACHIEVEMENTS & CERTIFICATIONS")
        lines.extend(f"- {a}" for a in order_achievements_opensource_first(data.achievements_and_opensource))

    return "\n".join(lines).strip()


def _render_single_density(
    data: StructuredResumeData,
    theme: SupportedTheme,
    density: str,
) -> tuple[bytes, str, int]:
    payload = build_rendercv_dict(data, theme=theme, density=density)
    with tempfile.TemporaryDirectory(prefix="rendercv_") as tmp:
        out_dir = pathlib.Path(tmp)
        typst_path = out_dir / "resume.typ"
        pdf_path = out_dir / "resume.pdf"
        payload["settings"] = {
            "render_command": {
                "typst_path": str(typst_path),
                "pdf_path": str(pdf_path),
                "dont_generate_markdown": True,
                "dont_generate_html": True,
                "dont_generate_png": True,
            }
        }
        model = build_rendercv_model_from_commented_map(payload)
        generated_typ = generate_typst(model)
        generated_pdf = generate_pdf(model, generated_typ)
        if not generated_pdf or not generated_pdf.exists():
            raise RuntimeError("RenderCV failed to emit PDF output.")
        pdf_bytes = generated_pdf.read_bytes()
        typst_source = generated_typ.read_text(encoding="utf-8") if generated_typ else ""

    page_count = len(PdfReader(io.BytesIO(pdf_bytes)).pages)
    return pdf_bytes, typst_source, page_count


def compile_rendercv_pdf(
    data: StructuredResumeData,
    theme: SupportedTheme = "engineeringresumes",
    compact: bool = False,
    auto_fit_one_page: bool = True,
) -> tuple[bytes, str, int]:
    """Compile StructuredResumeData into a 1-page formal RenderCV ATS A4 PDF via progressive density fitting."""
    start_idx = 1 if compact else 0
    tiers = DENSITY_TIERS[start_idx:] if auto_fit_one_page else (DENSITY_TIERS[start_idx],)

    last_res: tuple[bytes, str, int] | None = None
    for tier in tiers:
        pdf_bytes, typst_source, page_count = _render_single_density(data, theme=theme, density=tier)
        last_res = (pdf_bytes, typst_source, page_count)
        if page_count <= 1:
            return last_res

    assert last_res is not None
    return last_res
