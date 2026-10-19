"use client";

/** The public, unauthenticated page a traveler lands on from a custom
 * proposal's share link (copied from the agency dashboard's editor, or
 * sent by email/WhatsApp — see routers/public.py's public_custom_proposal
 * and routers/agency.py's send_custom_proposal_email/whatsapp). No tenant
 * context, no dashboard chrome — just this one proposal and the agency's
 * own branding, resolved entirely from the opaque share token in the URL. */
import { useParams } from "next/navigation";
import { Download, Globe, Mail, MapPin, Phone } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import { publicApi, type ProposalBlock, type PublicCustomProposal } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { formatDate, formatPrice } from "@/lib/format";

/** Mirrors proposal_pdf.py's `_custom_text_flowables` — paragraph breaks
 * on blank lines, **bold** inline, nothing fancier, since a custom
 * proposal's text blocks are free-form agency prose, not markdown. */
function TextBlock({ text }: { text: string }) {
  const paragraphs = text.split("\n\n").map((p) => p.trim()).filter(Boolean);
  return (
    <div className="space-y-3">
      {paragraphs.map((para, i) => {
        const parts = para.split(/(\*\*[^*]+\*\*)/g);
        return (
          <p key={i} className="whitespace-pre-line text-sm leading-relaxed text-foreground">
            {parts.map((part, j) =>
              part.startsWith("**") && part.endsWith("**") ? <strong key={j}>{part.slice(2, -2)}</strong> : <span key={j}>{part}</span>
            )}
          </p>
        );
      })}
    </div>
  );
}

function BlockView({ block }: { block: ProposalBlock }) {
  if (block.type === "text" && block.text) return <TextBlock text={block.text} />;
  if (block.type === "image" && block.image_url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- an agency-uploaded image on a standalone public page, not a known/optimizable local asset
      <img src={block.image_url} alt="" className="w-full rounded-2xl object-cover" />
    );
  }
  if (block.type === "link" && block.url) {
    return (
      <a
        href={block.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-xl border border-brand/30 bg-brand/5 px-4 py-2.5 text-sm font-semibold text-brand hover:bg-brand/10"
      >
        {block.label || block.url} &rarr;
      </a>
    );
  }
  return null;
}

function AgencyMark({ proposal }: { proposal: PublicCustomProposal }) {
  return (
    <div className="flex items-center gap-2.5">
      {proposal.agency_logo_url ? (
        // eslint-disable-next-line @next/next/no-img-element -- arbitrary agency-hosted logo URL
        <img src={proposal.agency_logo_url} alt="" className="h-9 w-9 shrink-0 rounded-xl border border-border bg-surface object-contain" />
      ) : (
        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white"
          style={{ background: proposal.agency_brand_color || "#d6136c" }}
        >
          {proposal.agency_name
            .split(/\s+/)
            .slice(0, 2)
            .map((p) => p[0]?.toUpperCase())
            .join("")}
        </span>
      )}
      <p className="text-sm font-semibold">{proposal.agency_name}</p>
    </div>
  );
}

export default function ProposalSharePage() {
  const params = useParams<{ token: string }>();
  const { data: proposal, error, loading } = useApi(() => publicApi.customProposal(params.token), [params.token]);

  if (loading && !proposal) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (error || !proposal) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-lg font-semibold">This proposal link isn&apos;t valid</p>
        <p className="text-sm text-muted">It may have been removed, or the link was mistyped.</p>
      </div>
    );
  }

  const brand = proposal.agency_brand_color || "#d6136c";
  const contactBits = [proposal.agency_contact_phone, proposal.agency_contact_email, proposal.agency_website].filter(Boolean);
  const plannerHref = proposal.agency_public_key ? `/?agency=${encodeURIComponent(proposal.agency_public_key)}` : null;

  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b border-border bg-surface px-6 py-4">
        <div className="mx-auto flex max-w-2xl items-center justify-between">
          <AgencyMark proposal={proposal} />
          <a
            href={publicApi.customProposalPdfUrl(params.token)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold transition hover:border-brand/40 hover:text-brand"
          >
            <Download className="h-3.5 w-3.5" aria-hidden />
            Download PDF
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 px-6 py-8">
        {proposal.cover_image_url && (
          // eslint-disable-next-line @next/next/no-img-element -- an agency-uploaded image, not a known/optimizable local asset
          <img src={proposal.cover_image_url} alt="" className="h-64 w-full rounded-2xl object-cover" />
        )}

        <div>
          {proposal.destination && (
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide" style={{ color: brand }}>
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              {proposal.destination}
            </p>
          )}
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{proposal.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {proposal.price != null && (
              <p className="text-xl font-bold tabular-nums" style={{ color: brand }}>
                {formatPrice(proposal.price, proposal.currency)}
              </p>
            )}
            {proposal.valid_until && (
              <p className="text-xs text-muted">Valid until {formatDate(proposal.valid_until)}</p>
            )}
          </div>
        </div>

        {proposal.summary && <p className="text-base leading-relaxed text-foreground">{proposal.summary}</p>}

        <div className="space-y-5">
          {proposal.blocks.map((block, i) => (
            <BlockView key={i} block={block} />
          ))}
        </div>

        <div className="rounded-2xl border border-border bg-surface p-5">
          <p className="mb-3 text-sm font-semibold">Questions about this trip?</p>
          <div className="flex flex-wrap gap-3 text-sm">
            {proposal.agency_contact_phone && (
              <a href={`tel:${proposal.agency_contact_phone}`} className="flex items-center gap-1.5 hover:text-brand">
                <Phone className="h-3.5 w-3.5" aria-hidden />
                {proposal.agency_contact_phone}
              </a>
            )}
            {proposal.agency_contact_email && (
              <a href={`mailto:${proposal.agency_contact_email}`} className="flex items-center gap-1.5 hover:text-brand">
                <Mail className="h-3.5 w-3.5" aria-hidden />
                {proposal.agency_contact_email}
              </a>
            )}
            {proposal.agency_website && (
              <a href={proposal.agency_website} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 hover:text-brand">
                <Globe className="h-3.5 w-3.5" aria-hidden />
                {proposal.agency_website}
              </a>
            )}
          </div>
          {contactBits.length === 0 && <p className="text-sm text-muted">Reply to the message this link was shared in.</p>}
          {plannerHref && (
            <div className="mt-4">
              <a href={plannerHref}>
                <Button size="sm">Continue planning with {proposal.agency_name} &rarr;</Button>
              </a>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
