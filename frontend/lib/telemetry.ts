/**
 * Structured client error reporting with strict PII / secret redaction.
 * Never sends resumes, chat transcripts, credentials, JWTs, or request bodies.
 */

export interface ClientErrorEvent {
  event: "client_error";
  source: "error_boundary" | "api_fetch" | "window_error" | "unhandled_rejection" | "sse_stream";
  name: string;
  message: string;
  route: string;
  status?: number;
  timestamp: string;
}

const SECRET_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b(?:gsk|tvly|re|apify_api|pa)_[A-Za-z0-9_-]{8,}/gi,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
];

const MAX_MESSAGE_LEN = 240;

export function sanitizeErrorMessage(raw: unknown): string {
  const text =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : "Unexpected client error";
  let cleaned = text.replace(/\s+/g, " ").trim();
  for (const pattern of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[REDACTED]");
  }
  return cleaned.slice(0, MAX_MESSAGE_LEN) || "Unexpected client error";
}

export function sanitizeErrorPayload(
  source: ClientErrorEvent["source"],
  error: unknown,
  status?: number
): ClientErrorEvent {
  const route =
    typeof window !== "undefined" ? window.location.pathname : "server";
  const name = error instanceof Error ? error.name : "Error";
  return {
    event: "client_error",
    source,
    name: name.slice(0, 64),
    message: sanitizeErrorMessage(error),
    route: route.slice(0, 128),
    ...(typeof status === "number" ? { status } : {}),
    timestamp: new Date().toISOString(),
  };
}

export function reportClientError(
  source: ClientErrorEvent["source"],
  error: unknown,
  status?: number
): ClientErrorEvent {
  const payload = sanitizeErrorPayload(source, error, status);
  if (typeof console !== "undefined" && typeof console.error === "function") {
    console.error("[telemetry]", JSON.stringify(payload));
  }
  return payload;
}

let handlersInstalled = false;

export function installGlobalErrorHandlers(): void {
  if (typeof window === "undefined" || handlersInstalled) return;
  handlersInstalled = true;
  window.addEventListener("error", (event) => {
    reportClientError("window_error", event.error || event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportClientError("unhandled_rejection", event.reason);
  });
}
