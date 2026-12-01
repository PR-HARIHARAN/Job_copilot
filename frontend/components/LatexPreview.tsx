"use client";

import React from "react";

type Block =
  | { type: "center"; lines: string[] }
  | { type: "section"; text: string }
  | { type: "subsection"; text: string }
  | { type: "item"; text: string }
  | { type: "split"; left: string; right: string }
  | { type: "paragraph"; text: string };

/** Render inline LaTeX (\textbf, \textit, \texttt, \href, \textnormal, etc.) into React nodes. */
function renderInlineLatex(raw: string): React.ReactNode[] {
  let text = raw
    .replace(/\\vspace\{[^}]*\}/g, "")
    .replace(/\\hspace\{[^}]*\}/g, " ")
    .replace(/\\textbar\{\}|\\textbar\b|\\vert\b/g, "|")
    .replace(/\\&/g, "&")
    .replace(/\\%/g, "%")
    .replace(/\\#/g, "#")
    .replace(/\\\$/g, "$")
    .replace(/\\\\(\[[^\]]*\])?/g, "")
    .replace(/---/g, "—")
    .replace(/--/g, "–")
    .replace(/\\ /g, " ");

  // Tokenize balanced commands recursively
  const nodes: React.ReactNode[] = [];
  let i = 0;
  let keyIdx = 0;

  function readBraced(start: number): [string, number] {
    if (text[start] !== "{") return ["", start];
    let depth = 0;
    let j = start;
    while (j < text.length) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}") {
        depth--;
        if (depth === 0) {
          return [text.slice(start + 1, j), j + 1];
        }
      }
      j++;
    }
    return [text.slice(start + 1), text.length];
  }

  let buf = "";
  const flushBuf = () => {
    if (buf) {
      nodes.push(buf);
      buf = "";
    }
  };

  while (i < text.length) {
    if (text[i] === "{") {
      // Group like {\Huge \bfseries NAME}
      const [inner, nextPos] = readBraced(i);
      flushBuf();
      const isBold = inner.includes("\\bfseries");
      const isHuge = inner.includes("\\Huge");
      const isLarge = inner.includes("\\Large") || inner.includes("\\large");
      const cleanedInner = inner.replace(/\\(?:Huge|Large|large|bfseries|itshape|scshape)\s*/g, "");
      const rendered = renderInlineLatex(cleanedInner);
      nodes.push(
        <span
          key={keyIdx++}
          className={`${isBold ? "font-bold" : ""} ${
            isHuge ? "text-[22pt] leading-tight tracking-tight" : isLarge ? "text-[12.5pt]" : ""
          }`}
        >
          {rendered}
        </span>
      );
      i = nextPos;
      continue;
    }

    if (text[i] === "\\") {
      const cmdMatch = text.slice(i).match(/^\\([a-zA-Z]+)\*?/);
      if (cmdMatch) {
        const cmd = cmdMatch[1];
        let afterCmd = i + cmdMatch[0].length;
        while (text[afterCmd] === " ") afterCmd++;

        if (cmd === "href" && text[afterCmd] === "{") {
          const [url, afterUrl] = readBraced(afterCmd);
          const [label, afterLabel] = readBraced(afterUrl);
          flushBuf();
          nodes.push(
            <a
              key={keyIdx++}
              href={url}
              target="_blank"
              rel="noreferrer"
              className="text-black underline decoration-black/30 underline-offset-2 hover:decoration-black"
            >
              {renderInlineLatex(label)}
            </a>
          );
          i = afterLabel;
          continue;
        }

        if (
          ["textbf", "textit", "emph", "texttt", "textnormal", "underline", "small"].includes(cmd) &&
          text[afterCmd] === "{"
        ) {
          const [inner, nextPos] = readBraced(afterCmd);
          flushBuf();
          if (cmd === "textbf") {
            nodes.push(<strong key={keyIdx++} className="font-bold">{renderInlineLatex(inner)}</strong>);
          } else if (cmd === "textit" || cmd === "emph") {
            nodes.push(<em key={keyIdx++} className="italic">{renderInlineLatex(inner)}</em>);
          } else if (cmd === "texttt") {
            nodes.push(
              <code key={keyIdx++} className="rounded bg-slushBlueTint/40 px-1 font-mono text-[9pt]">
                {renderInlineLatex(inner)}
              </code>
            );
          } else if (cmd === "textnormal") {
            nodes.push(
              <span key={keyIdx++} className="font-normal text-[9.5pt] text-slushStone">
                {renderInlineLatex(inner)}
              </span>
            );
          } else if (cmd === "underline") {
            nodes.push(<span key={keyIdx++} className="underline">{renderInlineLatex(inner)}</span>);
          } else {
            nodes.push(<span key={keyIdx++}>{renderInlineLatex(inner)}</span>);
          }
          i = nextPos;
          continue;
        }

        // Unhandled command without brace or with optional arg
        if (text[afterCmd] === "[") {
          const closeBracket = text.indexOf("]", afterCmd);
          if (closeBracket !== -1) afterCmd = closeBracket + 1;
        }
        i = afterCmd;
        continue;
      }
    }

    if (text[i] === "$") {
      // Skip math delimiters around \vert
      i++;
      continue;
    }

    buf += text[i];
    i++;
  }
  flushBuf();
  return nodes;
}

function readBracedFrom(str: string, start: number): [string, number] {
  let depth = 0;
  let j = start;
  while (j < str.length) {
    if (str[j] === "{") depth++;
    else if (str[j] === "}") {
      depth--;
      if (depth === 0) return [str.slice(start + 1, j), j + 1];
    }
    j++;
  }
  return [str.slice(start + 1), str.length];
}

