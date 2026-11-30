"use client";

import { useEffect, useState } from "react";
import { Download, ExternalLink, FileText, Loader2, X } from "lucide-react";
import { compileLatexToPdf } from "@/lib/api";

export interface PdfViewerTarget {
  title: string;
  pdfUrl?: string | null;
  latexContent?: string | null;
}

export function PdfViewerModal({
  target,
  onClose,
}: {
  target: PdfViewerTarget | null;
  onClose: () => void;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (target) {
      window.addEventListener("keydown", onKeyDown);
    }
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, onClose]);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    setError(null);
    setBlobUrl(null);

    if (!target) return;

    if (!target.pdfUrl && target.latexContent?.trim()) {
      setLoading(true);
      compileLatexToPdf(target.latexContent)
        .then((blob) => {
          if (!active) return;
          createdUrl = URL.createObjectURL(blob);
          setBlobUrl(createdUrl);
        })
        .catch((err) => {
          if (!active) return;
          setError((err as Error).message);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [target]);

  if (!target) return null;

  const resolvedUrl = target.pdfUrl || blobUrl;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="slush-card flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden bg-white p-4 sm:p-5"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Slush Modal Header */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slushBlue text-white">
              <FileText className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-bold tracking-tight text-black">
                {target.title}
              </h3>
              <p className="text-[11px] font-medium text-slushStone">
                A4 PDF Document Viewer
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {resolvedUrl && (
              <>
                <a
                  href={resolvedUrl}
                  download={`${target.title.replace(/[^a-z0-9-_ ]/gi, "_")}.pdf`}
                  className="slush-pill inline-flex items-center gap-1.5 rounded-full bg-slushBlue px-4 py-2 text-xs font-bold text-white hover:bg-slushBlueDeep"
                >
                  <Download className="h-3.5 w-3.5" /> Download PDF
                </a>
                <a
                  href={resolvedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="slush-pill inline-flex items-center gap-1.5 rounded-full border border-black/15 bg-white px-4 py-2 text-xs font-bold text-black hover:bg-slushBlueTint"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> New Tab
                </a>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="slush-pill inline-flex items-center gap-1 rounded-full bg-black px-4 py-2 text-xs font-bold text-white hover:bg-slushOrange"
            >
              <X className="h-3.5 w-3.5" /> Close
            </button>
          </div>
        </div>

        {/* PDF Body */}
        <div className="flex-1 overflow-hidden rounded-[22px] border border-black/10 bg-slushBlueTint/25">
          {loading ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-sm font-semibold text-slushBlueDeep">
              <Loader2 className="h-7 w-7 animate-spin text-slushBlue" />
              <span>Compiling A4 PDF via pdflatex...</span>
            </div>
          ) : error ? (
            <div className="flex h-full items-center justify-center p-6 text-center text-xs font-bold text-slushOrange">
              {error}
            </div>
          ) : resolvedUrl ? (
            <iframe
              src={resolvedUrl}
              title={target.title}
              className="h-full w-full bg-white"
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-xs text-slushStone">
              No PDF or LaTeX source available for this resume.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
