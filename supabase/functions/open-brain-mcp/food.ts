// A plate of food, photographed, and its calories guessed (10 Dec 2026).
//
// Stewart wanted "a lazy option for calorie counting": photograph the plate
// and let the app estimate. The photo goes to a vision model with the prompt
// below; what comes back is checked and tidied here (pure, so it is tested
// without a model), then the catalog writes one line into today's journal.
// It is an estimate from a picture, and every line says so with a range.

export const PLATE_PROMPT = `Estimate the calories in the food in this photo.
Reply with JSON only, in this shape:
{"food": true, "items": [{"name": "porridge with blueberries", "portion": "1 bowl, about 250 g", "kcal": 300}], "kcal": 300, "low": 240, "high": 380, "meal": "breakfast", "note": ""}
- "items": each food or drink you can see, named plainly in British English, with a portion you judge from the plate, cutlery and packaging, and its calories.
- "kcal": the total. "low" and "high": a fair range for the total, wider when the portion or what is hidden (oil, butter, sauces) is uncertain.
- "meal": breakfast, lunch, dinner, snack or drink — your best guess from the food.
- "note": one short line only when something matters to the estimate (e.g. "assumed whole milk"), else "".
- If the photo shows no food or drink, reply {"food": false}.`;

export type PlateItem = { name: string; portion: string; kcal: number };
export type Plate = {
  food: boolean;
  items: PlateItem[];
  kcal: number;
  low: number;
  high: number;
  meal: string;
  note: string;
};

const MEALS = ["breakfast", "lunch", "dinner", "snack", "drink"];
const n = (v: unknown) => {
  const x = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(x) && x >= 0 ? Math.round(x) : 0;
};
const s = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// The model's reply, whatever shape it arrives in, as a checked Plate.
// Returns null when the reply cannot be read at all.
export function parsePlate(raw: string): Plate | null {
  const text = String(raw || "").replace(/^```[a-z]*\s*|\s*```$/g, "").trim();
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let d: Record<string, unknown>;
  try { d = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  if (!d || typeof d !== "object") return null;
  if (d.food === false) return { food: false, items: [], kcal: 0, low: 0, high: 0, meal: "", note: "" };
  const items = (Array.isArray(d.items) ? d.items : [])
    .map((i: Record<string, unknown>) => ({ name: s(i?.name, 80), portion: s(i?.portion, 60), kcal: n(i?.kcal) }))
    .filter((i: PlateItem) => i.name)
    .slice(0, 12);
  const sum = items.reduce((a: number, i: PlateItem) => a + i.kcal, 0);
  // The total is the items' sum when the model's own total disagrees badly.
  let kcal = n(d.kcal);
  if (!kcal || (sum && Math.abs(kcal - sum) > sum * 0.25)) kcal = sum;
  if (!items.length && !kcal) return null;
  let low = n(d.low), high = n(d.high);
  if (!low || low > kcal) low = Math.round(kcal * 0.8);
  if (!high || high < kcal) high = Math.round(kcal * 1.25);
  const meal = MEALS.includes(String(d.meal).toLowerCase()) ? String(d.meal).toLowerCase() : "";
  return { food: true, items, kcal, low, high, meal, note: s(d.note, 120) };
}
