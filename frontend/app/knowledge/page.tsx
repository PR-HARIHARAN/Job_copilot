"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { GitHubProfilePreview, GitHubRepoOption } from "@/components/GitHubPreview";
import { ArrowUpRight, Check, GitFork, Github, Lock, Plus, RefreshCw, Star, Trash2, X } from "lucide-react";
import { apiFetch, completeGitHubOAuth, connectGitHubAndListRepos, disconnectGitHub, getGitHubOAuthUrl, getGitHubStatus, streamGitHubImport, type GitHubRepo } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import type { KnowledgeBaseItem } from "@/lib/supabase";

const categories:[KnowledgeBaseItem["category"],string][]=[["project","Project"],["story","Story"],["skill","Skill"],["failure","Lesson learned"]];

function ProjectRepoPreview({ item, repos }: { item: KnowledgeBaseItem; repos: GitHubRepo[] }) {
  if (item.category !== "project") return null;
  const repository = item.content.match(/^Repository:\s*https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/?\s*$/im);
  if (!repository) return null;
  const [, owner, name] = repository;
  const fullName = `${owner}/${name}`;
  const repo = repos.find(candidate => candidate.full_name.toLowerCase() === fullName.toLowerCase());
  return (
    <a className="knowledge-project-repo" href={`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`}
      target="_blank" rel="noopener noreferrer" aria-label={`Open ${fullName} on GitHub`}>
      <div className="knowledge-project-repo-head">
        <span><small>{owner}/</small><strong>{name} <ArrowUpRight size={13} /></strong></span>
        <Image src={`https://github.com/${encodeURIComponent(owner)}.png?size=80`}
          width={36} height={36} alt="" unoptimized referrerPolicy="no-referrer" />
      </div>
      <div className="github-repo-meta">
        {repo?.language && <span>{repo.language}</span>}
        {repo && <span aria-label={`${repo.stargazers_count} stars`}><Star size={11} /> {repo.stargazers_count}</span>}
        {repo?.forks_count !== undefined && <span aria-label={`${repo.forks_count} forks`}><GitFork size={11} /> {repo.forks_count}</span>}
        {repo?.private && <span><Lock size={11} /> Private</span>}
        <Github className="knowledge-project-repo-mark" size={14} aria-hidden="true" />
      </div>
    </a>
  );
}

