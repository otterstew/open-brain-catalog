// Bills from the Money app on the Calendar (9 Dec 2026, Stewart: "it would be
// good to have bills showing in the Open Brain calendar").
//
// Money keeps its bills in money_bills, in this same Supabase project. This
// reads only the view money_bill_calendar (money repo, migration
// 20261209120000_money_bills.sql): a bill's name, usual amount, first due date,
// repeat, end date, the dates the Money page last saw paid (seen) and a
// person's marks. Never the bank lines, never the payee words. The Money page
// works out what is paid; here the dates are only laid out.
//
// The date stepping matches Money's lib/bills.js (nthDue): months counted from
// the first date, the day kept where the month has it, else the month's last.

export interface BillRow {
  id: string; name: string | null; amount: number | null; currency: string | null;
  first_due: string | null; repeat: string | null; ended: string | null;
  seen: Record<string, { date?: string; amount?: number }> | null;
  marks: Record<string, { status?: string; date?: string }> | null;
}
export interface BillDay {
  date: string; id: string; name: string; amount: number | null; currency: string;
  status: "paid" | "overdue" | "soon" | "upcoming"; paid_on: string | null;
}

const STEP: Record<string, number> = { yearly: 12, quarterly: 3, monthly: 1 };
const SOON_DAYS = 30;
const pad = (n: number) => String(n).padStart(2, "0");
const day = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

export function nthDue(first: string, months: number): string {
  const [y, m, d] = first.split("-").map(Number);
  const t = (m - 1) + months, yy = y + Math.floor(t / 12), mm = ((t % 12) + 12) % 12 + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${pad(mm)}-${pad(Math.min(d, last))}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
}

// Each bill's dates from `from` to `to` (both included), with its state.
// A date marked "not due this time" is left out.
export function billDays(rows: BillRow[], from: string, to: string, today: string): BillDay[] {
  const out: BillDay[] = [];
  for (const r of rows) {
    const first = day(r.first_due);
    if (!first || !r.name) continue;
    const step = STEP[r.repeat || "yearly"] || 12, ended = day(r.ended);
    const [fy, fm] = first.split("-").map(Number), [sy, sm] = from.split("-").map(Number);
    let k = Math.max(0, Math.floor(((sy - fy) * 12 + (sm - fm)) / step) - 1);
    for (let i = 0; i < 400; i++, k++) {
      const d = nthDue(first, k * step);
      if (d > to || (ended && d >= ended)) break;
      if (d < from) continue;
      const mark = r.marks?.[d], seen = r.seen?.[d];
      if (mark?.status === "skipped") continue;
      const paidOn = mark?.status === "paid" ? (day(mark.date) || d) : seen ? (day(seen.date) || d) : null;
      const status = paidOn ? "paid" : d < today ? "overdue" : daysBetween(today, d) <= SOON_DAYS ? "soon" : "upcoming";
      out.push({ date: d, id: r.id, name: r.name, amount: r.amount ?? null, currency: r.currency || "GBP", status, paid_on: paidOn });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

const SYMBOL: Record<string, string> = { GBP: "£", EUR: "€" };
export function billLabel(b: BillDay): string {
  const money = b.amount ? `${SYMBOL[b.currency] ?? b.currency + " "}${(b.amount / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "";
  const state = b.status === "paid" ? `paid${b.paid_on && b.paid_on !== b.date ? " " + b.paid_on : ""}` : b.status === "overdue" ? "not seen paid" : "due";
  return `${b.name}${money ? " " + money : ""} (${state})`;
}
