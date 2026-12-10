// Tests for laying Money's bills out on the Calendar.
//   deno run --no-config supabase/functions/open-brain-mcp/tests/bills_test.ts

import { billDays, billLabel, nthDue, type BillRow } from "../bills.ts";

let pass = 0, fail = 0;
function eq(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${label}\n  got  ${g}\n  want ${w}`); }
}

const row = (x: Partial<BillRow> = {}): BillRow => ({ id: "a", name: "Gîte insurance", amount: 123754, currency: "EUR", first_due: "2025-10-05", repeat: "yearly", ended: null, seen: {}, marks: {}, ...x });

eq("short months keep the last day", [nthDue("2026-01-31", 1), nthDue("2026-01-31", 2), nthDue("2024-02-29", 12)], ["2026-02-28", "2026-03-31", "2025-02-28"]);
eq("yearly dates in range", billDays([row()], "2026-01-01", "2027-12-31", "2026-12-09").map((b) => b.date), ["2026-10-05", "2027-10-05"]);
eq("quarterly, ended", billDays([row({ repeat: "quarterly", first_due: "2026-01-31", ended: "2026-08-01" })], "2026-01-01", "2026-12-31", "2026-12-09").map((b) => b.date), ["2026-01-31", "2026-04-30", "2026-07-31"]);
eq("a first date years back still finds the range", billDays([row({ repeat: "monthly", first_due: "2019-03-20" })], "2026-12-01", "2026-12-31", "2026-12-09").map((b) => b.date), ["2026-12-20"]);

const st = (x: Partial<BillRow>, today = "2026-12-09") => billDays([row(x)], "2026-01-01", "2026-12-31", today).map((b) => [b.date, b.status, b.paid_on]);
eq("seen paid", st({ seen: { "2026-10-05": { date: "2026-10-03", amount: 123754 } } }), [["2026-10-05", "paid", "2026-10-03"]]);
eq("passed with nothing: overdue", st({}), [["2026-10-05", "overdue", null]]);
eq("within 30 days: soon", st({}, "2026-09-10"), [["2026-10-05", "soon", null]]);
eq("further: upcoming", st({}, "2026-08-01"), [["2026-10-05", "upcoming", null]]);
eq("marked paid by hand", st({ marks: { "2026-10-05": { status: "paid", date: "2026-10-01" } } }), [["2026-10-05", "paid", "2026-10-01"]]);
eq("not due this time: left out", st({ marks: { "2026-10-05": { status: "skipped" } } }), []);
eq("no date or no name: left out", billDays([row({ first_due: null }), row({ name: null })], "2026-01-01", "2026-12-31", "2026-12-09"), []);

const [b] = billDays([row({ seen: { "2026-10-05": { date: "2026-10-03" } } })], "2026-10-01", "2026-10-31", "2026-12-09");
eq("label", billLabel(b), "Gîte insurance €1,237.54 (paid 2026-10-03)");
eq("label, no amount, due", billLabel({ ...b, amount: null, status: "soon", paid_on: null }), "Gîte insurance (due)");

console.log(`${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
