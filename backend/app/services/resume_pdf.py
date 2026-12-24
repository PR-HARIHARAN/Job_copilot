"""Extract text from native and image-only PDF resumes."""

import io
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from pypdf import PdfReader


def extract_pdf_text(content: bytes) -> str:
    reader = PdfReader(io.BytesIO(content))
    pages = [(page.extract_text() or "").strip() for page in reader.pages]
    scanned = [index for index, text in enumerate(pages, start=1) if not text]
    if not scanned:
        return "\n\n".join(pages)
    if len(scanned) > 10:
        raise ValueError("Scanned resumes are limited to 10 pages. Upload a shorter or searchable PDF.")

    with TemporaryDirectory(prefix="jobcopilot-ocr-") as folder:
        source = Path(folder) / "resume.pdf"
        source.write_bytes(content)
        output = Path(folder) / "page"
        image = output.with_suffix(".png")
        for number in scanned:
            try:
                subprocess.run(
                    ["pdftoppm", "-f", str(number), "-l", str(number), "-scale-to", "2600",
                     "-gray", "-png", "-singlefile", str(source), str(output)],
                    check=True, capture_output=True, timeout=20,
                )
                result = subprocess.run(
                    ["tesseract", str(image), "stdout", "-l", "eng"],
                    check=True, capture_output=True, timeout=25,
                )
            except FileNotFoundError as exc:
                raise ValueError("Scanned PDF extraction is unavailable. Upload a searchable PDF or paste your resume text.") from exc
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
                raise ValueError(f"Could not read scanned page {number}. Try a higher-quality or searchable PDF.") from exc
            pages[number - 1] = result.stdout.decode("utf-8", errors="replace").strip()
    return "\n\n".join(text for text in pages if text)
