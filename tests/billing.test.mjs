import test from "node:test";
import assert from "node:assert/strict";
import { calculateBill, buildDays } from "../scripts/phase3/billing.mjs";
for (const [units, total] of [
  [256, 1276.8],
  [0, 52.5],
  [100, 420],
  [101, 425.04],
  [200, 924],
  [201, 930.3],
])
  test("Official tariff for " + units + " units", () =>
    assert.equal(calculateBill(units).total, total),
  );
test("Reject negative consumption", () =>
  assert.throws(() => calculateBill(-1)));
test("Local month boundaries and incremental daily amounts", () => {
  const readings = [
    ["2026-10-31T19:00Z", 100],
    ["2026-11-02T00:00Z", 156],
    ["2026-11-30T20:00Z", 5],
  ].map(([timestamp, consumption]) => ({ timestamp, consumption }));
  const days = buildDays("2026-11", readings, "Asia/Kolkata", { id: "M1" });
  assert.deepEqual(
    days.map((d) => [d.date, d.cost]),
    [
      ["2026-11-01", 420],
      ["2026-11-02", 856.8],
    ],
  );
});
