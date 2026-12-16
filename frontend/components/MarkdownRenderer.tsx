"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownRenderer({
  content,
  inverted = false,
}: {
  content: string;
  inverted?: boolean;
}) {
  const normalizedContent = content
    .split("\n")
    .map((line) => (line.trimStart().startsWith("|") ? line.replace(/<br\s*\/?>/gi, " · ") : line))
    .join("\n");

  return (
    <div
      className={`text-sm leading-relaxed break-words ${
        inverted ? "text-white" : "text-originInk"
      }`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mt-3 mb-1.5 font-serif text-xl font-normal tracking-tight first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-3 mb-1.5 font-serif text-lg font-normal tracking-tight first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-2.5 mb-1 text-sm font-semibold first:mt-0">
              {children}
            </h3>
          ),
          p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
          ul: ({ children }) => (
            <ul className="mb-2 list-disc space-y-1 pl-5 last:mb-0">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-2 list-decimal space-y-1 pl-5 last:mb-0">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold">{children}</strong>
          ),
          blockquote: ({ children }) => (
            <blockquote
              className={`my-2 border-l-2 pl-3 italic ${
                inverted
                  ? "border-white/50 text-white/90"
                  : "border-originCerulean text-originSubtle"
              }`}
            >
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className={`underline underline-offset-2 ${
                inverted ? "text-originMist" : "text-originDeep hover:text-originCerulean"
              }`}
            >
              {children}
            </a>
          ),
          code: ({ className, children }) => {
            const isBlock = Boolean(className);
            if (isBlock) {
              return (
                <code className="block overflow-x-auto rounded-xl bg-originInk p-3 font-mono text-xs text-white">
                  {children}
                </code>
              );
            }
            return (
              <code
                className={`rounded px-1.5 py-0.5 font-mono text-[12px] ${
                  inverted
                    ? "bg-white/15 text-white"
                    : "bg-originMist/45 text-originDeep"
                }`}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => <pre className="my-2 overflow-x-auto">{children}</pre>,
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto">
              <table className="w-full border-collapse text-xs">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border border-originMist bg-originCanvas px-2.5 py-1.5 text-left font-semibold text-originInk">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border border-originMist px-2.5 py-1.5">{children}</td>
          ),
        }}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
}
