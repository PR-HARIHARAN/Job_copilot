import type { ReactNode } from "react";
import Image from "next/image";
import { ArrowUpRight, GitFork, Lock, Star } from "lucide-react";
import type { GitHubRepo } from "@/lib/api";

export function GitHubProfilePreview({ username, repoCount }: { username: string; repoCount?: number }) {
  const profileUrl = `https://github.com/${encodeURIComponent(username)}`;

  return (
    <a className="github-profile-card" href={profileUrl} target="_blank" rel="noopener noreferrer">
      <Image src={`${profileUrl}.png?size=96`} width={42} height={42} alt=""
        unoptimized referrerPolicy="no-referrer" />
      <span>
        <strong>{username}</strong>
        <small>{repoCount === undefined ? "GitHub profile" :
          `${repoCount} ${repoCount === 1 ? "repository" : "repositories"} available to import`}</small>
      </span>
      <ArrowUpRight size={15} aria-hidden="true" />
    </a>
  );
}

export function GitHubLoadStatus({ loading, error, reconnect, onRetry, onConnect, disabled }: {
  loading: boolean; error: string; reconnect: boolean; disabled?: boolean;
  onRetry: () => void; onConnect: () => void;
}) {
  if (loading) return <p role="status" className="text-xs text-originSubtle">Loading GitHub repositories…</p>;
  if (!error) return null;
  return <div className="mb-2 space-y-2">
    <p role="alert" className="rounded-xl bg-[#42272d] px-3.5 py-2.5 text-xs text-originDanger">{error}</p>
    <div className="flex flex-wrap gap-2">
      {reconnect && <button className="dark-button" type="button" disabled={disabled} onClick={onConnect}>Reconnect GitHub</button>}
      <button className="subtle-button" type="button" disabled={disabled} onClick={onRetry}>Retry</button>
    </div>
  </div>;
}

export function GitHubRepoOption({ repo, checked, onChange, children }: {
  repo: GitHubRepo;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
}) {
  const repoPath = repo.full_name.split("/").map(encodeURIComponent).join("/");

  return (
    <article className="github-repo-card" data-selected={checked}>
      <input type="checkbox" aria-label={`Select ${repo.full_name} for import`}
        checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <div className="min-w-0">
        <a className="github-repo-title" href={`https://github.com/${repoPath}`}
          target="_blank" rel="noopener noreferrer">
          <strong>{repo.name}</strong><ArrowUpRight size={13} aria-hidden="true" />
        </a>
        {repo.description && <small className="github-repo-description">{repo.description}</small>}
        <div className="github-repo-meta">
          {repo.language && <span>{repo.language}</span>}
          <span aria-label={`${repo.stargazers_count} stars`}><Star size={11} /> {repo.stargazers_count}</span>
          {repo.forks_count !== undefined && <span aria-label={`${repo.forks_count} forks`}><GitFork size={11} /> {repo.forks_count}</span>}
          {repo.private && <span><Lock size={11} /> Private</span>}
        </div>
        {children}
      </div>
    </article>
  );
}
