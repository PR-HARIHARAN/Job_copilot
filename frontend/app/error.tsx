"use client";

import { useEffect } from "react";
import Link from "next/link";
import { reportClientError } from "@/lib/telemetry";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportClientError("error_boundary", error);
  }, [error]);

  return (
    <div className="flex min-h-[70vh] items-center justify-center p-6">
      <div className="origin-card w-full max-w-md space-y-4 p-6 text-center">
        <h2 className="font-serif text-2xl font-normal text-originInk">
          Something went wrong
        </h2>
        <p className="text-sm text-originSubtle">
          An unexpected error interrupted this view. Your saved drafts and data
          are safe.
        </p>
        {error.digest && (
          <p className="font-mono text-xs text-originSlate">
            Reference: {error.digest}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={reset}
            className="origin-pill origin-btn-mono rounded-full bg-originDeep px-5 py-2 text-xs text-white hover:bg-originCerulean"
          >
            Try again
          </button>
          <Link
            href="/"
            className="origin-pill origin-btn-mono rounded-full border border-originMist bg-white px-5 py-2 text-xs text-originInk hover:bg-originCanvas"
          >
            Return to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
