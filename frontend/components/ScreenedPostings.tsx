import { ArrowUpRight, ChevronDown, Search, TriangleAlert } from "lucide-react";
import { readSourceUrl } from "./JobSourceCard";

export type ScreenedPosting = {
  company: string;
  title?: string;
  location?: string;
  url?: string;
  discovery_source_url?: string | null;
  job_id?: string | null;
  scoring?: "failed" | "deferred";
  verdict: string;
  reason?: string;
};

const tags: Record<string, string> = {
  deferred: "Awaiting scoring", scoring_failed: "Scoring failed", open: "Passed checks", uncertain: "Needs verification", closed: "Closed",
  unsafe: "Safety concern", listing: "Incomplete listing", role: "Role mismatch",
  experience: "Experience mismatch", location: "Location mismatch",
  duplicate: "Duplicate", failed: "Check failed", excluded: "Excluded",
};

export function PostingLink({ url, name, viewOnly = false }: {
  url?: string | null; name: string; viewOnly?: boolean;
}) {
  const destination = readSourceUrl(url);
  if (!destination) return null;
  const label = viewOnly ? "View source" : "Apply on site";
  return <a className="posting-link" href={destination.href} target="_blank" rel="noopener noreferrer"
    aria-label={`${label} for ${name} on ${destination.hostname}`}>
    {label} <ArrowUpRight size={14} aria-hidden="true" />
  </a>;
}

export function ScreenedPostings({ postings }: { postings: ScreenedPosting[] }) {
  if (!postings.length) return null;
  return <details className="search-picks other-postings">
    <summary className="search-picks-heading">
      <strong>Other postings</strong>
      <span>{postings.length}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
    <div className="other-postings-list">
      {postings.map((posting, index) => {
        const { title, location } = posting;
        const verdict = posting.scoring === "failed" ? "scoring_failed" : posting.scoring ?? posting.verdict;
        const reason = posting.scoring === "failed" ? "Scoring failed. Retry with the saved description." :
          posting.scoring === "deferred" ? "Passed verification. Waiting for the next scoring batch." : posting.reason;
        const source = readSourceUrl(posting.discovery_source_url);
        const destination = readSourceUrl(posting.url) ?? source;
        const company = posting.company || destination?.hostname || `Posting ${index + 1}`;
        const name = [posting.company, title].filter(Boolean).join(" ").trim();
        const search = !destination && name && !posting.url && !posting.discovery_source_url
          ? `https://www.google.com/search?q=${encodeURIComponent(name + " careers")}` : null;
        const sourceOnly = source && source.href === destination?.href;
        return <article key={`${index}-${posting.url ?? company}`} className="screened-posting">
          <header>
            <strong>{destination ? <a className="posting-title" href={destination.href}
              target="_blank" rel="noopener noreferrer" aria-label={`Open ${name || company} on ${destination.hostname}`}>
              {company} <ArrowUpRight size={14} aria-hidden="true" />
            </a> : company}</strong>
            <span className="screening-tag" data-verdict={verdict}>
              {verdict === "unsafe" && <TriangleAlert size={12} aria-hidden="true" />}
              {tags[verdict] ?? "Not selected"}
            </span>
          </header>
          {(title || location) && <div>{[title, location].filter(Boolean).join(" · ")}</div>}
          {reason && <p>{reason}</p>}
          <footer>
            {destination ? <>
              <span>{destination.hostname.replace(/^www\./, "")}</span>
              {source && !sourceOnly && <PostingLink url={source.href} name={name || company} viewOnly />}
            </> : <>
              <span>Original link unavailable</span>
              {search && <a className="posting-search" href={search} target="_blank" rel="noopener noreferrer"
                aria-label={`Search Google for ${name} careers`}><Search size={12} aria-hidden="true" />Search Google</a>}
            </>}
          </footer>
        </article>;
      })}
    </div>
  </details>;
}
