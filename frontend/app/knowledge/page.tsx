"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Plus,
  Trash2,
  CheckCircle2,
  Clock,
  RefreshCw,
  Github,
  Loader2,
  Sparkles,
  AlertTriangle,
  Unplug,
  Lock,
} from "lucide-react";
import {
  apiFetch,
  completeGitHubOAuth,
  connectGitHubAndListRepos,
  disconnectGitHub,
  getGitHubOAuthUrl,
  getGitHubStatus,
  streamGitHubImport,
  type GitHubImportEvent,
  type GitHubRepo,
} from "@/lib/api";
import { supabase, type KnowledgeBaseItem } from "@/lib/supabase";
import { WaveBars } from "@/components/ui/wave-bars";

const CATEGORIES: KnowledgeBaseItem["category"][] = [
  "project",
  "story",
  "skill",
  "failure",
];

export default function KnowledgePage() {
  const [items, setItems] = useState<KnowledgeBaseItem[]>([]);
  useEffect(() => {
    const anchor = window.location.hash.slice(1);
    if (anchor.startsWith("entry-")) document.getElementById(anchor)?.scrollIntoView();
  }, [items]);
  const [vectorConfigured, setVectorConfigured] = useState(true);
  const [kbError, setKbError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<KnowledgeBaseItem["category"]>("project");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);

  // GitHub Project Connector state
  const [ghUsername, setGhUsername] = useState("");
  const [ghToken, setGhToken] = useState("");
  const [ghConnected, setGhConnected] = useState(false);
  const [ghLoadingRepos, setGhLoadingRepos] = useState(false);
  const [includePrivateRepos, setIncludePrivateRepos] = useState(false);
  const [ghError, setGhError] = useState<string | null>(null);
  const [repos, setRepos] = useState<GitHubRepo[]>([]);
  const [repoSearch, setRepoSearch] = useState("");
  const [selectedRepos, setSelectedRepos] = useState<Record<string, boolean>>({});
  const [repoNotes, setRepoNotes] = useState<Record<string, string>>({});
  const [importingGh, setImportingGh] = useState(false);
  const [ghEvents, setGhEvents] = useState<GitHubImportEvent[]>([]);

  async function loadItems() {
    try {
      const res = await apiFetch<{ items: KnowledgeBaseItem[]; vector_configured?: boolean }>("/api/kb");
      setItems(res.items);
      setVectorConfigured(res.vector_configured !== false);
      setKbError(null);
    } catch (err) {
      setKbError((err as Error).message);
    }
  }

  async function initGitHub() {
    try {
      const params = new URLSearchParams(window.location.search);
      const oauthCode = params.get("code");
      const oauthState = params.get("state");
      if (oauthCode) {
        if (!oauthState) {
          setGhError("Missing GitHub OAuth state parameter. Please try connecting again.");
          window.history.replaceState({}, "", "/knowledge");
        } else {
          setGhLoadingRepos(true);
          try {
            const redirectUri = `${window.location.origin}/knowledge`;
            const res = await completeGitHubOAuth(oauthCode, oauthState, redirectUri);
            setGhUsername(res.github_username);
            setGhConnected(true);
            setRepos(res.repos);
            window.history.replaceState({}, "", "/knowledge");
            return;
          } catch (err) {
            setGhError((err as Error).message);
          } finally {
            setGhLoadingRepos(false);
          }
        }
      }

      const { data: sessionResp } = await supabase.auth.getSession();
      const oauthToken = sessionResp.session?.provider_token;
      const status = await getGitHubStatus();

      if (oauthToken) {
        setGhToken(oauthToken);
        const res = await connectGitHubAndListRepos({ github_token: oauthToken });
        setGhUsername(res.github_username);
        setGhConnected(true);
        setRepos(res.repos);
        return;
      }

      if (status.connected) {
        setGhUsername(status.github_username);
        setGhConnected(true);
        setGhLoadingRepos(true);
        try {
          const res = await connectGitHubAndListRepos({});
          setRepos(res.repos);
        } finally {
          setGhLoadingRepos(false);
        }
      }
    } catch {
      // ignore initial GitHub status errors
    }
  }

  useEffect(() => {
    loadItems();
    initGitHub();
  }, []);

  async function handleGitHubOAuth() {
    setGhError(null);
    setGhLoadingRepos(true);
    const redirectUri = `${window.location.origin}/knowledge`;

    try {
      const { url } = await getGitHubOAuthUrl(redirectUri, includePrivateRepos);
      window.location.href = url;
      return;
    } catch (err) {
      const msg = (err as Error).message || "";
      if (!msg.toLowerCase().includes("not configured")) {
        setGhLoadingRepos(false);
        setGhError(msg);
        return;
      }
    }

    const { error } = await supabase.auth.linkIdentity({
      provider: "github",
      options: {
        scopes: includePrivateRepos ? "read:user repo" : "read:user",
        redirectTo: redirectUri,
      },
    });
    if (error) {
      setGhLoadingRepos(false);
      if (error.message.toLowerCase().includes("manual linking")) {
        setGhError(
          "Supabase Manual Linking is disabled. Either enable 'Manual Linking' in Supabase Dashboard -> Auth -> Settings, or add GITHUB_CLIENT_ID & GITHUB_CLIENT_SECRET to your backend environment."
        );
      } else {
        setGhError(error.message);
      }
    }
  }

  async function handleDisconnectGitHub() {
    await disconnectGitHub();
    setGhConnected(false);
    setGhUsername("");
    setGhToken("");
    setRepos([]);
    setSelectedRepos({});
    setRepoNotes({});
    setGhEvents([]);
  }

  async function handleImportSelectedRepos() {
    const chosen = repos.filter((r) => selectedRepos[r.full_name]);
    if (chosen.length === 0 || importingGh) return;

    setImportingGh(true);
    setGhEvents([]);
    setGhError(null);

    try {
      await streamGitHubImport(
        {
          github_username: ghUsername.trim() || undefined,
          github_token: ghToken.trim() || undefined,
          repos: chosen.map((r) => ({
            full_name: r.full_name,
            name: r.name,
            html_url: r.html_url,
            description: r.description,
            language: r.language,
            topics: r.topics,
            user_notes: (repoNotes[r.full_name] || "").trim(),
          })),
        },
        (evt) => {
          setGhEvents((prev) => [...prev, evt]);
          if (evt.item) {
            const newItem = evt.item;
            setItems((prev) => [newItem, ...prev.filter((i) => i.id !== newItem.id)]);
          }
        }
      );
      setSelectedRepos({});
      await loadItems();
    } catch (err) {
      setGhError((err as Error).message);
    } finally {
      setImportingGh(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    setKbError(null);
    try {
      const res = await apiFetch<{ item: KnowledgeBaseItem }>("/api/kb", {
        method: "POST",
        body: JSON.stringify({ title, category, content }),
      });
      setItems((prev) => [res.item, ...prev]);
      setTitle("");
      setContent("");
    } catch (err) {
      setKbError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    setKbError(null);
    try {
      await apiFetch(`/api/kb/${id}`, { method: "DELETE" });
      setItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setKbError((err as Error).message);
    }
  }

  async function handleSyncEmbeddings() {
    setKbError(null);
    try {
      await apiFetch("/api/kb/sync-embeddings", { method: "POST" });
      await loadItems();
    } catch (err) {
      setKbError((err as Error).message);
    }
  }

  const filteredRepos = repos.filter((r) =>
    `${r.name} ${r.description} ${r.language}`
      .toLowerCase()
      .includes(repoSearch.toLowerCase())
  );
  const selectedCount = repos.filter((r) => selectedRepos[r.full_name]).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-3xl font-light tracking-tight text-originInk sm:text-4xl">
            Global Knowledge Base
          </h1>
          <p className="mt-1 text-sm text-originSubtle">
            Projects, metrics, and failure stories embedded via Voyage AI (<code className="font-mono text-originDeep">voyage-3-lite</code>) in your Upstash Vector index.
          </p>
        </div>
        <button
          onClick={handleSyncEmbeddings}
          className="origin-pill origin-btn-mono flex items-center gap-1.5 rounded-full border border-originSlate/30 bg-white px-4 py-2 text-originDeep hover:border-originDeep"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Migrate &amp; Sync Upstash
        </button>
      </div>

      {!vectorConfigured && (
        <div className="origin-card flex flex-wrap items-center justify-between gap-3 border border-originWarn/30 bg-amber-50/80 p-4 text-xs text-originInk">
          <span>
            Connect your free <strong>Upstash Vector (512-dim, Cosine)</strong> index + Voyage AI key in Settings to store and query your Knowledge Base.
          </span>
          <a
            href="/settings"
            className="origin-pill origin-btn-mono rounded-full bg-originDeep px-4 py-1.5 text-white hover:bg-originCerulean"
          >
            Configure in Settings &rarr;
          </a>
        </div>
      )}

      {kbError && (
        <div className="origin-surface border border-originDanger/30 bg-rose-50/70 px-4 py-3 text-xs font-medium text-originDanger">
          {kbError}
        </div>
      )}

      {/* GitHub Project Connector & Dedicated Agent */}
      <section className="origin-card space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-serif text-2xl font-normal text-originInk">
              <Github className="h-5 w-5 text-originDeep" />
              Import Projects from GitHub
            </h2>
            <p className="mt-0.5 text-xs text-originSubtle">
              Connect your GitHub account, select repositories, and add your own description. Our dedicated GitHub KB agent reads each README + your description and embeds both into your Knowledge Base.
            </p>
          </div>

          {ghConnected && (
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-teal-50 px-3 py-1 font-mono text-[11px] font-medium text-originSuccess">
                Connected: @{ghUsername || "github"}
              </span>
              <button
                type="button"
                onClick={handleDisconnectGitHub}
                className="origin-pill inline-flex items-center gap-1 rounded-full border border-originSlate/25 px-3 py-1.5 text-xs font-medium text-originSubtle hover:border-originDanger hover:text-originDanger"
              >
                <Unplug className="h-3.5 w-3.5" /> Disconnect
              </button>
            </div>
          )}
        </div>

        {!ghConnected ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-originMist bg-originCanvas p-4">
            <div className="space-y-1.5">
              <p className="text-xs text-originSubtle">
                Authorize GitHub OAuth to list your public repositories and import README context.
              </p>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-originSubtle">
                <input
                  type="checkbox"
                  checked={includePrivateRepos}
                  onChange={(e) => setIncludePrivateRepos(e.target.checked)}
                  className="rounded border-originSlate/40 accent-originDeep"
                />
                Include private repositories (optional)
              </label>
            </div>
            <button
              type="button"
              onClick={handleGitHubOAuth}
              disabled={ghLoadingRepos}
              className="origin-pill origin-btn-mono inline-flex items-center gap-2 rounded-full bg-originDeep px-5 py-2.5 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              {ghLoadingRepos ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Github className="h-3.5 w-3.5" />
              )}
              {ghLoadingRepos ? "Connecting..." : "Connect GitHub OAuth"}
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <input
                value={repoSearch}
                onChange={(e) => setRepoSearch(e.target.value)}
                placeholder="Filter repositories by name, language, or topic..."
                className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep sm:max-w-sm"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => connectGitHubAndListRepos({}).then((r) => setRepos(r.repos))}
                  disabled={ghLoadingRepos}
                  className="origin-pill rounded-full border border-originSlate/25 bg-white px-3.5 py-2 text-xs font-medium text-originSubtle hover:border-originDeep"
                >
                  Refresh Repos
                </button>
                <button
                  type="button"
                  onClick={handleImportSelectedRepos}
                  disabled={selectedCount === 0 || importingGh}
                  className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
                >
                  {importingGh ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {importingGh
                    ? "Running GitHub Agent..."
                    : `Import ${selectedCount || ""} Selected`}
                </button>
              </div>
            </div>

            {ghLoadingRepos ? (
              <div className="origin-surface p-6 text-center text-xs text-originSubtle">
                Loading repositories from GitHub...
              </div>
            ) : (
              <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
                {filteredRepos.map((repo) => {
                  const checked = Boolean(selectedRepos[repo.full_name]);
                  return (
                    <div
                      key={repo.id}
                      className={`rounded-2xl border p-4 transition ${
                        checked
                          ? "border-originCerulean bg-originMist/20"
                          : "border-originMist/70 bg-originCanvas"
                      }`}
                    >
                      <label className="flex cursor-pointer items-start gap-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedRepos((prev) => ({
                              ...prev,
                              [repo.full_name]: e.target.checked,
                            }))
                          }
                          className="mt-1 h-4 w-4 accent-[#045991]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-originInk">
                              {repo.name}
                            </span>
                            {repo.language && (
                              <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[10px] text-originDeep">
                                {repo.language}
                              </span>
                            )}
                            {repo.private && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] text-originWarn">
                                <Lock className="h-2.5 w-2.5" /> Private
                              </span>
                            )}
                          </div>
                          {repo.description && (
                            <p className="mt-1 text-xs text-originSubtle">
                              {repo.description}
                            </p>
                          )}
                        </div>
                      </label>

                      {checked && (
                        <div className="mt-3 pl-7">
                          <textarea
                            rows={2}
                            value={repoNotes[repo.full_name] || ""}
                            onChange={(e) =>
                              setRepoNotes((prev) => ({
                                ...prev,
                                [repo.full_name]: e.target.value,
                              }))
                            }
                            placeholder="Add your own description, role, metrics, or why you built this (stored with README)..."
                            className="w-full rounded-xl border border-originSlate/25 bg-white p-3 text-xs text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
                {filteredRepos.length === 0 && (
                  <p className="py-6 text-center text-xs text-originSlate">
                    No repositories match your filter.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {ghError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-originDanger">
            {ghError}
          </div>
        )}

        {ghEvents.length > 0 && (
          <div className="origin-surface space-y-1.5 p-3.5 font-mono text-xs">
            {importingGh && (
              <div className="flex items-center gap-2 pb-1 text-originDeep">
                <WaveBars
                  animation="process"
                  bars={7}
                  barWidth={3}
                  gap={2}
                  minHeight={5}
                  maxHeight={16}
                  size={24}
                  color="#045991"
                  label="Importing GitHub Repositories"
                />
                <span className="text-[11px] font-medium">
                  GitHub KB Agent running...
                </span>
              </div>
            )}
            {ghEvents.map((evt, idx) => (
              <div key={idx} className="flex items-start gap-2">
                {evt.status === "error" ? (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-originDanger" />
                ) : evt.status === "done" ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-originSuccess" />
                ) : (
                  <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-originCerulean" />
                )}
                <span className="text-originSubtle">
                  <strong className="uppercase text-originInk">[{evt.step}]</strong>{" "}
                  {evt.message}
                </span>
              </div>
            ))}
            {ghEvents.some(evt => evt.item) && (
              <Link href="/resume#kb-projects" className="inline-block pt-2 font-semibold text-originDeep underline">
                Choose projects for your master resume
              </Link>
            )}
          </div>
        )}
      </section>

      {/* Manual Knowledge Base Entry */}
      <form onSubmit={handleCreate} className="origin-card space-y-4 p-5 sm:p-6">
        <div className="grid gap-3 sm:grid-cols-4">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Story / Project title"
            required
            className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep sm:col-span-3"
          />
          <select
            value={category}
            onChange={(e) =>
              setCategory(e.target.value as KnowledgeBaseItem["category"])
            }
            className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm font-medium text-originInk outline-none"
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c.charAt(0).toUpperCase() + c.slice(1)}
              </option>
            ))}
          </select>
        </div>
        <textarea
          rows={3}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Describe architecture, metrics, trade-offs, and outcomes..."
          required
          className="w-full rounded-2xl border border-originSlate/25 bg-originCanvas p-4 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
        />
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="origin-pill origin-btn-mono flex items-center gap-1.5 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {saving ? "Embedding & Saving..." : "Add to Knowledge Base"}
          </button>
        </div>
      </form>

      <div className="grid gap-5 md:grid-cols-2">
        {items.map((item) => (
          <div id={`entry-${item.id}`} key={item.id} className="origin-card scroll-mt-24 space-y-3 p-5 target:ring-2 target:ring-originCerulean sm:p-6">
            <div className="flex items-center justify-between">
              <span className="origin-btn-mono rounded-full bg-originMist/45 px-3 py-1 text-originDeep">
                {item.category}
              </span>
              <div className="flex items-center gap-2">
                {item.embedded ? (
                  <span className="flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-medium text-originSuccess">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Embedded
                  </span>
                ) : (
                  <span className="flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-originWarn">
                    <Clock className="h-3.5 w-3.5" /> Pending
                  </span>
                )}
                <button
                  onClick={() => handleDelete(item.id)}
                  className="rounded-full p-1.5 text-originSlate hover:bg-red-50 hover:text-originDanger"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
            <h3 className="font-serif text-xl font-normal tracking-tight text-originInk">
              {item.title}
            </h3>
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-originSubtle">
              {item.content}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
