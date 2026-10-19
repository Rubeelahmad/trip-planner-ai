"use client";

/**
 * Renders an AI-drafted itinerary (markdown) with hand-written, readable
 * styles — the project has no typography plugin, so every element the
 * planner produces (headings, lists, tables, emphasis, links) is styled
 * explicitly here.
 */
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const COMPONENTS: Components = {
  h1: ({ children }) => <h3 className="mb-2 mt-6 text-base font-bold tracking-tight first:mt-0">{children}</h3>,
  h2: ({ children }) => (
    <h4 className="mb-2 mt-6 border-b border-border pb-1.5 text-sm font-bold tracking-tight first:mt-0">{children}</h4>
  ),
  h3: ({ children }) => <h5 className="mb-1.5 mt-4 text-sm font-semibold first:mt-0">{children}</h5>,
  h4: ({ children }) => (
    <h6 className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wide text-muted first:mt-0">{children}</h6>
  ),
  h5: ({ children }) => (
    <h6 className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wide text-muted first:mt-0">{children}</h6>
  ),
  h6: ({ children }) => (
    <h6 className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wide text-muted first:mt-0">{children}</h6>
  ),
  p: ({ children }) => <p className="my-2 leading-relaxed first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 marker:text-brand/70">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 marker:font-semibold marker:text-muted">{children}</ol>,
  li: ({ children }) => <li className="pl-0.5 leading-relaxed [&>ol]:my-1 [&>p]:my-0.5 [&>ul]:my-1">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="text-muted">{children}</del>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand"
    >
      {children}
    </a>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3 rounded-r-lg border-l-2 border-brand/50 bg-brand/5 py-1.5 pl-3 pr-2 text-foreground/80">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-5 border-border" />,
  code: ({ children }) => (
    <code className="rounded bg-foreground/6 px-1 py-0.5 font-mono text-[0.85em]">{children}</code>
  ),
  pre: ({ children }) => (
    <pre className="my-3 overflow-x-auto rounded-lg bg-foreground/5 p-3 text-xs [&>code]:bg-transparent [&>code]:p-0">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="scrollbar-brand my-3 overflow-x-auto rounded-xl border border-border">
      {/* `min-w-105` only from `sm` up — same reasoning as components/ui's
         * shared Table: an unconditional floor pads a narrow table out with
         * dead whitespace and forces extra horizontal scroll on a phone. */}
      <table className="w-full border-collapse text-left text-xs sm:min-w-105">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-foreground/4">{children}</thead>,
  tr: ({ children }) => <tr className="border-b border-border/70 last:border-0">{children}</tr>,
  th: ({ children }) => (
    <th className="whitespace-nowrap px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="px-3 py-2 align-top leading-relaxed">{children}</td>,
  img: () => null,
};

/** The planner sometimes emits literal <br> tags, which react-markdown
 * (rightly) doesn't render as HTML: keep table rows on one line, and turn
 * the rest into real markdown line breaks. */
function normalizeBreaks(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .map((line) =>
      line.trimStart().startsWith("|") ? line.replace(/<br\s*\/?>/gi, " · ") : line.replace(/<br\s*\/?>/gi, "  \n")
    )
    .join("\n");
}

export function ItineraryMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="text-[13px] text-foreground/90">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {normalizeBreaks(markdown)}
      </ReactMarkdown>
    </div>
  );
}
