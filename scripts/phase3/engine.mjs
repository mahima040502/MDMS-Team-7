import { randomUUID } from "node:crypto";
import {
  buildDays,
  calculateBill,
  localDate,
  money,
  offsetMonth,
  periodOf,
  tariff,
} from "./billing.mjs";

export function engine(db) {
  const data = db.getState();
  for (const key of ["payments", "messages", "phase3Runs"]) data[key] ??= [];
  const policy = () => data.settings.find((s) => s.scope === "enterprise");
  const today = () =>
    localDate(Date.now(), policy().timeZone || "Asia/Kolkata");
  function audit(actor, action, resource, status = "Success") {
    data.auditLogs.push({
      id: randomUUID(),
      userId: actor?.id || "system",
      userName: actor?.name || "System",
      action,
      resource,
      module: resource.split("/")[0],
      description: action + " " + resource,
      status,
      timestamp: new Date().toISOString(),
    });
  }
  function notify(userId, type, title) {
    const user = data.users.find((u) => u.id === userId);
    if (!user) return;
    const zone = data.settings.find(
      (s) => s.zoneId === user.zoneId && s.scope === "zone",
    );
    const note = {
      id: randomUUID(),
      userId,
      type,
      title,
      read: false,
      createdAt: new Date().toISOString(),
    };
    data.notifications.push(note);
    for (const channel of ["email", "sms"]) {
      if (
        user[channel + "Notifications"] &&
        zone?.[channel + "Notifications"] !== false &&
        policy()[channel + "Notifications"] !== false
      )
        data.messages.push({
          ...note,
          id: randomUUID(),
          notificationId: note.id,
          channel,
          sent: true,
          delivery: "simulated",
        });
    }
  }
  function generate(period, actor) {
    const groups = new Map();
    for (const reading of data.readings) {
      if (!groups.has(reading.meterId)) groups.set(reading.meterId, []);
      groups.get(reading.meterId).push(reading);
    }
    let generated = 0,
      skipped = 0;
    for (const m of data.meters.filter((m) => m.status === "Active")) {
      const existing = data.bills.find(
        (b) => b.meterId === m.id && periodOf(b) === period,
      );
      if (existing && (existing.generatedAt || existing.status === "Paid")) {
        skipped++;
        continue;
      }
      const id = existing?.id || randomUUID();
      const days = buildDays(
        period,
        groups.get(m.id) || [],
        policy().timeZone,
        m,
      );
      const consumption =
        Math.round(days.reduce((sum, d) => sum + d.consumption, 0) * 1000) /
        1000;
      const charges = calculateBill(consumption);
      const bill = {
        id,
        meterId: m.id,
        userId: m.ownerId,
        ownerId: m.ownerId,
        zoneId: m.zoneId,
        period,
        month: new Date(period + "-15T12:00Z").toLocaleDateString("en-US", {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }),
        consumption,
        ...charges,
        lateFee: 0,
        amount: charges.total,
        generatedAt: new Date().toISOString(),
        dueDate: offsetMonth(period, 1) + "-" + tariff.dueDay,
        status: "Pending",
      };
      if (existing) Object.assign(existing, bill);
      else data.bills.push(bill);
      data.billDays = data.billDays.filter((d) => d.billId !== id);
      data.billDays.push(
        ...days.map((d) => ({ ...d, billId: id, id: id + "-" + d.date })),
      );
      notify(m.ownerId, "Bill", "New bill for " + period);
      audit(actor, "GENERATE", "bills/" + id);
      generated++;
    }
    refreshBills();
    return { generated, skipped };
  }
  function refreshBills() {
    const date = today();
    for (const b of data.bills) {
      if (b.status === "Paid") continue;
      if (b.dueDate <= date && !b.dueNotified) {
        notify(b.ownerId, "Bill", "Bill " + b.id + " due " + b.dueDate);
        b.dueNotified = true;
      }
      if (b.dueDate < date && b.lateFee == null && !b.generatedAt)
        b.total = b.amount;
      if (b.dueDate < date && !b.lateFee) {
        b.status = "Overdue";
        b.lateFee = tariff.lateFee;
        b.amount = money(b.total + b.lateFee);
        const day = data.billDays.find((d) => d.billId === b.id);
        if (day) day.cost = money(day.cost + b.lateFee);
      }
    }
  }
  function alert(m, rule, severity) {
    if (
      data.alerts.some(
        (a) => a.meterId === m.id && a.rule === rule && a.status !== "Resolved",
      )
    )
      return;
    const a = {
      id: randomUUID(),
      meterId: m.id,
      zoneId: m.zoneId,
      ownerId: m.ownerId,
      title: rule,
      rule,
      severity,
      status: "Open",
      read: false,
      createdAt: new Date().toISOString(),
    };
    data.alerts.push(a);
    notify(m.ownerId, "Alert", rule + " on " + m.id);
    if (severity === "Critical")
      notify(
        data.zones.find((z) => z.id === m.zoneId)?.adminId,
        "Alert",
        a.title + " on " + m.id,
      );
  }
  function thresholds(m) {
    return data.settings.find((s) => s.zoneId === m.zoneId);
  }
  const latest = new Map();
  for (const r of data.readings) {
    if ((latest.get(r.meterId) || "") < r.timestamp)
      latest.set(r.meterId, r.timestamp);
  }
  function ingest(m, consumption, timestamp) {
    const previous = latest.get(m.id);
    if (previous && previous >= timestamp)
      throw Object.assign(
        new Error("Reading must follow the previous timestamp."),
        { status: 409 },
      );
    m.lastReading =
      Math.round((Number(m.lastReading) + consumption) * 1000) / 1000;
    latest.set(m.id, timestamp);
    m.lastSynced = timestamp;
    const row = {
      id: randomUUID(),
      meterId: m.id,
      zoneId: m.zoneId,
      ownerId: m.ownerId,
      reading: m.lastReading,
      consumption,
      timestamp,
    };
    data.readings.push(row);
    const s = thresholds(m);
    if (s) {
      if (consumption > s.highConsumption)
        alert(m, "High consumption", "Critical");
      if (consumption < s.lowConsumption)
        alert(m, "Low consumption", "Warning");
      if (
        previous &&
        Date.parse(timestamp) - Date.parse(previous) >
          Number(s.abnormalFrequency) * 3600000
      )
        alert(m, "Abnormal reading frequency", "Warning");
    }
    return row;
  }
  function inactive() {
    for (const m of data.meters.filter((m) => m.status === "Active")) {
      const age =
        Date.now() -
        Date.parse(latest.get(m.id) || m.lastSynced || m.installedDate);
      if (age > thresholds(m)?.inactiveDuration * 86400000)
        alert(m, "Inactive meter", "Critical");
    }
  }
  function cleanup(actor) {
    const removed = {};
    for (const [key, days] of [
      ["readings", policy().dataRetention],
      ["auditLogs", policy().auditRetention],
    ]) {
      if (!Number.isFinite(Number(days)) || Number(days) <= 0) continue;
      const before = data[key].length;
      data[key] = data[key].filter(
        (r) => Date.parse(r.timestamp) >= Date.now() - days * 86400000,
      );
      removed[key] = before - data[key].length;
    }
    audit(actor, "RETENTION", "settings");
    return removed;
  }
  return {
    data,
    policy,
    today,
    audit,
    notify,
    generate,
    refreshBills,
    ingest,
    inactive,
    cleanup,
    thresholds,
  };
}
