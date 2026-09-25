"use client";

import { useId, useState } from "react";
import { CheckCircle2, Eye, EyeOff, KeyRound, Mail, UserPlus, UserRound, Wand2 } from "lucide-react";
import { Button, ErrorNotice, Field, Input, Modal, Select } from "@/components/ui";
import { useMutation } from "@/lib/useApi";
import { agencyApi, type TeamMember } from "@/lib/b2bApi";
import { CopyTextButton, isValidEmail } from "@/components/agency/manage/shared";

type MemberRole = "agency_admin" | "agency_agent";

export const ROLE_INFO: Record<MemberRole, { label: string; summary: string; detail: string }> = {
  agency_agent: {
    label: "Agent",
    summary: "View-only",
    detail: "Can view visitors, leads, activity and reports. Can't change billing, packages, branding or the team.",
  },
  agency_admin: {
    label: "Admin",
    summary: "Full access",
    detail: "Full access, including billing, packages, branding and the team.",
  },
};

// No look-alike characters (0/O, 1/l/I) so the password is easy to read out or retype.
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** e.g. "Kp7w-Rt3m-Xa9q" — 12 random characters from a CSPRNG, grouped for readability. */
function generatePassword(): string {
  const bytes = new Uint32Array(12);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

type FieldName = "name" | "email" | "password";

interface Values {
  name: string;
  email: string;
  role: MemberRole;
  password: string;
}

const EMPTY: Values = { name: "", email: "", role: "agency_agent", password: "" };

function validate(v: Values) {
  const errors: Partial<Record<FieldName, string>> = {};
  const name = v.name.trim();
  if (!name) errors.name = "Enter their full name.";
  else if (name.length < 2) errors.name = "Use at least 2 characters.";
  else if (name.length > 120) errors.name = "Keep the name to 120 characters or fewer.";
  const email = v.email.trim().toLowerCase();
  if (!email) errors.email = "Enter the email they'll sign in with.";
  else if (!isValidEmail(email)) errors.email = "Enter a valid email address.";
  if (!v.password) errors.password = "Set a temporary password, or generate one.";
  else if (v.password.length < 8) errors.password = "Use at least 8 characters.";
  else if (v.password.length > 200) errors.password = "That password is too long.";
  return { errors, name, email };
}

export default function AddMemberModal({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (member: TeamMember) => void;
}) {
  const uid = useId();
  const formId = `${uid}-form`;
  const [values, setValues] = useState<Values>(EMPTY);
  const [touched, setTouched] = useState<Partial<Record<FieldName, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [created, setCreated] = useState<{ member: TeamMember; password: string } | null>(null);
  const add = useMutation(agencyApi.addTeamMember);

  const { errors, name, email } = validate(values);
  const show = (f: FieldName) => (submitted || touched[f] ? errors[f] ?? null : null);
  const blur = (f: FieldName) => () => setTouched((t) => ({ ...t, [f]: true }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    const member = await add.run({ full_name: name, email, password: values.password, role: values.role });
    if (!member) return;
    setCreated({ member, password: values.password });
    onAdded(member);
  }

  function addAnother() {
    setValues(EMPTY);
    setTouched({});
    setSubmitted(false);
    setShowPassword(false);
    setCreated(null);
    add.setError(null);
  }

  const close = () => {
    if (!add.busy) onClose();
  };

  if (created) {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const loginUrl = `${origin}/login`;
    const details = [
      `Sign in to your Plan To Travel agency dashboard`,
      `Sign-in page: ${loginUrl}`,
      `Email: ${created.member.email}`,
      `Temporary password: ${created.password}`,
    ].join("\n");
    return (
      <Modal
        open
        onClose={onClose}
        title="Team member added"
        footer={
          <>
            <Button variant="secondary" icon={UserPlus} onClick={addAnother}>
              Add another
            </Button>
            <Button onClick={onClose}>Done</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-2xl border border-success/30 bg-success/7 p-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" />
            <div className="text-sm">
              <p className="font-semibold text-success">
                {created.member.full_name} can sign in now as {ROLE_INFO[created.member.role as MemberRole]?.label ?? "a member"}.
              </p>
              <p className="mt-0.5 text-foreground/75">
                Share these details securely — in person or through a password manager, not in a public channel.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-background">
            <dl className="divide-y divide-border text-sm">
              <div className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <dt className="text-xs text-muted">Sign-in page</dt>
                <dd className="break-all font-medium">{loginUrl}</dd>
              </div>
              <div className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <dt className="text-xs text-muted">Email</dt>
                <dd className="break-all font-medium">{created.member.email}</dd>
              </div>
              <div className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <dt className="text-xs text-muted">Temporary password</dt>
                <dd className="break-all font-mono font-semibold">{created.password}</dd>
              </div>
            </dl>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-muted">This password isn&apos;t shown again once you close this window.</p>
            <CopyTextButton value={details} label="Copy sign-in details" />
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={close}
      title="Add a team member"
      description="They get their own sign-in to this dashboard."
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={add.busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} icon={UserPlus} loading={add.busy}>
            Add member
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4">
        <Field label="Full name" htmlFor={`${uid}-name`} error={show("name")}>
          <Input
            id={`${uid}-name`}
            icon={UserRound}
            value={values.name}
            onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))}
            onBlur={blur("name")}
            maxLength={140}
            autoComplete="off"
            error={show("name")}
            autoFocus
          />
        </Field>

        <Field label="Email" htmlFor={`${uid}-email`} error={show("email")} hint="They'll use this to sign in.">
          <Input
            id={`${uid}-email`}
            icon={Mail}
            type="email"
            value={values.email}
            onChange={(e) => setValues((v) => ({ ...v, email: e.target.value }))}
            onBlur={blur("email")}
            autoComplete="off"
            error={show("email")}
          />
        </Field>

        <Field label="Role" htmlFor={`${uid}-role`} hint={ROLE_INFO[values.role].detail}>
          <Select
            id={`${uid}-role`}
            value={values.role}
            onChange={(e) =>
              setValues((v) => ({ ...v, role: e.target.value === "agency_admin" ? "agency_admin" : "agency_agent" }))
            }
          >
            <option value="agency_agent">
              {ROLE_INFO.agency_agent.label} — {ROLE_INFO.agency_agent.summary}
            </option>
            <option value="agency_admin">
              {ROLE_INFO.agency_admin.label} — {ROLE_INFO.agency_admin.summary}
            </option>
          </Select>
        </Field>

        <Field
          label="Temporary password"
          htmlFor={`${uid}-password`}
          error={show("password")}
          hint="At least 8 characters. You'll see it once more after adding them, to share."
        >
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Input
                id={`${uid}-password`}
                icon={KeyRound}
                type={showPassword ? "text" : "password"}
                value={values.password}
                onChange={(e) => setValues((v) => ({ ...v, password: e.target.value }))}
                onBlur={blur("password")}
                autoComplete="new-password"
                spellCheck={false}
                error={show("password")}
                className="pr-10 font-mono"
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted transition hover:bg-foreground/5 hover:text-foreground"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <Button
              variant="secondary"
              icon={Wand2}
              className="h-10"
              onClick={() => {
                setValues((v) => ({ ...v, password: generatePassword() }));
                setShowPassword(true);
                setTouched((t) => ({ ...t, password: true }));
              }}
            >
              Generate
            </Button>
          </div>
        </Field>

        {add.error && <ErrorNotice message={add.error} />}
      </form>
    </Modal>
  );
}
