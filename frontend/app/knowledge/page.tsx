"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2, CheckCircle2, Clock, RefreshCw } from "lucide-react";
import { apiFetch } from "@/lib/api";
import type { KnowledgeBaseItem } from "@/lib/supabase";

const CATEGORIES: KnowledgeBaseItem["category"][] = [
  "project",
  "story",
  "skill",
  "failure",
];

export default function KnowledgePage() {
  const [items, setItems] = useState<KnowledgeBaseItem[]>([]);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<KnowledgeBaseItem["category"]>("project");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);

  async function loadItems() {
    const res = await apiFetch<{ items: KnowledgeBaseItem[] }>("/api/kb");
    setItems(res.items);
  }

  useEffect(() => {
    loadItems();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ item: KnowledgeBaseItem }>("/api/kb", {
        method: "POST",
        body: JSON.stringify({ title, category, content }),
      });
      setItems((prev) => [res.item, ...prev]);
      setTitle("");
      setContent("");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    await apiFetch(`/api/kb/${id}`, { method: "DELETE" });
    setItems((prev) => prev.filter((item) => item.id !== id));
  }

  async function handleSyncEmbeddings() {
    await apiFetch("/api/kb/sync-embeddings", { method: "POST" });
    await loadItems();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-4xl font-light tracking-tight text-originInk">
            Global Knowledge Base
          </h1>
          <p className="mt-1 text-sm text-originSubtle">
            Projects, metrics, and failure stories embedded via Voyage AI (<code className="font-mono text-originDeep">voyage-3-lite</code>).
          </p>
        </div>
        <button
          onClick={handleSyncEmbeddings}
          className="origin-pill origin-btn-mono flex items-center gap-1.5 rounded-full border border-originSlate/30 bg-white px-4 py-2 text-originDeep hover:border-originDeep"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Sync Missing Embeddings
        </button>
      </div>

      <form onSubmit={handleCreate} className="origin-card space-y-4 p-6">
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
          <div key={item.id} className="origin-card space-y-3 p-6">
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
            <p className="text-xs leading-relaxed text-originSubtle">{item.content}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
