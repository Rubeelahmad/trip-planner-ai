/** Parses the LLM-written itinerary markdown (see app/agents/itinerary.py's
 * prompt for the expected shape: intro line, day-by-day plan, a "Getting
 * there" section, a "Where to stay" section, a budget note) into sections a
 * template can render as day cards instead of a wall of markdown. The LLM's
 * output isn't guaranteed to match this shape exactly, so parsing is
 * best-effort — callers should fall back to plain markdown when no "day"
 * section is found. */

export type ItinerarySectionKind = "intro" | "day" | "flights" | "hotels" | "budget" | "other";

export interface ItinerarySection {
  kind: ItinerarySectionKind;
  title?: string;
  dayNumber?: number;
  body: string;
}

const HEADING_RE = /^#{1,4}\s+(.*)$/;
// Some models write pseudo-headings as a standalone bold line instead of a
// real markdown heading, e.g. "**Day 2: Kyoto**" on its own line. The
// capture group is [^*]+ (not .+) deliberately: a body line with two
// separate bold spans, e.g. "**Flight:** AB 123 ... - **USD 412.50**",
// starts and ends with "**" too, and with a greedy/non-greedy .+? capture
// the regex happily matched from the first "**" to the very last one,
// swallowing the whole line as a bogus heading — which both dropped that
// line out of whatever section it actually belonged to (leaving it empty)
// and created a garbled extra section from the leftover title text.
// Excluding "*" from the capture means this only matches a line that is a
// single, genuine bold span end to end.
const BOLD_LINE_RE = /^\*\*([^*]+?)\*\*:?\s*$/;
// Fallback for a model that skips markdown heading syntax entirely and
// just writes plain text. "Day N" can have more text after it (the day's
// title, e.g. "Day 1: Arrival & First Impressions") so only the line
// *start* needs to match; the other section markers require the *whole*
// line to be just that phrase (± a trailing colon) — those words are
// common enough in ordinary prose that requiring the full line keeps the
// false-positive rate low, while "Day" immediately followed by a number
// is distinctive enough on its own.
const PLAIN_DAY_RE = /^Day\s+\d+\b/i;
const PLAIN_SECTION_RE = /^(Getting there|Where to stay|Accommodation|Budget)\s*:?\s*$/i;

function extractHeadingTitle(line: string): string | null {
  // A real "#"-prefixed heading is unambiguous — "#" only ever means
  // "this is a heading" in Markdown, so it's trusted regardless of what
  // it says.
  const heading = line.match(HEADING_RE);
  if (heading) return heading[1].trim();

  // A standalone bold line is ambiguous, though: it's just as likely to
  // be an emphasized closing statement inside a section's own content
  // ("**Estimated total: $965**" as the last line of the Budget section)
  // as it is a genuine pseudo-heading ("**Day 2: Kyoto**"). Only trust it
  // as a heading when it actually looks like one of the itinerary's real
  // section types — otherwise leave it as body text, since misreading it
  // as a heading silently drops it out of whatever section it belongs to.
  const bold = line.match(BOLD_LINE_RE);
  if (bold) {
    const title = bold[1].trim();
    return classifyTitle(title).kind !== "other" ? title : null;
  }

  if (PLAIN_DAY_RE.test(line) || PLAIN_SECTION_RE.test(line)) return line.trim();
  return null;
}

function classifyTitle(title: string): { kind: ItinerarySectionKind; dayNumber?: number } {
  const dayMatch = title.match(/day\s*(\d+)/i);
  if (dayMatch) return { kind: "day", dayNumber: parseInt(dayMatch[1], 10) };
  if (/getting there/i.test(title)) return { kind: "flights" };
  if (/where.*stay|accommodation/i.test(title)) return { kind: "hotels" };
  if (/budget|cost estimate/i.test(title)) return { kind: "budget" };
  return { kind: "other" };
}

function isTableSeparatorRow(line: string): boolean {
  const t = line.trim();
  // A GFM delimiter row is only -, :, |, and whitespace, with at least one -
  // (distinguishes it from a blank line or a bare "|" line).
  return t.length > 0 && /^[-:|\s]+$/.test(t) && t.includes("-");
}

