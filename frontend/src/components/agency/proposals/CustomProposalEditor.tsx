"use client";

/** The agency-authored custom proposal editor — create and edit share the
 * same component (`proposalId` undefined = create mode). A small page-
 * builder: title/destination/price/cover up top, then an ordered list of
 * text/image/link blocks an agency can freely mix to tell whatever story
 * fits that trip, each with its own "AI assist" for the writing. Once
 * saved, a second action bar appears for PDF preview, the public share
 * link, and sending by email/WhatsApp. */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import NextLink from "next/link";
import {
  ArrowLeft, Copy, FileText, GripVertical, ImageIcon, Link2, Mail, MessageCircle,
  Plus, Sparkles, Trash2, Type,
} from "lucide-react";
import {
  Button, Card, CardHeader, ErrorNotice, Field, Input, Select, Spinner, Textarea, Toggle,
} from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { agencyApi, type CustomProposal, type Lead, type ProposalBlock } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";
import { getSiteUrl } from "@/lib/siteUrl";
import { SendModal } from "./SendModal";

const CURRENCIES = ["USD", "EUR", "GBP", "AED", "SAR", "PKR", "INR"];

function emptyBlock(type: ProposalBlock["type"]): ProposalBlock {
  return { type, text: "", image_url: "", label: "", url: "" };
}

/** A small "Brief → Generate" popover shown under any text field — used
 * for the summary and every text block, so AI help is available
 * wherever an agency is writing prose, not just one hero field. */
