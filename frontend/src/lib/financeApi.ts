// Platform fees (the old agency commission is retired), earnings, settlements, reconciliation and the payment arrangement statement: the client for
// app/platform/routers/commissions.py and earnings.py. Money is integer minor units (cents): format with formatMoney(minor, currency).
// Only a Super Admin can change a commission policy or touch a settlement; an agency can only READ its rates and earnings.
import { authJson, json, qs } from "./b2bApi";

export type PolicyProduct = "flight" | "hotel" | "all";
export type CommissionBase = "supplier_total" | "supplier_base_excl_tax";
export type PolicyState = "in_force" | "scheduled" | "ended" | "cancelled";

export type FeeModel = "platform_fee" | "agency_markup" | "direct_markup" | "legacy";

export interface CommissionPolicy {
  id: number;
  model: FeeModel;                     // 'platform_fee' (owed by an agency), 'direct_markup' (main website), or 'legacy' history
  rate_bps: number | null;             // the fee / markup for a non-legacy policy (300 = 3 %)
  agency_id: number | null;            // null: applies to every agency
  agency_name: string | null;
  product: PolicyProduct;
  agency_bps: number;                  // 180 = 1.8 %
  platform_bps: number;                // 120 = 1.2 %
  combined_bps: number;                // the markup the customer pays: agency + platform
  commission_base: CommissionBase;
  is_exemption: boolean;
  effective_from: string;
  effective_to: string | null;
  status: "active" | "cancelled";
  state: PolicyState;
  reason: string | null;
  created_by_email: string | null;
  created_at: string;
}

export interface PolicyDraft {
  agency_id?: number | null;
  product: PolicyProduct;
  model?: "platform_fee" | "agency_markup" | "direct_markup";
  agency_bps?: 0;                      // always 0: agencies earn no commission
  platform_bps: number;                // the fee (or direct markup) in basis points
  commission_base: CommissionBase;
  is_exemption?: boolean;
  effective_from?: string | null;      // ISO; omit = now. Never in the past.
  effective_to?: string | null;
  reason: string;                      // required
}

/** What an agency sees: its rates, read-only. `editable` is always false. */
export interface AgencyCommissionView {
  /** True for the main Plan To Travel agency: bookings there pay the main-website rate only, with no agency markup. */
  is_main_site?: boolean;
  current: Record<"flight" | "hotel", { platform_fee_bps: number; agency_markup_bps: number; fee_base: CommissionBase; policy_id: number | null; effective_from: string | null }>;
  history: { id: number; product: PolicyProduct; platform_fee_bps: number; fee_base: CommissionBase;
             effective_from: string; effective_to: string | null; state: PolicyState; is_exemption: boolean }[];
  editable: false;
}

/** What an agency owes Plan To Travel, per currency: ledger figures, not a bank balance. */
export interface FeePosition {
  agency_id: number;
  agency_name: string;
  currency: string;
  accrued_minor: number;
  reversed_minor: number;
  paid_minor: number;
  outstanding_minor: number;
}

export interface FeePeriod { period: string; currency: string; accrued_minor: number; reversed_minor: number; net_minor: number }

export interface FeeEntry {
  id: number;
  booking_id: number;
  public_ref: string;
  product: "flight" | "hotel" | "combined";
  channel: string;
  entry_type: "accrual" | "reversal";
  amount_minor: number;                // accrual positive, reversal negative
  currency: string;
  rate_bps: number | null;
  created_at: string;
  agency_id?: number;
  agency_name?: string;
}

export interface AgencyPlatformFees {
  rates: AgencyCommissionView;
  position: FeePosition[];
  monthly: FeePeriod[];
  yearly: FeePeriod[];
  payments: { id: number; currency: string; amount_minor: number; reference: string; note: string | null; received_on: string; created_at: string }[];
  read_only: true;
}

export interface PlatformRevenue {
  by_kind_and_product: { kind: string; product: string; currency: string; accrued_minor: number; reversed_minor: number; net_minor: number; is_revenue: boolean }[];
  fee_by_agency: FeePosition[];
  fee_collected_minor: Record<string, number>;
  fee_outstanding_minor: Record<string, number>;
  monthly: FeePeriod[];
  yearly: FeePeriod[];
}

