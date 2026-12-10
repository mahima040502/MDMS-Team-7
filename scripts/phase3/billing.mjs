export const tariff = Object.freeze({
  firstLimit: 100,
  secondLimit: 200,
  firstRate: 3.5,
  secondRate: 4.8,
  thirdRate: 6,
  fixed: 50,
  taxRate: 0.05,
  lateFee: 25,
  dueDay: 12,
});
export const money = (value) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

// Consumption is recorded to at most three decimal places.
export function calculateBill(units, rates = tariff) {
  if (!Number.isFinite(units) || units < 0)
    throw new RangeError("Invalid consumption");
  const milliUnits = Math.round(units * 1000);
  const first = rates.firstLimit * 1000;
  const second = rates.secondLimit * 1000;
  // Integer milli-paise preserve fractional readings and avoid binary rounding at slab boundaries.
  const energy =
    Math.min(milliUnits, first) * Math.round(rates.firstRate * 100) +
    Math.max(0, Math.min(milliUnits, second) - first) *
      Math.round(rates.secondRate * 100) +
    Math.max(0, milliUnits - second) * Math.round(rates.thirdRate * 100);
  const subtotal = energy + Math.round(rates.fixed * 100000);
  const taxPercent = Math.round(rates.taxRate * 100);
  return {
    energy: Math.round(energy / 1000) / 100,
    fixed: rates.fixed,
    tax: Math.round((subtotal * taxPercent) / 100000) / 100,
    total: Math.round((subtotal * (100 + taxPercent)) / 100000) / 100,
  };
}

const formatters = new Map();
export function localDate(instant, timeZone) {
  if (!formatters.has(timeZone))
    formatters.set(
      timeZone,
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
    );
  return formatters.get(timeZone).format(new Date(instant));
}
export function offsetMonth(month, offset) {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m - 1 + offset, 1)).toISOString().slice(0, 7);
}
export function periodOf(bill) {
  if (bill.period) return bill.period;
  const ms = Date.parse("1 " + bill.month + " UTC");
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 7) : "";
}
export function buildDays(period, readings, zone, meter) {
  const days = new Map();
  for (const r of readings) {
    const date = localDate(r.timestamp, zone);
    if (!date.startsWith(period)) continue;
    const row = days.get(date) || { date, consumption: 0, reading: null };
    row.consumption =
      Math.round((row.consumption + r.consumption) * 1000) / 1000;
    if (Number.isFinite(r.reading))
      row.reading = Math.max(row.reading ?? 0, r.reading);
    days.set(date, row);
  }
  if (!days.size)
    days.set(period + "-01", {
      date: period + "-01",
      consumption: 0,
      reading: null,
    });
  let units = 0,
    previousTotal = 0;
  return [...days.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => {
      units += day.consumption;
      const { total } = calculateBill(units);
      const cost = money(total - previousTotal);
      previousTotal = total;
      return {
        ...day,
        meterId: meter.id,
        zoneId: meter.zoneId,
        ownerId: meter.ownerId,
        cost,
      };
    });
}