function isTableLikeRow(line: string): boolean {
  return line.includes("|") && line.trim().length > 0;
}

function flattenTableRow(line: string): string {
  const trimmed = line.trim();
  // The outer pipes are optional in GFM ("a | b" is as valid as "| a | b |") —
  // strip them if present rather than requiring them.
  const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return stripped
    .split("|")
    .map((cell) => cell.trim())
    .filter(Boolean)
    .join(" - ");
}

/** The itinerary prompt (app/agents/itinerary.py) now forbids Markdown
 * tables and `<br>` tags outright, but a model can still ignore that. This
 * is the shared fallback — used by both the chat view and the PDF export —
 * so a stray table never renders as raw `| a | b |` pipe syntax or a
 * literal "<br>" in the middle of a sentence (react-markdown doesn't
 * interpret raw HTML by default, so an unconverted `<br>` just shows as
 * text). Flattening to plain "cell - cell" prose reads better than a
 * malformed table either way.
 *
 * Works line-by-line rather than via multiline regexes spanning `\n` —
 * regex `\s*` boundaries on adjacent row matches were each independently
 * eating one of the two newlines left by the removed delimiter row,
 * fusing the header onto the first data row with no separator at all.
 * A table block is recognized by its defining GFM signature: a row
 * immediately followed by a delimiter row (`---|---`, with or without
 * outer pipes) — anything else, including headings/bullets/prose that
 * happens to contain a literal "|", passes through untouched. Idempotent
 * — safe to call on text that's already clean or already flattened. */
export function flattenStrayTables(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isTableLikeRow(line) && i + 1 < lines.length && isTableSeparatorRow(lines[i + 1])) {
      out.push(flattenTableRow(line));
      i += 2;
      while (i < lines.length && isTableLikeRow(lines[i]) && !isTableSeparatorRow(lines[i])) {
        out.push(flattenTableRow(lines[i]));
        i += 1;
      }
      continue;
    }
    out.push(line);
    i += 1;
  }
  // <br> conversion runs last, over the already-flattened text too — a
  // <br> that was inside a table cell is now part of a flattened row's
  // plain text, and still needs converting to a real line break.
  return out.join("\n").replace(/<br\s*\/?>/gi, "\n");
}

export function parseItinerary(markdown: string): ItinerarySection[] {
  const lines = flattenStrayTables(markdown).split(/\r?\n/);
  const sections: ItinerarySection[] = [];
  let current: ItinerarySection = { kind: "intro", body: "" };

  const flush = () => {
    if (current.body.trim() || current.title) sections.push(current);
  };

  for (const line of lines) {
    const title = extractHeadingTitle(line);
    if (title !== null) {
      flush();
      current = { ...classifyTitle(title), title, body: "" };
    } else {
      current.body += line + "\n";
    }
  }
  flush();
  return sections;
}

const CURRENCY_AMOUNT_RE =
  /(?:[$€£]|USD|EUR|GBP)\s?[\d,]+(?:\.\d{1,2})?|[\d,]+(?:\.\d{1,2})?\s?(?:USD|EUR|GBP)/gi;

/** Pulls a short "$XXX" headline out of the itinerary's Budget section, if
 * one exists — lets the trip header surface the estimated cost up front
 * instead of it only showing up in a card at the bottom of the page. */
export function extractBudgetHighlight(sections: ItinerarySection[]): string | null {
  const budgetSection = sections.find((s) => s.kind === "budget");
  if (!budgetSection) return null;
  const lines = budgetSection.body.split(/\r?\n/);
  const totalLine = lines.find((l) => /total/i.test(l)) ?? budgetSection.body;
  const matches = totalLine.match(CURRENCY_AMOUNT_RE);
  if (!matches || matches.length === 0) return null;
  return matches[matches.length - 1].replace(/\s+/g, " ").trim();
}

/** True if parsing found at least one recognizable "Day N" section — the
 * signal that the day-by-day template is safe to render instead of falling
 * back to plain markdown. */
export function looksLikeStructuredItinerary(sections: ItinerarySection[]): boolean {
  return sections.some((s) => s.kind === "day");
}