export default function KnowledgePage(){
  const [items,setItems]=useState<KnowledgeBaseItem[]>([]);
  const [title,setTitle]=useState(""),[content,setContent]=useState("");
  const [category,setCategory]=useState<KnowledgeBaseItem["category"]>("project");
  const [adding,setAdding]=useState(false),[busy,setBusy]=useState(false);
  const [repos,setRepos]=useState<GitHubRepo[]>([]),[selected,setSelected]=useState<string[]>([]);
  const [githubName,setGithubName]=useState("");
  const [notice,setNotice]=useState(""),[error,setError]=useState("");
  const load=async()=>{try{const r=await apiFetch<{items:KnowledgeBaseItem[]}>("/api/kb");setItems(r.items||[])}catch(cause){setError((cause as Error).message)}};
  const [githubNeedsReconnect, setGithubNeedsReconnect] = useState(false);
  const startedGitHub = useRef(false);

  useEffect(() => {
    if (startedGitHub.current) return;
    startedGitHub.current = true;
    void load();

    async function initializeGitHub() {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      const state = params.get("state");
      try {
        if (code && state) {
          window.history.replaceState({}, "", "/knowledge");
          const connected = await completeGitHubOAuth(code, state, `${window.location.origin}/knowledge`);
          setGithubName(connected.github_username);
          setRepos(connected.repos);
          return;
        }
        const status = await getGitHubStatus();
        if (!status.connected) return;
        setGithubName(status.github_username);
        if (!status.has_token) {
          setGithubNeedsReconnect(true);
          return;
        }
        const connected = await connectGitHubAndListRepos({});
        setGithubName(connected.github_username);
        setRepos(connected.repos);
      } catch (cause) {
        const message = (cause as Error).message;
        if (/reconnect github|github api error \(401\)|bad credentials/i.test(message)) {
          setGithubNeedsReconnect(true);
          setRepos([]);
          setSelected([]);
        } else {
          setError(message);
        }
      }
    }
    void initializeGitHub();
  }, []);
  async function add(e:React.FormEvent){e.preventDefault();if(!title.trim()||!content.trim())return;setBusy(true);try{await apiFetch("/api/kb",{method:"POST",body:JSON.stringify({title,category,content})});setTitle("");setContent("");setAdding(false);await load();setNotice("Knowledge added")}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
  async function remove(id:string){if(!window.confirm("Remove this knowledge item?"))return;try{await apiFetch(`/api/kb/${id}`,{method:"DELETE"});setItems(v=>v.filter(i=>i.id!==id))}catch(cause){setError((cause as Error).message)}}
  async function sync(){
    setBusy(true);setError("");setNotice("");
    try{
      const result=await apiFetch<{synced:number;skipped:number;failed:number;items:{title:string;status:string;stage?:string}[]}>(
        "/api/kb/sync-embeddings",{method:"POST"});
      await load();
      const counts = `${result.synced} synced · ${result.skipped} already in your library`;
      if(result.failed){
        const failed = result.items.filter(item=>item.status==="failed").map(item=>`${item.title} (${item.stage})`);
        setError(`${counts} · ${result.failed} failed — ${failed.join(", ")}. Sync again to retry missing items.`);
      }else setNotice(counts);
    }catch(cause){setError((cause as Error).message)}finally{setBusy(false)}
  }
  async function connect() {
    setError("");
    const origin = window.location.origin;
    try {
      const result = await getGitHubOAuthUrl(`${origin}/knowledge`);
      window.location.href = result.url;
    } catch (cause) {
      const message = (cause as Error).message;
      if (!/not configured/i.test(message)) { setError(message); return; }
      const { data, error: userError } = await supabase.auth.getUser();
      if (userError) { setError(userError.message); return; }
      const options = { scopes: "read:user", redirectTo: `${origin}/auth/callback?next=%2Fknowledge` };
      const linked = data.user?.identities?.some(identity => identity.provider === "github");
      const { error } = linked
        ? await supabase.auth.signInWithOAuth({ provider: "github", options })
        : await supabase.auth.linkIdentity({ provider: "github", options });
      if (error) setError(error.message);
    }
  }
  async function disconnect(){try{await disconnectGitHub();setGithubName("");setGithubNeedsReconnect(false);setRepos([]);setSelected([])}catch(cause){setError((cause as Error).message)}}
  async function importRepos(){const chosen=repos.filter(r=>selected.includes(r.full_name));if(!chosen.length)return;setBusy(true);setNotice("");setError("");try{await streamGitHubImport({repos:chosen.map(r=>({full_name:r.full_name,name:r.name,html_url:r.html_url,description:r.description,language:r.language,topics:r.topics,user_notes:""}))},evt=>setNotice(evt.message));await load();setSelected([])}catch(cause){setNotice("");setError((cause as Error).message)}finally{setBusy(false)}}
  return (
    <div className="panel-page knowledge-page">
      <header className="panel-header">
        <div>
          <h1>Knowledge</h1>
          <p>Projects, stories and skills JobCopilot can use in your answers.</p>
        </div>
        <div className="panel-header-actions">
          <button className="dark-button" type="button" onClick={() => setAdding(value => !value)}>
            {adding ? <X size={14} /> : <Plus size={14} />} {adding ? "Close form" : "Add story"}
          </button>
          <Link href="/copilot" className="icon-button" aria-label="Back to chat"><X size={16} /></Link>
        </div>
      </header>

      {error && <div className="chat-error" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError("")}><X size={14} /></button></div>}
      {notice && <div className="panel-notice" role="status"><Check size={13} /> {notice}</div>}

      <div className="knowledge-layout">
        <section className="knowledge-section" aria-labelledby="knowledge-library-title">
          <div className="knowledge-section-header">
            <h2 id="knowledge-library-title">Library <span className="count-badge">{items.length}</span></h2>
            <button className="subtle-button" type="button" disabled={busy} onClick={() => void sync()}>
              <RefreshCw size={13} /> Sync embeddings
            </button>
          </div>
          <div className="knowledge-library-content">
          {adding && <form className="preference-card knowledge-form" onSubmit={add}>
            <h3>Add to knowledge</h3>
            <div className="preference-row"><label htmlFor="kb-title">Title</label><input id="kb-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="A project, skill or career story" required /></div>
            <div className="preference-row"><label htmlFor="kb-category">Type</label><select id="kb-category" value={category} onChange={e => setCategory(e.target.value as KnowledgeBaseItem["category"])}>{categories.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></div>
            <div className="preference-row"><label htmlFor="kb-content">What happened?</label><textarea id="kb-content" rows={5} value={content} onChange={e => setContent(e.target.value)} placeholder="Include your role, what you built, and the outcome." required /></div>
            <button className="dark-button" type="submit" disabled={busy}>Save knowledge</button>
          </form>}
          {items.length > 0 && <div className="knowledge-grid">
            {items.map(item => <article className="preference-card knowledge-entry" id={`entry-${item.id}`} key={item.id}>
              <div className="section-row">
                <div><span className="status-pill">{item.category}</span><h3>{item.title}</h3></div>
                <button type="button" className="icon-button" aria-label={`Delete ${item.title}`} onClick={() => void remove(item.id)}><Trash2 size={15} /></button>
              </div>
              <ProjectRepoPreview item={item} repos={repos} />
              <div className="knowledge-entry-content" tabIndex={0} role="region" aria-label={`${item.title} description`}>
                <p className="job-summary">{item.content}</p>
              </div>
              <small>{item.embedded ? "Ready for retrieval" : "Waiting for embedding"}</small>
            </article>)}
          </div>}
          </div>
        </section>

        <section className="knowledge-section knowledge-github" aria-labelledby="knowledge-github-title">
          <div className="knowledge-section-header">
            <h2 id="knowledge-github-title"><Github size={16} /> GitHub projects</h2>
            {githubName && !githubNeedsReconnect && <button className="subtle-button" type="button" onClick={() => void disconnect()}>Disconnect</button>}
          </div>
          {(githubNeedsReconnect || !githubName)
            ? <div className="knowledge-github-connect">
                <p role={githubNeedsReconnect ? "status" : undefined}>{githubNeedsReconnect
                  ? "Reconnect GitHub to restore access to your repositories. Your imported projects are still in the library."
                  : "Connect GitHub to import repository details into your library."}</p>
                <button className="subtle-button" type="button" onClick={() => void connect()}>
                  {githubNeedsReconnect ? "Reconnect GitHub" : "Connect GitHub"}
                </button>
              </div>
            : <GitHubProfilePreview username={githubName} repoCount={repos.length} />}
          {repos.length > 0 && <>
            <div className="repo-list" tabIndex={0} role="region" aria-label="GitHub repositories">
              {repos.map(repo => (
                <GitHubRepoOption key={repo.full_name} repo={repo} checked={selected.includes(repo.full_name)}
                  onChange={checked => setSelected(values => checked
                    ? [...values, repo.full_name]
                    : values.filter(name => name !== repo.full_name))}
                />
              ))}
            </div>
            <button className="dark-button" type="button" onClick={() => void importRepos()} disabled={busy || !selected.length}>Import {selected.length} selected</button>
          </>}
        </section>
      </div>
    </div>
  );
}
