import type { KeyTestProvider, UserKeysStatus, UserKeysUpdatePayload } from "./api";
import { changedConnection, connectionReady, preferenceFields, type ChipValues } from "./search-settings";

export const TOTAL_STEPS = 9;
const stepProviders: Record<number, KeyTestProvider | undefined> = {
  2: "groq", 3: "apify", 4: "tavily", 5: "voyage", 6: "upstash", 7: "resend", 8: "s3",
};

export function setupConnection(step: number, saved: UserKeysStatus | null, draft: UserKeysUpdatePayload = {}) {
  const provider = stepProviders[step];
  if (!provider || !saved) return null;
  return {
    provider,
    saved: connectionReady(provider, saved),
    ready: connectionReady(provider, saved, draft),
    changes: changedConnection(provider, saved, draft),
  };
}

// Only the step number is persisted. Credentials and drafts stay out of browser storage.
function stepKey(userId: string) {
  return `jobcopilot:setup:${userId}`;
}

export function resumeStep(userId: string, hasProfile: boolean) {
  if (!hasProfile) return 1;
  try {
    const step = Number(localStorage.getItem(stepKey(userId)));
    return Number.isInteger(step) && step >= 1 && step <= TOTAL_STEPS ? step : 1;
  } catch {
    return 1;
  }
}

export function rememberStep(userId: string, step: number | null) {
  try {
    if (step === null) localStorage.removeItem(stepKey(userId));
    else localStorage.setItem(stepKey(userId), String(step));
    return true;
  } catch {
    return false;
  }
}

// The database defaults new accounts to incomplete. Editing preferences must
// never undo a completion from this browser or another tab.
export function profileUpdate(userId: string, email: string, roles: ChipValues, locations: ChipValues, years: number, pay: string) {
  return {
    user_id: userId,
    email,
    ...preferenceFields(roles, locations, years, pay),
  };
}

export type StoryDraft = { title: string; content: string; category: string };
export function hasStoryDraft(draft: StoryDraft) {
  return Boolean(draft.title.trim() || draft.content.trim());
}

export async function saveStoryDraft(
  draft: StoryDraft,
  save: (story: StoryDraft) => Promise<unknown>,
) {
  const content = draft.content.trim();
  if (!content) throw new Error("Write a description before saving this story.");
  const story = { title: draft.title.trim() || "Career Story", category: draft.category, content };
  await save(story);
  return story;
}
