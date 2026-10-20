"use client";

import { useState } from "react";
import { Scale } from "lucide-react";
import { Badge, Button, Card, CardHeader, ErrorNotice, Field, Input, Notice, PageHeader, Select, Skeleton, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { siteApi, type LegalDocument } from "@/lib/b2bApi";
import { useApi } from "@/lib/useApi";

const KINDS: { value: string; label: string }[] = [
  { value: "terms", label: "Terms of Service" },
  { value: "privacy", label: "Privacy Policy" },
  { value: "billing", label: "Billing terms" },
  { value: "acceptable_use", label: "Acceptable use" },
  { value: "responsibility", label: "Who is responsible for what (footer notice)" },
  { value: "supplier_notice", label: "Supplier fares and conditions (footer notice)" },
];

export default function AdminLegalPage() {
  const { data, error, reload } = useApi(() => siteApi.legalList(), []);
  const [kind, setKind] = useState("terms");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!data) return <Skeleton className="h-64" />;

  async function publish() {
    setBusy(true);
    setProblem(null);
    try {
      await siteApi.legalPublish({ kind, title, body, effective_date: date });
      toast.success("Published as the new current version.");
      setTitle("");
      setBody("");
      reload();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Couldn't publish.");
    } finally {
      setBusy(false);
    }
  }

  const byKind = (k: string): LegalDocument[] => data!.documents.filter((d) => d.kind === k);

  return (
    <div className="space-y-6">
      <PageHeader title="Legal documents" description="Platform-controlled text shown on every agency website. Agencies cannot edit or hide it." />
      <Notice tone="warning" icon={Scale} title="Have this text reviewed">
        Legal requirements differ by country. Publish only text that a qualified adviser has reviewed for the jurisdictions you operate in. Publishing creates a new version and makes it current; earlier versions stay on record. Until a Terms of Service is published, agency sites show no Terms link.
      </Notice>
      <Card>
        <CardHeader title="Publish a new version" />
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Document">
              <Select value={kind} onChange={(e) => setKind(e.target.value)}>
                {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </Select>
            </Field>
            <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} /></Field>
            <Field label="Effective date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </div>
          <Field label="Text" hint="Supports # headings, **bold**, - lists and [links](https://…)."><Textarea value={body} onChange={(e) => setBody(e.target.value)} className="min-h-64" /></Field>
          {problem && <p className="text-sm text-danger">{problem}</p>}
          <Button loading={busy} disabled={title.trim().length < 2 || body.trim().length < 20} onClick={publish}>Publish new version</Button>
        </div>
      </Card>
      {KINDS.map((k) => (
        <Card key={k.value}>
          <CardHeader title={k.label} />
          {byKind(k.value).length === 0 ? (
            <p className="text-sm text-muted">{k.value === "responsibility" || k.value === "supplier_notice" ? "Using the built-in default text." : "Nothing published yet."}</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {byKind(k.value).map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                  <span>v{d.version} · {d.title} · effective {d.effective_date}</span>
                  {d.is_current && <Badge tone="success">Current</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
    </div>
  );
}