function parseLatexToBlocks(latex: string): Block[] {
  // Strip only unescaped LaTeX comments (preserve \% like 76\%)
  const withoutComments = latex.replace(/(?<!\\)%.*/g, "");
  const docMatch = withoutComments.match(/\\begin\{document\}([\s\S]*?)\\end\{document\}/);
  const body = docMatch ? docMatch[1] : withoutComments;

  const lines = body.split(/\r?\n/);
  const blocks: Block[] = [];
  let inCenter = false;
  let centerLines: string[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line) continue;

    if (line.startsWith("\\begin{center}")) {
      inCenter = true;
      centerLines = [];
      continue;
    }
    if (line.startsWith("\\end{center}")) {
      inCenter = false;
      if (centerLines.length) blocks.push({ type: "center", lines: centerLines });
      continue;
    }
    if (inCenter) {
      // Join continuation lines ending with "\"
      if (line === "\\") continue;
      centerLines.push(line);
      continue;
    }

    if (
      line.startsWith("\\begin{") ||
      line.startsWith("\\end{") ||
      line.startsWith("\\usepackage") ||
      line.startsWith("\\documentclass") ||
      line.startsWith("\\pagestyle") ||
      line.startsWith("\\setlength") ||
      line.startsWith("\\renewcommand") ||
      line.startsWith("\\setlist") ||
      line.startsWith("\\hypersetup") ||
      line.startsWith("\\titleformat") ||
      line.startsWith("\\titlespacing") ||
      line.startsWith("\\geometry")
    ) {
      continue;
    }

    if (line.startsWith("\\section")) {
      const braceIdx = line.indexOf("{");
      if (braceIdx !== -1) {
        const [secText] = readBracedFrom(line, braceIdx);
        blocks.push({ type: "section", text: secText });
        continue;
      }
    }

    if (line.startsWith("\\subsection")) {
      const braceIdx = line.indexOf("{");
      if (braceIdx !== -1) {
        const [subText] = readBracedFrom(line, braceIdx);
        blocks.push({ type: "subsection", text: subText });
        continue;
      }
    }

    if (line.startsWith("\\item")) {
      blocks.push({ type: "item", text: line.replace(/^\\item\s*/, "") });
      continue;
    }

    if (line.includes("\\hfill")) {
      const [left, ...rest] = line.split("\\hfill");
      blocks.push({ type: "split", left: left.trim(), right: rest.join("\\hfill").trim() });
      continue;
    }

    blocks.push({ type: "paragraph", text: line });
  }

  return blocks;
}

export function LatexPreview({ latex }: { latex: string }) {
  const blocks = parseLatexToBlocks(latex);

  if (!latex.trim()) {
    return (
      <div className="slush-card flex h-full min-h-[520px] items-center justify-center border-2 border-dashed border-black/15 p-8 text-center text-xs text-slushStone">
        Paste or upload a <code>.tex</code> file on the left to see the live A4 resume preview.
      </div>
    );
  }

  return (
    <div className="slush-card overflow-x-auto bg-slushBlueTint/30 p-4 sm:p-5">
      {/* A4 Sheet (210mm x 297mm) */}
      <div className="print-resume-sheet mx-auto min-h-[297mm] w-full max-w-[210mm] rounded-lg bg-white px-[0.5in] pb-[0.25in] pt-[0.32in] text-[10pt] leading-[1.32] text-black shadow-md">
        <div className="space-y-1 font-sans">
          {blocks.map((b, i) => {
            if (b.type === "center") {
              // Merge lines that belong to the contact row separated by \ $\vert$ \
              const merged: string[] = [];
              let contactBuf = "";
              for (const cl of b.lines) {
                if (cl.includes("\\href") || cl.includes("\\vert") || cl.includes("\\textbar")) {
                  contactBuf = contactBuf ? `${contactBuf} ${cl}` : cl;
                } else {
                  if (contactBuf) {
                    merged.push(contactBuf);
                    contactBuf = "";
                  }
                  merged.push(cl);
                }
              }
              if (contactBuf) merged.push(contactBuf);

              return (
                <div key={i} className="mb-2 text-center">
                  {merged.map((line, j) => (
                    <div key={j} className={j > 0 ? "mt-0.5 text-[8.8pt] leading-snug" : ""}>
                      {renderInlineLatex(line)}
                    </div>
                  ))}
                </div>
              );
            }

            if (b.type === "section") {
              return (
                <h2
                  key={i}
                  className="mt-2.5 border-b border-black pb-0.5 text-[11.5pt] font-bold tracking-tight text-black"
                >
                  {renderInlineLatex(b.text)}
                </h2>
              );
            }

            if (b.type === "subsection") {
              return (
                <h3 key={i} className="mt-1.5 text-[10pt] font-bold text-black">
                  {renderInlineLatex(b.text)}
                </h3>
              );
            }

            if (b.type === "split") {
              return (
                <div key={i} className="mt-1 flex items-baseline justify-between gap-4">
                  <span>{renderInlineLatex(b.left)}</span>
                  <span className="shrink-0 text-right">{renderInlineLatex(b.right)}</span>
                </div>
              );
            }

            if (b.type === "item") {
              return (
                <div key={i} className="flex items-start gap-2 pl-2 text-[9.5pt] leading-[1.3]">
                  <span className="mt-[5px] h-[4px] w-[4px] shrink-0 rounded-full bg-black" />
                  <span>{renderInlineLatex(b.text)}</span>
                </div>
              );
            }

            return (
              <p key={i} className="text-[9.5pt] leading-[1.3]">
                {renderInlineLatex(b.text)}
              </p>
            );
          })}
        </div>
      </div>
    </div>
  );
}