export interface AgencyFeeConfig {
  agency_id: number;
  current: Record<"flight" | "hotel", { rate_bps: number; policy_id: number | null; uses_default: boolean; fee_base: CommissionBase; effective_from: string | null; set_by: string | null; reason: string | null; updated_at: string | null }>;
  history: CommissionPolicy[];
  position: FeePosition[];
}

export interface FeeDefaults {
  platform_fee: Record<"flight" | "hotel", { rate_bps: number; policy_id: number | null; set_by: string | null; effective_from: string | null }>;
  direct_markup: Record<"flight" | "hotel", { rate_bps: number; policy_id: number | null; set_by: string | null; effective_from: string | null }>;
}

export interface EarningsSummary {
  currency: string;
  accrued_minor: number;               // what the policy says was earned (not cash)
  reversed_minor: number;              // taken back by refunds (a positive number)
  pending_minor: number;               // earned but not payable yet: supplier unconfirmed, refund/dispute open, hotel stay not finished
  payable_minor: number;               // eligible and not yet in a settlement
  in_settlement_minor: number;         // in a draft settlement
  paid_minor: number;                  // in a settlement marked paid with an external reference
  balance_minor: number;               // accrued - reversed - paid: still owed (negative: the agency owes it back)
}

export interface PlatformPosition extends EarningsSummary {
  received_minor: number;              // money Super Admin recorded as actually received
  expected_not_received_minor: number;
}

export type EarningStatus = "pending" | "payable" | "in_settlement" | "paid";

export interface EarningEntry {
  id: number;
  booking_id: number;
  public_ref: string;                  // every earning traces to a booking reference
  beneficiary: "agency" | "platform";
  entry_type: "accrual" | "reversal";
  amount_minor: number;                // accrual positive, reversal negative
  currency: string;
  rate_bps: number | null;
  status: EarningStatus;
  created_at: string;
  product: "flight" | "hotel" | "combined";
  settlement_id: number | null;
  settlement_reference: string | null;
  settlement_paid_at: string | null;
  payment_status: string;
  supplier_status: string;
  refund_status: string;
  paid_minor: number;
  customer: string | null;
  agency_id?: number;                  // Super Admin only
  agency_name?: string;
}

export interface Settlement {
  id: number;
  agency_id: number;
  agency_name?: string;
  currency: string;
  total_minor: number;
  status: "draft" | "paid" | "cancelled";
  reference: string | null;            // the external payment reference once paid
  note: string | null;
  created_at: string;
  paid_at: string | null;
  entries?: number;
}

export interface AgencyEarnings {
  commission: AgencyCommissionView;
  booking_value: { currency: string; paid_minor: number; bookings: number }[];
  summary: EarningsSummary[];
  read_only: true;
}

export interface FinanceOverview {
  agency_earnings: EarningsSummary[];
  platform_earnings: PlatformPosition[] | EarningsSummary[];
  booking_value: { currency: string; paid_minor: number; bookings: number }[];
  open_reconciliation_findings: number;
  note: string;
}

export interface ReconciliationFinding {
  check: string;
  severity: "high" | "medium" | "low";
  title: string;
  reference: string;
  detail: string;
}

export interface ArrangementOption {
  id: string;
  name: string;
  status: string;                      // available_to_us | requires_duffel_approval | closed_to_new_customers | requires_accreditation | implemented_unverified
  needs_prefunded_balance: boolean;
  supports_our_markup: boolean;
  duffel_collects_customer_payment: boolean;
  summary: string;
  implications: string[];
  source: string;
}

export interface PaymentArrangement {
  checked_on: string;
  options: ArrangementOption[];
  hotels: { status: string; summary: string; source: string };
  blockers: string[];
  next_steps: string[];
  current_configuration: {
    travel_payment_provider: "none" | "sandbox" | "stripe";
    live_checkout_enabled: boolean;
    sandbox: boolean;
    settlement_verified: boolean;
    supplier_payment_method_in_code: string;
    paddle_for_travel: false;
    environment: string;
  };
}