function AiAssistButton({ onResult, currentText }: { onResult: (text: string) => void; currentText: string }) {
  const hasExistingText = Boolean(currentText.trim());
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    if (!brief.trim() && !hasExistingText) return;
    setBusy(true);
    setError(null);
    try {
      const { text } = await agencyApi.proposalAiAssist({
        brief: brief.trim() || "improve this", current_text: hasExistingText ? currentText : "",
      });
      onResult(text);
      setOpen(false);
      setBrief("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't get AI help — please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-brand transition hover:bg-brand/10"
      >
        <Sparkles className="h-3 w-3" />
        AI assist
      </button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-1 w-72 rounded-xl border border-border bg-surface p-3 shadow-xl">
          <p className="mb-1.5 text-xs font-semibold">
            {hasExistingText ? "Tell the AI how to improve this" : "What should this say?"}
          </p>
          <Textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder={hasExistingText ? "e.g. make it punchier, mention the beach" : "e.g. a romantic 5-night Maldives escape"}
            className="min-h-[60px] text-xs"
            autoFocus
          />
          {error && <p className="mt-1 text-[11px] text-danger">{error}</p>}
          <div className="mt-2 flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" loading={busy} disabled={!brief.trim() && !hasExistingText} onClick={generate}>
              {busy ? "Thinking…" : "Generate"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function BlockCard({
  block, index, total, onChange, onRemove, onMove,
}: {
  block: ProposalBlock;
  index: number;
  total: number;
  onChange: (block: ProposalBlock) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  async function handleImageSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    try {
      const { url } = await agencyApi.uploadFile(file);
      onChange({ ...block, image_url: url });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload that image.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="rounded-xl border border-border bg-background p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-muted">
          <GripVertical className="h-3.5 w-3.5" aria-hidden />
          {block.type === "text" && <Type className="h-3.5 w-3.5" aria-hidden />}
          {block.type === "image" && <ImageIcon className="h-3.5 w-3.5" aria-hidden />}
          {block.type === "link" && <Link2 className="h-3.5 w-3.5" aria-hidden />}
          {block.type} block
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={index === 0}
            aria-label="Move up"
            className="rounded-md px-1.5 py-1 text-muted transition hover:bg-foreground/5 hover:text-foreground disabled:opacity-30"
          >
            ↑
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={index === total - 1}
            aria-label="Move down"
            className="rounded-md px-1.5 py-1 text-muted transition hover:bg-foreground/5 hover:text-foreground disabled:opacity-30"
          >
            ↓
          </button>
          <button
            type="button"
            onClick={onRemove}
            aria-label="Remove block"
            className="rounded-md p-1.5 text-muted transition hover:bg-danger/10 hover:text-danger"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {block.type === "text" && (
        <div>
          <div className="mb-1 flex justify-end">
            <AiAssistButton currentText={block.text ?? ""} onResult={(text) => onChange({ ...block, text })} />
          </div>
          <Textarea
            value={block.text}
            onChange={(e) => onChange({ ...block, text: e.target.value })}
            placeholder="Write a paragraph — a day's plan, a highlight, anything worth telling the traveler."
            className="min-h-[90px]"
          />
        </div>
      )}

      {block.type === "image" && (
        <div>
          {block.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- an uploaded image, not a known/optimizable local asset
            <img src={block.image_url} alt="" className="mb-2 h-40 w-full rounded-lg object-cover" />
          ) : null}
          <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={handleImageSelect} />
          <Button type="button" variant="secondary" size="sm" loading={uploading} onClick={() => fileInputRef.current?.click()}>
            {block.image_url ? "Replace image" : "Upload image"}
          </Button>
        </div>
      )}

      {block.type === "link" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={block.label}
            onChange={(e) => onChange({ ...block, label: e.target.value })}
            placeholder="Label (e.g. View the hotel)"
          />
          <Input
            value={block.url}
            onChange={(e) => onChange({ ...block, url: e.target.value })}
            placeholder="https://…"
            type="url"
          />
        </div>
      )}
    </div>
  );
}

export default function CustomProposalEditor({ proposalId }: { proposalId?: number }) {
  const router = useRouter();
  const isEdit = proposalId !== undefined;
  const existing = useApi(() => (isEdit ? agencyApi.customProposals.get(proposalId) : Promise.resolve(null)), [proposalId]);
  const leadsQuery = useApi(() => agencyApi.leads({ limit: 100 }), []);

  const [title, setTitle] = useState("");
  const [destination, setDestination] = useState("");
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [validUntil, setValidUntil] = useState("");
  const [coverImageUrl, setCoverImageUrl] = useState("");
  const [summary, setSummary] = useState("");
  const [blocks, setBlocks] = useState<ProposalBlock[]>([]);
  const [leadId, setLeadId] = useState<number | "">("");
  const [isTemplate, setIsTemplate] = useState(false);
  const [coverUploading, setCoverUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<CustomProposal | null>(null);
  const [sendModal, setSendModal] = useState<"email" | "whatsapp" | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const p = existing.data;
    if (!p) return;
    // Hydrates the local editable form from the fetched proposal — an
    // external-data sync, not state derivable from props/state alone.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTitle(p.title);
    setDestination(p.destination);
    setPrice(p.price != null ? String(p.price) : "");
    setCurrency(p.currency);
    setValidUntil(p.valid_until ?? "");
    setCoverImageUrl(p.cover_image_url ?? "");
    setSummary(p.summary);
    setBlocks(p.blocks);
    setLeadId(p.lead_id ?? "");
    setIsTemplate(p.is_template);
    setSaved(p);
  }, [existing.data]);

  function addBlock(type: ProposalBlock["type"]) {
    setBlocks((prev) => [...prev, emptyBlock(type)]);
  }

  function updateBlock(index: number, next: ProposalBlock) {
    setBlocks((prev) => prev.map((b, i) => (i === index ? next : b)));
  }

  function removeBlock(index: number) {
    setBlocks((prev) => prev.filter((_, i) => i !== index));
  }

  function moveBlock(index: number, direction: -1 | 1) {
    setBlocks((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  async function handleCoverSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCoverUploading(true);
    try {
      const { url } = await agencyApi.uploadFile(file);
      setCoverImageUrl(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload that image.");
    } finally {
      setCoverUploading(false);
    }
  }

  function buildPayload() {
    return {
      lead_id: leadId === "" ? null : leadId,
      title: title.trim(),
      destination: destination.trim(),
      cover_image_url: coverImageUrl,
      price: price.trim() ? Number(price) : null,
      currency,
      valid_until: validUntil || null,
      summary: summary.trim(),
      blocks: blocks.filter((b) => (b.type === "text" ? b.text?.trim() : b.type === "image" ? b.image_url : b.url?.trim())),
      is_template: isTemplate,
    };
  }

  async function save() {
    if (!title.trim()) {
      setError("Give this proposal a title first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = buildPayload();
      const result = isEdit || saved
        ? await agencyApi.customProposals.update((saved?.id ?? proposalId)!, payload)
        : await agencyApi.customProposals.create(payload);
      setSaved(result);
      toast.success("Proposal saved.");
      if (!isEdit && !saved) router.replace(`/agency/proposals/custom/${result.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save — please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function duplicate() {
    if (!saved) return;
    try {
      const copy = await agencyApi.customProposals.duplicate(saved.id);
      toast.success("Duplicated — opening the copy.");
      router.push(`/agency/proposals/custom/${copy.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not duplicate this proposal.");
    }
  }

  async function remove() {
    if (!saved) return;
    if (!window.confirm("Delete this proposal? This can't be undone.")) return;
    try {
      await agencyApi.customProposals.remove(saved.id);
      toast.success("Proposal deleted.");
      router.push("/agency/proposals");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete this proposal.");
    }
  }

  function copyShareLink() {
    if (!saved) return;
    const url = `${getSiteUrl()}/p/${saved.share_token}`;
    navigator.clipboard.writeText(url).then(
      () => toast.success("Share link copied."),
      () => toast.error("Could not copy the link.")
    );
  }

  const selectedLead = leadsQuery.data?.leads.find((l) => l.id === leadId);

  if (isEdit && existing.loading && !existing.data) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div className="mb-2">
        <NextLink
          href="/agency/proposals"
          className="mb-2 inline-flex items-center gap-1.5 text-sm font-medium text-muted transition hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to proposals
        </NextLink>
        <h1 className="text-xl font-bold tracking-tight">{isEdit ? "Edit proposal" : "New custom proposal"}</h1>
        <p className="mt-1 text-sm text-muted">
          Build a priced trip proposal with your own photos, text and links — not tied to any live search.
        </p>
      </div>

      {saved && (
        <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" icon={FileText} onClick={() => agencyApi.customProposals.previewPdf(saved.id)}>
              Preview PDF
            </Button>
            <Button size="sm" variant="secondary" icon={Copy} onClick={copyShareLink}>
              Copy share link
            </Button>
            <Button size="sm" variant="secondary" icon={Mail} onClick={() => setSendModal("email")}>
              Send by email
            </Button>
            <Button size="sm" variant="secondary" icon={MessageCircle} onClick={() => setSendModal("whatsapp")}>
              Send on WhatsApp
            </Button>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={duplicate}>
              Duplicate
            </Button>
            <Button size="sm" variant="danger" icon={Trash2} onClick={remove}>
              Delete
            </Button>
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Details" description="What this trip is, and what it costs." />
        <div className="space-y-4">
          <Field label="Title" htmlFor="proposal-title">
            <Input id="proposal-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Maldives Honeymoon Escape" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Destination" htmlFor="proposal-destination">
              <Input id="proposal-destination" value={destination} onChange={(e) => setDestination(e.target.value)} maxLength={200} placeholder="Maldives" />
            </Field>
            <Field label="Valid until" htmlFor="proposal-valid-until" hint="Optional">
              <Input id="proposal-valid-until" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <Field label="Price" htmlFor="proposal-price" hint="Optional — leave blank if you'd rather not show one.">
              <Input id="proposal-price" type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="2499.99" />
            </Field>
            <Field label="Currency" htmlFor="proposal-currency">
              <Select id="proposal-currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field
            label="Link to a lead"
            htmlFor="proposal-lead"
            hint="Optional. Pre-fills the Send modal with this person's email/phone so you don't have to type it — you can still send to anyone else when you're ready."
          >
            <Select id="proposal-lead" value={leadId} onChange={(e) => setLeadId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">No lead — share link only</option>
              {leadsQuery.data?.leads.map((l: Lead) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </Field>
          {selectedLead && (
            <p className="text-xs text-muted">
              {selectedLead.email || "no email"} · {selectedLead.phone || "no phone"}
            </p>
          )}
          <div>
            <p className="mb-1.5 text-xs font-medium text-muted">Cover image</p>
            {coverImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- an uploaded image, not a known/optimizable local asset
              <img src={coverImageUrl} alt="" className="mb-2 h-40 w-full rounded-xl object-cover" />
            ) : null}
            <input ref={coverInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={handleCoverSelect} />
            <Button type="button" variant="secondary" size="sm" loading={coverUploading} onClick={() => coverInputRef.current?.click()}>
              {coverImageUrl ? "Replace cover image" : "Upload cover image"}
            </Button>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="proposal-summary" className="text-xs font-medium text-muted">
                Summary
              </label>
              <AiAssistButton currentText={summary} onResult={setSummary} />
            </div>
            <Textarea
              id="proposal-summary"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="A one-paragraph pitch for this trip."
              className="min-h-[90px]"
            />
          </div>
          <Toggle checked={isTemplate} onChange={setIsTemplate} label="Save as a reusable template (not tied to one traveler)" />
        </div>
      </Card>

      <Card>
        <CardHeader title="Content" description="Mix text, photos and links in whatever order tells the story best." />
        <div className="space-y-3">
          {blocks.length === 0 && <p className="text-sm text-muted">No content blocks yet — add one below.</p>}
          {blocks.map((block, i) => (
            <BlockCard
              key={i}
              block={block}
              index={i}
              total={blocks.length}
              onChange={(b) => updateBlock(i, b)}
              onRemove={() => removeBlock(i)}
              onMove={(dir) => moveBlock(i, dir)}
            />
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
          <Button size="sm" variant="secondary" icon={Type} onClick={() => addBlock("text")}>
            Add text
          </Button>
          <Button size="sm" variant="secondary" icon={ImageIcon} onClick={() => addBlock("image")}>
            Add image
          </Button>
          <Button size="sm" variant="secondary" icon={Link2} onClick={() => addBlock("link")}>
            Add link
          </Button>
        </div>
      </Card>

      {error && <ErrorNotice message={error} />}

      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => router.push("/agency/proposals")}>
          Cancel
        </Button>
        <Button onClick={save} loading={saving} icon={Plus}>
          {isEdit ? "Save changes" : "Create proposal"}
        </Button>
      </div>

      {saved && (
        <SendModal
          open={sendModal !== null}
          onClose={() => setSendModal(null)}
          kind={sendModal ?? "email"}
          leads={leadsQuery.data?.leads ?? []}
          defaultLeadId={leadId}
          onSend={async (value) => {
            if (sendModal === "email") {
              const res = await agencyApi.customProposals.sendEmail(saved.id, { to_email: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            } else {
              const res = await agencyApi.customProposals.sendWhatsApp(saved.id, { to_phone: value || null });
              toast.success(`Sent to ${res.sent_to}.`);
            }
          }}
        />
      )}
    </div>
  );
}
