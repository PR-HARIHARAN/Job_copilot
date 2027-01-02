import type { KeyTestProvider, UserKeysStatus, UserKeysUpdatePayload } from "./api";

export type ChipValues = { items: string[]; draft: string };

/** Enter, comma and Save must all accept the same pending values. */
export function commitChips({ items, draft }: ChipValues): string[] {
  const result = [...items];
  const names = new Set(items.map(item => item.trim().toLowerCase()));
  for (const item of draft.split(",").map(part => part.trim())) {
    if (item && !names.has(item.toLowerCase())) {
      names.add(item.toLowerCase());
      result.push(item);
    }
  }
  return result;
}

export function preferenceFields(roles: ChipValues, locations: ChipValues, years: number, compensation: string) {
  const target_roles = commitChips(roles);
  if (!target_roles.length) throw new Error("Add at least one target role.");
  if (!Number.isInteger(years) || years < 0 || years > 60) {
    throw new Error("Enter a whole number from 0 to 60 for years of experience.");
  }
  return {
    target_roles,
    preferred_locations: commitChips(locations),
    years_experience: years,
    min_compensation: compensation.trim(),
  };
}

export type Provider = KeyTestProvider | "smtp";
export const DEFAULT_RESEND_SENDER = "JobCopilot <onboarding@resend.dev>";
type SecretField = keyof UserKeysStatus["keys"];
type PublicField = Exclude<keyof UserKeysUpdatePayload, SecretField | "email_provider">;
export type ConnectionField = SecretField | PublicField;

export const connectionFields: Record<Provider, { secrets: SecretField[]; settings: PublicField[] }> = {
  groq: { secrets: ["groq_api_key"], settings: ["groq_model"] },
  apify: { secrets: ["apify_api_token"], settings: [] },
  tavily: { secrets: ["tavily_api_key"], settings: [] },
  voyage: { secrets: ["voyage_api_key"], settings: [] },
  upstash: { secrets: ["upstash_vector_rest_token"], settings: ["upstash_vector_rest_url"] },
  resend: { secrets: ["resend_api_key"], settings: ["from_email"] },
  smtp: { secrets: ["smtp_app_password"], settings: ["smtp_email"] },
  s3: { secrets: ["s3_access_key_id", "s3_secret_access_key"], settings: ["s3_endpoint_url", "s3_bucket", "s3_region"] },
};

/** Restrict tests and writes to this provider. Empty secret inputs mean keep the saved value. */
export function changedConnection(
  provider: Provider, saved: UserKeysStatus, draft: UserKeysUpdatePayload,
): UserKeysUpdatePayload {
  const changes: UserKeysUpdatePayload = {};
  const { secrets, settings } = connectionFields[provider];
  for (const field of secrets) {
    const value = draft[field]?.trim();
    if (value) changes[field] = value;
  }
  for (const field of settings) {
    const value = draft[field]?.trim();
    if (value === undefined || value === (saved[field] ?? "")) continue;
    if (!value && field === "from_email") changes[field] = DEFAULT_RESEND_SENDER;
    else if (!value && field === "s3_region") changes[field] = "auto";
    else changes[field] = value;
  }
  if ((provider === "smtp" || provider === "resend") && provider !== saved.email_provider) {
    changes.email_provider = provider;
  }
  return changes;
}

export function connectionReady(provider: Provider, saved: UserKeysStatus, draft: UserKeysUpdatePayload = {}) {
  const { secrets, settings } = connectionFields[provider];
  return secrets.every(field => draft[field]?.trim() || saved.keys[field]?.configured)
    && settings.every(field => field === "from_email" || field === "s3_region" || (draft[field] ?? saved[field])?.trim());
}
