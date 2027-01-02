"use client";

import { AlertCircle, CheckCircle2, ShieldCheck } from "lucide-react";
import { WaveBars } from "@/components/ui/wave-bars";
import { DEFAULT_RESEND_SENDER } from "@/lib/search-settings";

export { DEFAULT_RESEND_SENDER };

export function ResendSender({ value, onChange, email }: {
  value: string;
  onChange: (value: string) => void;
  email: string;
}) {
  const usesDefault = !value.trim() || /(^|<)onboarding@resend\.dev>?$/i.test(value.trim());
  return (
    <div className="space-y-2 text-xs text-originSlate">
      <p className="break-words leading-relaxed">
        {usesDefault
          ? <>The default sender works when your Resend account email matches <strong>{email || "your JobCopilot account email"}</strong>.</>
          : <>Sending from {value.trim()}</>}
      </p>
      <details>
        <summary className="cursor-pointer text-originDeep">Custom sender (optional)</summary>
        <label htmlFor="resend-from-email" className="mt-3 mb-1.5 block">
          Sender on your verified Resend domain
        </label>
        <input
          id="resend-from-email"
          name="fromEmail"
          type="text"
          value={value}
          maxLength={256}
          onChange={e => onChange(e.target.value)}
          placeholder={DEFAULT_RESEND_SENDER}
          className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk focus:border-originDeep"
        />
        <p className="mt-2">Leave blank to use {DEFAULT_RESEND_SENDER}.</p>
      </details>
    </div>
  );
}

export function ConnectionCheck({ resend, testing, disabled, result, onTest }: {
  resend: boolean;
  testing: boolean;
  disabled: boolean;
  result?: { ok: boolean; message: string };
  onTest: () => void;
}) {
  return (
    <div className="rounded-2xl border border-originMist bg-[var(--surface-high)] p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-originInk">Verify this connection</p>
          <p className="text-xs text-originSubtle">
            {resend
              ? "Sending-only keys may send a test email to your account."
              : "Check the connection using the entered credentials or your saved credentials."}
          </p>
        </div>
        <button
          type="button"
          onClick={onTest}
          disabled={disabled || testing}
          className="origin-pill inline-flex min-h-[40px] items-center gap-2 rounded-full border border-originDeep/30 bg-originCanvas px-4 text-xs font-semibold text-originDeep hover:border-originDeep disabled:opacity-50"
        >
          {testing ? (
            <>
              <WaveBars animation="ping" bars={5} barWidth={2} gap={1.5} minHeight={4}
                maxHeight={12} size={18} color="var(--agent)" label="Testing API" />
              Testing API…
            </>
          ) : (
            <>
              <ShieldCheck className="h-4 w-4 text-originDeep" />
              Test API Connection
            </>
          )}
        </button>
      </div>
      {result && !testing && (
        <div
          role={result.ok ? "status" : "alert"}
          className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium ${
            result.ok
              ? "border-[#426653] bg-[#20382e] text-originSuccess"
              : "border-[#68404a] bg-[#42272d] text-originDanger"
          }`}
        >
          {result.ok
            ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="min-w-0 break-words">{result.message}</span>
        </div>
      )}
    </div>
  );
}
