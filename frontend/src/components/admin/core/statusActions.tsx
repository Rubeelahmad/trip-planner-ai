"use client";

/**
 * Confirm-dialog specs for changing an agency's status. Approving is
 * credit-affecting (it grants the one-time trial credits) and suspending
 * takes a live planner offline, so both go through <ConfirmDialog>.
 */
import { CirclePlay, ShieldCheck, ShieldOff } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { adminApi, type Agency } from "@/lib/b2bApi";
import type { ConfirmSpec } from "./shared";

interface AgencyRef {
  id: number;
  name: string;
  /** Unknown for the overview's approvals queue (always new sign-ups there). */
  trial_credits_granted?: boolean;
  credits_balance?: number;
}

function grantedTrial(before: AgencyRef, after: Agency): number | null {
  if (before.trial_credits_granted || !after.trial_credits_granted) return null;
  return before.credits_balance === undefined ? null : after.credits_balance - before.credits_balance;
}

export function approveSpec(agency: AgencyRef, onDone: (updated: Agency) => void): ConfirmSpec {
  const alreadyGranted = agency.trial_credits_granted === true;
  return {
    title: `Approve ${agency.name}?`,
    icon: ShieldCheck,
    tone: "success",
    confirmLabel: "Approve agency",
    body: (
      <>
        <p>
          Their AI planner goes live for travellers straight away
          {alreadyGranted ? (
            "."
          ) : (
            <>
              , and they receive their one-time <strong className="text-foreground">trial credits</strong> so they
              can try it before buying a plan.
            </>
          )}
        </p>
        <p className="mt-2 text-xs text-muted">
          The &ldquo;awaiting approval&rdquo; notice disappears from their dashboard. No email is sent, so let
          them know yourself.
        </p>
      </>
    ),
    run: async () => {
      const updated = await adminApi.updateAgency(agency.id, { status: "active" });
      const granted = grantedTrial(agency, updated);
      if (alreadyGranted) toast.success(`${updated.name} approved — their planner is live`);
      else if (granted && granted > 0) toast.success(`Approved — ${granted} trial credits granted`);
      else toast.success("Approved — trial credits granted");
      onDone(updated);
    },
  };
}

export function suspendSpec(agency: AgencyRef, onDone: (updated: Agency) => void): ConfirmSpec {
  return {
    title: `Suspend ${agency.name}?`,
    icon: ShieldOff,
    tone: "danger",
    confirmLabel: "Suspend agency",
    body: (
      <>
        <p>
          <strong className="text-foreground">Their AI planner stops working for travellers immediately</strong> —
          on their website, in the embed and on direct links.
        </p>
        <p className="mt-2">
          Their team can still sign in and see a suspension notice. Credits, leads and history are kept, and you
          can reactivate them at any time.
        </p>
      </>
    ),
    run: async () => {
      const updated = await adminApi.updateAgency(agency.id, { status: "suspended" });
      toast.success(`${updated.name} suspended — their planner is offline`);
      onDone(updated);
    },
  };
}

export function reactivateSpec(agency: AgencyRef, onDone: (updated: Agency) => void): ConfirmSpec {
  const grantsTrial = agency.trial_credits_granted === false;
  return {
    title: `Reactivate ${agency.name}?`,
    icon: CirclePlay,
    tone: "success",
    confirmLabel: "Reactivate agency",
    body: (
      <p>
        Their AI planner goes live again for travellers straight away.{" "}
        {grantsTrial
          ? "They were never approved before, so they also receive their one-time trial credits."
          : "Trial credits are only granted once, so their balance stays as it is."}
      </p>
    ),
    run: async () => {
      const updated = await adminApi.updateAgency(agency.id, { status: "active" });
      toast.success(`${updated.name} reactivated — their planner is live`);
      onDone(updated);
    },
  };
}
