// deno run --no-config supabase/functions/open-brain-mcp/tests/food_test.ts
import { parsePlate } from "../food.ts";

let failed = 0;
const check = (name: string, ok: boolean) => { if (!ok) { failed++; console.log("FAIL", name); } };

const good = parsePlate(JSON.stringify({ food: true, items: [{ name: "Porridge", portion: "1 bowl", kcal: 300 }, { name: "Coffee with milk", portion: "1 mug", kcal: "40 kcal" }], kcal: 340, low: 280, high: 420, meal: "Breakfast", note: "" }));
check("reads a plate", !!good && good.kcal === 340 && good.items.length === 2 && good.items[1].kcal === 40 && good.meal === "breakfast");
check("fenced reply", parsePlate("```json\n{\"food\":true,\"items\":[{\"name\":\"Toast\",\"kcal\":90}],\"kcal\":90}\n```")?.kcal === 90);
check("no food", parsePlate('{"food": false}')?.food === false);
check("unreadable", parsePlate("I cannot tell") === null);
const off = parsePlate(JSON.stringify({ items: [{ name: "A", kcal: 200 }, { name: "B", kcal: 200 }], kcal: 900 }));
check("total follows the items when far out", off?.kcal === 400);
check("range made when missing", off?.low === 320 && off?.high === 500);
check("bad meal dropped", parsePlate('{"items":[{"name":"x","kcal":5}],"kcal":5,"meal":"elevenses"}')?.meal === "");
check("empty items and no total is unreadable", parsePlate('{"food":true,"items":[]}') === null);

if (failed) { console.log(failed + " failed"); Deno.exit(1); } else console.log("food: all passed");
