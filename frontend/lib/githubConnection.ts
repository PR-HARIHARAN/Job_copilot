import { completeGitHubOAuth, getGitHubOAuthUrl } from "./api";
import { supabase } from "./supabase";

export function needsGitHubReconnect(message: string) {
  return /reconnect github|github api error \(401\)|bad credentials|did not authorize repository access|github access\. please reconnect|github repositories \(HTTP 40[13]\)/i.test(message);
}

const setupReturn = "jobcopilot:github-setup-return";

export async function connectGitHub(setupUserId?: string) {
  const origin = window.location.origin;
  try {
    // The registered GitHub OAuth callback is always /knowledge. Only store
    // the intended return screen, never an access token or authorization code.
    const result = await getGitHubOAuthUrl(`${origin}/knowledge`);
    if (setupUserId) sessionStorage.setItem(setupReturn, setupUserId);
    else {
      // The regular Knowledge flow needs no browser storage.
      try { sessionStorage.removeItem(setupReturn); } catch {}
    }
    window.location.assign(result.url);
  } catch (cause) {
    if (!(cause instanceof Error) || !/not configured/i.test(cause.message)) throw cause;
    const { data, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    const next = setupUserId ? "/onboarding?github=return" : "/knowledge";
    const options = { scopes: "read:user", redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(next)}` };
    const linked = data.user?.identities?.some(identity => identity.provider === "github");
    const { error } = linked
      ? await supabase.auth.signInWithOAuth({ provider: "github", options })
      : await supabase.auth.linkIdentity({ provider: "github", options });
    if (error) throw error;
  }
}

// An unfinished account would normally bounce out of /knowledge before
// the page can redeem its single-use GitHub code. Handle that callback first.
export function setupGitHubCallback(userId: string): Promise<void> | null {
  const params = new URLSearchParams(window.location.search);
  const state = params.get("state");
  const code = params.get("code");
  if (!state || (!code && !params.has("error"))) return null;
  try {
    if (sessionStorage.getItem(setupReturn) !== userId) return null;
    sessionStorage.removeItem(setupReturn);
  } catch {
    return null;
  }
  window.history.replaceState(window.history.state, "", "/knowledge");
  const finish = (outcome: string) => window.location.replace(`/onboarding?github=${outcome}`);
  if (!code || params.has("error")) {
    finish("cancelled");
    return Promise.resolve();
  }
  return completeGitHubOAuth(code, state, `${window.location.origin}/knowledge`)
    .then(() => finish("return"), () => finish("failed"));
}
