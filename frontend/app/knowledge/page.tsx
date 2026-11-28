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
          <h1 className="text-4xl font-bold tracking-[-0.03em] text-black">
            Global Knowledge Base
          </h1>
          <p className="mt-1 text-sm text-slushStone">
            Projects, metrics, and failure stories embedded via Voyage AI (<code>voyage-3-lite</code>).
          </p>
        </div>
        <button
          onClick={handleSyncEmbeddings}
          className="slush-pill flex items-center gap-1.5 rounded-full border border-black/15 bg-white px-4 py-2.5 text-xs font-semibold text-black hover:bg-slushBlueTint"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Sync Missing Embeddings
        </button>
      </div>

      <form onSubmit={handleCreate} className="slush-card space-y-4 p-6">
        <div className="grid gap-3 sm:grid-cols-4">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Story / Project title"
            required
            className="rounded-full border border-black/15 bg-slushBlueTint/30 px-4 py-2.5 text-sm font-medium outline-none focus:border-slushBlue sm:col-span-3"
          />
          <select
            value={category}
            onChange={(e) =>
              setCategory(e.target.value as KnowledgeBaseItem["category"])
            }
            className="rounded-full border border-black/15 bg-white px-4 py-2.5 text-sm font-semibold outline-none"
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
          className="w-full rounded-[22px] border border-black/15 bg-slushBlueTint/20 p-4 text-sm outline-none focus:border-slushBlue"
        />
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="slush-pill flex items-center gap-1.5 rounded-full bg-black px-5 py-2.5 text-xs font-semibold text-white hover:bg-slushBlue disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {saving ? "Embedding & Saving..." : "Add to Knowledge Base"}
          </button>
        </div>
      </form>

      <div className="grid gap-5 md:grid-cols-2">
        {items.map((item) => (
          <div key={item.id} className="slush-card space-y-3 p-6">
            <div className="flex items-center justify-between">
              <span className="rounded-full bg-slushBlueTint px-3 py-1 text-[11px] font-bold uppercase text-slushBlueDeep">
                {item.category}
              </span>
              <div className="flex items-center gap-2">
                {item.embedded ? (
                  <span className="flex items-center gap-1 rounded-full bg-slushGreenTint px-2.5 py-0.5 text-[11px] font-bold text-black">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Embedded
                  </span>
                ) : (
                  <span className="flex items-center gap-1 rounded-full bg-slushYellowTint px-2.5 py-0.5 text-[11px] font-bold text-black">
                    <Clock className="h-3.5 w-3.5" /> Pending
                  </span>
                )}
                <button
                  onClick={() => handleDelete(item.id)}
                  className="rounded-full p-1.5 text-slushStone hover:bg-slushOrange/10 hover:text-slushOrange"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
            <h3 className="text-lg font-bold tracking-tight text-black">
              {item.title}
            </h3>
            <p className="text-xs leading-relaxed text-slushStone">{item.content}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
