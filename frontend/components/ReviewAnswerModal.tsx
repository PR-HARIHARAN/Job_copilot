"use client";

import { useState } from "react";
import { Button, Modal } from "glisse";
import { apiFetch } from "@/lib/api";
import type { ApplicationAnswer } from "@/lib/supabase";

export interface AnswerReview {
  question: string;
  text: string;
  answerId?: string;
}

export function ReviewAnswerModal({ jobId, answers, review, onClose, onSaved }: {
  jobId: string;
  answers: ApplicationAnswer[];
  review: AnswerReview;
  onClose: () => void;
  onSaved: (answer: ApplicationAnswer) => void;
}) {
  const [target, setTarget] = useState(review.answerId || "");
  const [question, setQuestion] = useState(review.question);
  const [text, setText] = useState(review.text);
  const [newId] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const existing = answers.find(a => a.id === target);
  const fieldClass = "mt-1 w-full rounded-xl border border-originMist bg-white p-3 text-sm text-originInk";

  async function save() {
    setSaving(true);
    setError("");
    try {
      const { answer } = await apiFetch<{ answer: ApplicationAnswer }>(
        existing ? `/api/answers/${existing.id}` : `/api/jobs/${jobId}/answers`,
        {
          method: existing ? "PATCH" : "POST",
          body: JSON.stringify(existing ? { final_answer: text.trim() } :
            { id: newId, question: question.trim(), final_answer: text.trim() }),
        }
      );
      onSaved(answer);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onOpenChange={(open) => { if (!open && !saving) onClose(); }} size="md">
      <Modal.Header><Modal.Title>Review application answer</Modal.Title></Modal.Header>
      <Modal.Body>
        <div className="space-y-4 text-sm">
          <label className="block">Save to
            <select className={fieldClass} value={target} disabled={saving} onChange={e => setTarget(e.target.value)}>
              <option value="">New application question</option>
              {answers.map(a => <option key={a.id} value={a.id}>{a.question}</option>)}
            </select>
          </label>
          {!existing && <label className="block">Application question
            <textarea className={fieldClass} rows={2} maxLength={8000} value={question} disabled={saving} onChange={e => setQuestion(e.target.value)} />
          </label>}
          {existing && <details><summary className="cursor-pointer text-originDeep">Current saved answer</summary>
            <p className="mt-2 whitespace-pre-wrap">{existing.final_answer || existing.draft_answer}</p>
          </details>}
          <label className="block">Your answer
            <textarea className={fieldClass} rows={7} value={text} disabled={saving} onChange={e => setText(e.target.value)} />
          </label>
          {error && <p role="alert" className="text-originDanger">{error}</p>}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button disabled={saving} onClick={onClose}>Cancel</Button>
        <Button variant="filled" loading={saving} disabled={!text.trim() || (!existing && !question.trim())}
          onClick={save}>{existing ? "Update answer" : "Save answer"}</Button>
      </Modal.Footer>
    </Modal>
  );
}
