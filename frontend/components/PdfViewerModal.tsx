"use client";

import { useEffect, useState } from "react";
import { Columns2, Download, ExternalLink, FileText, Loader2, X } from "lucide-react";
import { Button, Glass } from "glisse";
import { renderRendercvPreview, type RenderCVTheme, type StructuredResumeData } from "@/lib/api";

export interface PdfViewerTarget {
  id?: string;
  title: string;
  pdfUrl?: string | null;
  latexContent?: string | null;
}

function useResolvedPdf(target: PdfViewerTarget | null) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    setError(null);
    setBlobUrl(null);

    if (!target) return;

    if (!target.pdfUrl && target.latexContent?.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(target.latexContent) as {
          format?: string;
          theme?: RenderCVTheme;
          data?: StructuredResumeData;
        };
        if (parsed.format === "rendercv_master_v1" && parsed.data) {
          setLoading(true);
          renderRendercvPreview({
            data: parsed.data,
            theme: parsed.theme || "engineeringresumes",
          })
            .then(({ blob }) => {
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
      } catch {
        setError("Stored resume has no PDF preview available.");
      }
    }

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [target]);

  return {
    resolvedUrl: target?.pdfUrl || blobUrl,
    loading,
    error,
  };
}

function PdfPane({
  title,
  url,
  loading,
  error,
}: {
  title: string;
  url: string | null;
  loading: boolean;
  error: string | null;
}) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-originMist bg-originCanvas">
      {loading ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-sm font-medium text-originDeep">
          <Loader2 className="h-7 w-7 animate-spin text-originCerulean" />
          <span>Rendering formal A4 PDF via RenderCV...</span>
        </div>
      ) : error ? (
        <div className="flex h-full items-center justify-center p-6 text-center text-xs font-medium text-originDanger">
          {error}
        </div>
      ) : url ? (
        <iframe src={url} title={title} className="h-full w-full bg-white" />
      ) : (
        <div className="flex h-full items-center justify-center p-6 text-xs text-originSlate">
          No PDF or LaTeX source available for this resume.
        </div>
      )}
    </div>
  );
}

export function PdfViewerModal({
  target,
  compareOptions,
  onClose,
}: {
  target: PdfViewerTarget | null;
  compareOptions?: PdfViewerTarget[];
  onClose: () => void;
}) {
  const [isComparing, setIsComparing] = useState(false);
  const [compareIdx, setCompareIdx] = useState<number>(0);

  const otherOptions = (compareOptions || []).filter(
    (opt) => (opt.id && target?.id ? opt.id !== target.id : opt.title !== target?.title)
  );
  const canCompare = Boolean(target && otherOptions.length > 0);
  const secondTarget = isComparing ? otherOptions[compareIdx] || otherOptions[0] || null : null;

  const primary = useResolvedPdf(target);
  const secondary = useResolvedPdf(secondTarget);

  useEffect(() => {
    setIsComparing(false);
    setCompareIdx(0);
  }, [target]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (target) {
      window.addEventListener("keydown", onKeyDown);
    }
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, onClose]);

  if (!target) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-originInk/45 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <Glass
        style={{ borderRadius: 24 }}
        className={`flex h-[92dvh] w-full flex-col overflow-hidden p-3 shadow-2xl sm:h-[88vh] sm:p-5 ${
          isComparing ? "max-w-7xl" : "max-w-5xl"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-originDeep text-white">
              <FileText className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-serif text-lg font-normal tracking-tight text-originInk">
                {target.title}
              </h3>
              <p className="text-[11px] text-originSubtle">
                {isComparing ? "Side-by-Side A4 Resume Comparison" : "A4 PDF Document Viewer"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canCompare && (
              <button
                type="button"
                onClick={() => setIsComparing((prev) => !prev)}
                className={`origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 ${
                  isComparing
                    ? "bg-originCerulean text-white"
                    : "border border-originMist bg-originCanvas text-originDeep hover:border-originDeep"
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                {isComparing ? "Exit Compare" : "Compare"}
              </button>
            )}

            {primary.resolvedUrl && !isComparing && (
              <>
                <a
                  href={primary.resolvedUrl}
                  download={`${target.title.replace(/[^a-z0-9-_ ]/gi, "_")}.pdf`}
                  className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originDeep px-4 py-1.5 text-white hover:bg-originCerulean"
                >
                  <Download className="h-3.5 w-3.5" /> Download PDF
                </a>
                <a
                  href={primary.resolvedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-1.5 text-originInk hover:border-originDeep"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> New Tab
                </a>
              </>
            )}

            <Button
              size="sm"
              icon={<X />}
              onClick={onClose}
            >
              Close
            </Button>
          </div>
        </div>

        {/* Single or Side-by-Side Comparison Body */}
        {isComparing && secondTarget ? (
          <div className="grid flex-1 gap-4 overflow-hidden lg:grid-cols-2">
            <div className="flex h-full flex-col gap-2 overflow-hidden">
              <div className="flex items-center justify-between px-1">
                <span className="rounded-full bg-originMist/45 px-3 py-1 text-xs font-medium text-originDeep">
                  {target.title}
                </span>
                {primary.resolvedUrl && (
                  <a
                    href={primary.resolvedUrl}
                    download={`${target.title.replace(/[^a-z0-9-_ ]/gi, "_")}.pdf`}
                    className="text-xs font-medium text-originDeep hover:underline"
                  >
                    Download
                  </a>
                )}
              </div>
              <div className="flex-1 overflow-hidden">
                <PdfPane
                  title={target.title}
                  url={primary.resolvedUrl}
                  loading={primary.loading}
                  error={primary.error}
                />
              </div>
            </div>

            <div className="flex h-full flex-col gap-2 overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-1">
                <select
                  value={compareIdx}
                  onChange={(e) => setCompareIdx(Number(e.target.value))}
                  className="max-w-[280px] rounded-full border border-originSlate/25 bg-originCanvas px-3 py-1 text-xs font-medium text-originInk outline-none"
                >
                  {otherOptions.map((opt, idx) => (
                    <option key={opt.id || opt.title} value={idx}>
                      {opt.title}
                    </option>
                  ))}
                </select>
                {secondary.resolvedUrl && (
                  <a
                    href={secondary.resolvedUrl}
                    download={`${secondTarget.title.replace(/[^a-z0-9-_ ]/gi, "_")}.pdf`}
                    className="text-xs font-medium text-originDeep hover:underline"
                  >
                    Download
                  </a>
                )}
              </div>
              <div className="flex-1 overflow-hidden">
                <PdfPane
                  title={secondTarget.title}
                  url={secondary.resolvedUrl}
                  loading={secondary.loading}
                  error={secondary.error}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-hidden">
            <PdfPane
              title={target.title}
              url={primary.resolvedUrl}
              loading={primary.loading}
              error={primary.error}
            />
          </div>
        )}
      </Glass>
    </div>
  );
}
