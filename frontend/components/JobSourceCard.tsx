"use client";

import { useState } from "react";
import Image from "next/image";
import { ArrowUpRight, Building2, Globe2, Linkedin } from "lucide-react";
import type { JobMatch } from "@/lib/supabase";

const platforms = [
  ["linkedin.com", "LinkedIn"],
  ["x.com", "X"],
  ["twitter.com", "X"],
  ["greenhouse.io", "Greenhouse"],
  ["lever.co", "Lever"],
  ["ashbyhq.com", "Ashby"],
  ["myworkdayjobs.com", "Workday"],
  ["indeed.com", "Indeed"],
  ["wellfound.com", "Wellfound"],
  ["ycombinator.com", "Y Combinator"],
] as const;

export function readSourceUrl(value?: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function JobSourceCard({ job }: {
  job: Pick<JobMatch, "url" | "discovery_source_url" | "company">;
}) {
  const [failedIcon, setFailedIcon] = useState<string>();
  const url = readSourceUrl(job.discovery_source_url) ?? readSourceUrl(job.url);
  if (!url) return null;

  const host = url.hostname.replace(/^www\./, "");
  const platform = platforms.find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1];
  const careers = !platform && (
    /(?:^|\/)(?:careers?|jobs)(?:\/|$)/i.test(url.pathname) || /^(?:careers?|jobs)\./i.test(host)
  );
  const label = platform ?? (careers ? `${job.company} careers` : host);
  const favicon = careers && url.protocol === "https:" && !url.port && /^[\w.-]+\.[a-z]{2,}$/i.test(host)
    && !/\.(?:local|localhost|internal|lan|test|invalid|home)$/i.test(host)
    ? `${url.origin}/favicon.ico`
    : undefined;

  return (
    <a className="job-source-card" href={url.href} target="_blank" rel="noopener noreferrer"
      aria-label={`Open source for ${job.company} on ${label}`}
      title={label === host ? host : `${label} · ${host}`}>
      <span className="job-source-icon" data-platform={platform} aria-hidden="true">
        {favicon && failedIcon !== favicon
          ? <Image src={favicon} width={22} height={22} alt="" unoptimized referrerPolicy="no-referrer"
              onError={() => setFailedIcon(favicon)} />
          : platform === "LinkedIn" ? <Linkedin size={15} />
          : platform === "X" ? <span>𝕏</span>
          : careers ? <Building2 size={15} /> : <Globe2 size={15} />}
      </span>
      <span className="job-source-text">
        <strong>{label}</strong>
        {label !== host && <small>{host}</small>}
      </span>
      <ArrowUpRight size={13} aria-hidden="true" />
    </a>
  );
}