export const financeApi = {
  // read-only for everyone signed in to an agency
  agencyCommissions: () => authJson<AgencyCommissionView>("/api/agency/commissions"),
  agencyPlatformFees: () => authJson<AgencyPlatformFees>("/api/agency/platform-fees"),
  agencyFeeEntries: (p: { limit?: number; offset?: number } = {}) => authJson<{ total: number; items: FeeEntry[] }>(`/api/agency/platform-fees/entries${qs(p)}`),
  agencyFeeStatementPath: () => "/api/agency/platform-fees/statement.csv",
  agencyEarnings: () => authJson<AgencyEarnings>("/api/agency/earnings"),
  agencyEntries: (p: { status?: EarningStatus | ""; limit?: number; offset?: number } = {}) =>
    authJson<{ total: number; items: EarningEntry[] }>(`/api/agency/earnings/entries${qs(p)}`),
  agencySettlements: () => authJson<{ settlements: Settlement[] }>("/api/agency/earnings/settlements"),
  /** Open with window.open(url): needs the signed-in token, so fetch it with authJson-style helpers if a download is required. */
  agencyStatementPath: (settlementId?: number) => `/api/agency/earnings/statement.csv${qs({ settlement_id: settlementId })}`,

  // Super Admin only
  policies: (agencyId?: number, model?: FeeModel) => authJson<{ policies: CommissionPolicy[] }>(`/api/admin/commission-policies${qs({ agency_id: agencyId, model })}`),
  feeDefaults: () => authJson<FeeDefaults>("/api/admin/platform-fees/defaults"),
  agencyFeeConfig: (agencyId: number) => authJson<AgencyFeeConfig>(`/api/admin/platform-fees/agencies/${agencyId}`),
  platformRevenue: () => authJson<PlatformRevenue>("/api/admin/finance/platform-fees"),
  feeEntries: (p: { agency_id?: number; limit?: number; offset?: number } = {}) => authJson<{ total: number; items: FeeEntry[] }>(`/api/admin/finance/platform-fees/entries${qs(p)}`),
  effectivePolicy: (agencyId: number, product: "flight" | "hotel") =>
    authJson<{ id: number | null; agency_bps: number; platform_bps: number; commission_base: CommissionBase }>(`/api/admin/commission-policies/effective${qs({ agency_id: agencyId, product })}`),
  createPolicy: (body: PolicyDraft) => authJson<CommissionPolicy>("/api/admin/commission-policies", { method: "POST", body: json(body) }),
  endPolicy: (id: number, reason?: string) => authJson<CommissionPolicy>(`/api/admin/commission-policies/${id}/end`, { method: "POST", body: json({ reason }) }),
  agencies: () => authJson<{ agencies: { id: number; name: string; status: string; is_platform_owned: boolean }[] }>("/api/admin/finance/agencies"),
  overview: (agencyId?: number) => authJson<FinanceOverview>(`/api/admin/finance/overview${qs({ agency_id: agencyId })}`),
  entries: (p: { agency_id?: number; booking_id?: number; beneficiary?: "agency" | "platform" | ""; status?: EarningStatus | ""; limit?: number; offset?: number } = {}) =>
    authJson<{ total: number; items: EarningEntry[] }>(`/api/admin/finance/entries${qs(p)}`),
  settlements: (agencyId?: number) => authJson<{ settlements: Settlement[] }>(`/api/admin/finance/settlements${qs({ agency_id: agencyId })}`),
  createSettlement: (body: { agency_id: number; currency: string; note?: string }) =>
    authJson<Settlement>("/api/admin/finance/settlements", { method: "POST", body: json(body) }),
  markSettlementPaid: (id: number, reference: string) =>
    authJson<Settlement>(`/api/admin/finance/settlements/${id}/paid`, { method: "POST", body: json({ reference }) }),
  cancelSettlement: (id: number) => authJson<Settlement>(`/api/admin/finance/settlements/${id}/cancel`, { method: "POST" }),
  recordReceipt: (body: { currency: string; amount_minor: number; reference: string; note?: string; received_on?: string; agency_id?: number }) =>
    authJson<{ id: number }>("/api/admin/finance/receipts", { method: "POST", body: json(body) }),
  reconciliation: () => authJson<{ count: number; findings: ReconciliationFinding[]; checks: { check: string; severity: string; title: string }[] }>("/api/admin/finance/reconciliation"),
  arrangement: () => authJson<PaymentArrangement>("/api/admin/finance/arrangement"),
  setSupplierCommission: (bookingId: number, body: { kind: "estimated" | "actual"; amount_minor: number; note?: string }) =>
    authJson<{ booking_id: number }>(`/api/admin/finance/bookings/${bookingId}/supplier-commission`, { method: "PUT", body: json(body) }),
};

/** Basis points to a percentage string: 180 -> "1.8%". */
export const formatBps = (bps: number): string => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
