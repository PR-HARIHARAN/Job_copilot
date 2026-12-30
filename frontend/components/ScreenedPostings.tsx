import { ArrowUpRight, TriangleAlert } from "lucide-react";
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
  return <section className="search-picks" aria-label="Other postings">
    <div className="search-picks-heading">
      <strong>Other postings</strong>
      <span>{postings.length} {postings.length === 1 ? "posting" : "postings"}</span>
    </div>
    {postings.some(p => !p.url && !p.discovery_source_url) &&
      <p className="search-empty">Some links weren’t saved in this earlier search.</p>}
    {postings.map((posting, index) => {
      const { title, location } = posting;
      const verdict = posting.scoring==="failed" ? "scoring_failed" : posting.scoring ?? posting.verdict;
      const reason = posting.scoring==="failed" ? "Scoring failed. Retry with the saved description." :
        posting.scoring==="deferred" ? "Passed verification. Waiting for the next scoring batch." : posting.reason;
      const destination = readSourceUrl(posting.discovery_source_url) ?? readSourceUrl(posting.url);
      const company = posting.company || destination?.hostname || `Posting ${index + 1}`;
      const viewOnly = !!posting.discovery_source_url || ["closed", "unsafe", "listing"].includes(verdict);
      return <article key={`${index}-${posting.url ?? company}`} className="screened-posting">
        <header>
          <strong>{company}</strong>
          <span className="screening-tag" data-verdict={verdict}>
            {verdict === "unsafe" && <TriangleAlert size={12} aria-hidden="true" />}
            {tags[verdict] ?? "Not selected"}
          </span>
        </header>
        {(title || location) && <div>{[title, location].filter(Boolean).join(" · ")}</div>}
        {reason && <p>{reason}</p>}
        {destination && <footer>
          <span>{destination.hostname.replace(/^www\./, "")}</span>
          <PostingLink url={destination.href} name={[company, title].filter(Boolean).join(" ")} viewOnly={viewOnly} />
        </footer>}
      </article>;
    })}
  </section>;
}
