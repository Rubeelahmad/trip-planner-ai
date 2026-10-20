import Link from "next/link";
import type { ReactNode } from "react";
import { safeHref } from "@/lib/siteTheme";

/**
 * Renders the small markdown subset an agency can write (paragraphs, # / ## headings, **bold**, *italic*, - lists and
 * [text](url) links) as React elements. Nothing here ever becomes HTML, so there is nothing to inject into; links go
 * through safeHref, which only allows in-site paths, https, mailto and tel.
 */
function inline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyPrefix}-${n++}`;
    if (m[1] !== undefined) {
      const href = safeHref(m[2]);
      const external = /^https:/i.test(href);
      out.push(
        href.startsWith("/") ? (
          <Link key={key} href={href} className="font-medium underline underline-offset-2" style={{ color: "var(--site-link, var(--brand))" }}>
            {m[1]}
          </Link>
        ) : (
          <a key={key} href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})} className="font-medium underline underline-offset-2" style={{ color: "var(--site-link, var(--brand))" }}>
            {m[1]}
          </a>
        )
      );
    } else if (m[3] !== undefined) {
      out.push(<strong key={key}>{m[3]}</strong>);
    } else {
      out.push(<em key={key}>{m[4]}</em>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export default function RichText({ text, className }: { text: string; className?: string }) {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return (
    <div className={className ?? "space-y-4 leading-relaxed"}>
      {blocks.map((block, i) => {
        const key = `b${i}`;
        if (/^##\s+/.test(block)) return <h3 key={key} className="site-heading text-xl font-semibold" style={{ color: "var(--site-heading, inherit)" }}>{inline(block.replace(/^##\s+/, ""), key)}</h3>;
        if (/^#\s+/.test(block)) return <h2 key={key} className="site-heading text-2xl font-semibold" style={{ color: "var(--site-heading, inherit)" }}>{inline(block.replace(/^#\s+/, ""), key)}</h2>;
        const lines = block.split("\n");
        if (lines.every((l) => /^[-*]\s+/.test(l))) {
          return (
            <ul key={key} className="list-disc space-y-1 ps-5">
              {lines.map((l, j) => (
                <li key={`${key}-${j}`}>{inline(l.replace(/^[-*]\s+/, ""), `${key}-${j}`)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={key}>
            {lines.map((l, j) => (
              <span key={`${key}-${j}`}>
                {j > 0 && <br />}
                {inline(l, `${key}-${j}`)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
