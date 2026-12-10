import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { jsPDF } from "jspdf";
import { money, offsetMonth, periodOf, tariff } from "./billing.mjs";

export function mountPhase3(app, core, { db, fail, visible }) {
  const { data, audit, notify, today } = core;
  const processing = new Set();
  const allowed = (req, role) => {
    if (req.actor.role !== role) fail(role + " access required.", 403);
  };
  const scoped = (req, name) =>
    data[name].filter((row) => visible(name, row, req.actor));
  function period(value) {
    if (
      typeof value !== "string" ||
      !/^(19|20)\d\d-(0[1-9]|1[0-2])$/.test(value)
    )
      fail("Enter a month as YYYY-MM.");
    return value;
  }
  app.get("/tariff", (_, res) => res.json(tariff));
  app.post("/billing/generate", (req, res) => {
    allowed(req, "enterprise");
    const month = period(req.body.month);
    if (month >= today().slice(0, 7)) fail("Choose a completed billing month.");
    const result = core.generate(month, req.actor);
    db.write();
    res.json(result);
  });
  app.post("/bills/:id/pay", async (req, res, next) => {
    let acquired = false;
    const id = req.params.id;
    try {
      allowed(req, "customer");
      const bill = scoped(req, "bills").find((b) => b.id === id);
      if (!bill) fail("Bill not found.", 404);
      const method = req.body.method;
      if (!["UPI", "card", "net banking"].includes(method))
        fail("Choose UPI, card or net banking.");
      if (bill.status === "Paid" || processing.has(id))
        fail("Bill already paid or payment in progress.", 409);
      processing.add(id);
      acquired = true;
      await delay(150);
      core.refreshBills();
      const success =
        Math.random() < Number(process.env.MDMS_GATEWAY_SUCCESS_RATE ?? 0.8);
      const payment = {
        id: randomUUID(),
        billId: id,
        ownerId: bill.ownerId,
        zoneId: bill.zoneId,
        amount: bill.amount,
        method,
        status: success ? "Success" : "Failed",
        transactionId: randomUUID(),
        time: new Date().toISOString(),
      };
      data.payments.push(payment);
      if (success) {
        bill.status = "Paid";
        bill.paidAt = payment.time;
        notify(bill.ownerId, "Payment", "Payment received for " + id);
      }
      audit(req.actor, "PAY", "bills/" + id, payment.status);
      db.write();
      res
        .status(success ? 201 : 402)
        .json({
          ...payment,
          message: success
            ? "Payment received."
            : "Mock gateway declined. Please retry.",
        });
    } catch (error) {
      next(error);
    } finally {
      if (acquired) processing.delete(id);
    }
  });
  app.get("/payments/:id/receipt", (req, res) => {
    const payment = scoped(req, "payments").find(
      (p) => p.id === req.params.id && p.status === "Success",
    );
    if (!payment) fail("Receipt not found.", 404);
    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text("MDMS payment receipt", 20, 25);
    doc.setFontSize(11);
    doc.text(
      [
        "Bill: " + payment.billId,
        "Transaction: " + payment.transactionId,
        "Amount (INR): " + payment.amount.toFixed(2),
        "Method: " + payment.method,
        "Paid at: " + payment.time,
      ],
      20,
      43,
    );
    res
      .attachment("receipt-" + payment.id + ".pdf")
      .send(Buffer.from(doc.output("arraybuffer")));
  });
  app.post("/readings", (req, res) => {
    allowed(req, "enterprise");
    const { meterId, consumption } = req.body;
    const meter = data.meters.find(
      (m) => m.id === meterId && m.status === "Active",
    );
    if (!meter) fail("Active meter not found.", 404);
    const ms = Date.parse(req.body.timestamp ?? new Date().toISOString());
    if (
      !Number.isFinite(ms) ||
      ms > Date.now() ||
      !Number.isFinite(consumption) ||
      consumption < 0 ||
      consumption > 1e7
    )
      fail(
        "Enter a nonnegative consumption and a valid past or current timestamp.",
      );
    const record = core.ingest(
      meter,
      Math.round(consumption * 1000) / 1000,
      new Date(ms).toISOString(),
    );
    db.write();
    res.status(201).json(record);
  });
  app.get("/live/readings", (req, res) => {
    const limit = Number(req.query.limit ?? 100);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      fail("Limit must be 1–500.");
    const since = Date.parse(
      req.query.since ?? new Date(Date.now() - 86400000).toISOString(),
    );
    if (!Number.isFinite(since)) fail("Invalid time window.");
    const rows = scoped(req, "readings").filter(
      (r) =>
        (!req.query.meterId || r.meterId === req.query.meterId) &&
        Date.parse(r.timestamp) >= since,
    );
    rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    res.json(rows.slice(0, limit));
  });
  app.post("/jobs/simulate", (req, res) => {
    allowed(req, "enterprise");
    core.inactive();
    let added = 0;
    const now = new Date(),
      hour = Number(
        new Intl.DateTimeFormat("en-GB", {
          timeZone: core.policy().timeZone,
          hour: "2-digit",
        }).format(now),
      );
    for (const m of data.meters.filter((m) => m.status === "Active")) {
      if (m.lastSynced >= now.toISOString() || Math.random() < 0.08) continue;
      const s = core.thresholds(m);
      const load =
        (hour >= 18 && hour < 23 ? 2.5 : hour < 6 ? 0.5 : 1.5) *
        (0.85 + Math.random() * 0.3);
      // 20 seconds of load in kW, with occasional meter spikes.
      const units =
        Math.random() < 0.015
          ? Number(s?.highConsumption || 30) + 1
          : load / 180;
      core.ingest(m, Math.round(units * 1000) / 1000, now.toISOString());
      added++;
    }
    db.write();
    res.json({ added });
  });
  app.patch("/alerts/:id", (req, res, next) => {
    if (
      req.actor.role === "customer" &&
      Object.keys(req.body).every((k) => k === "read")
    )
      return next();
    allowed(req, "zoneAdmin");
    const a = scoped(req, "alerts").find((a) => a.id === req.params.id);
    if (!a) fail("Alert not found.", 404);
    const { status, note } = req.body;
    if (
      !["Acknowledged", "Resolved"].includes(status) ||
      typeof note !== "string" ||
      !note.trim()
    )
      fail("Choose a status and enter a note.");
    if (a.status === "Resolved" || a.status === status)
      fail("Invalid status transition.", 409);
    Object.assign(a, {
      status,
      note: note.trim(),
      changedBy: req.actor.id,
      changedAt: new Date().toISOString(),
    });
    audit(req.actor, status, "alerts/" + a.id);
    db.write();
    res.json(a);
  });
  app.get("/dashboard/summary", (req, res) => {
    const bills = scoped(req, "bills"),
      alerts = scoped(req, "alerts").filter(
        (a) => a.severity === "Critical" && a.status !== "Resolved",
      );
    const payments = scoped(req, "payments")
      .filter((p) => p.status === "Success")
      .sort((a, b) => b.time.localeCompare(a.time));
    const month = period(req.query.month ?? today().slice(0, 7));
    const sum = (rows) => money(rows.reduce((n, r) => n + r.amount, 0));
    const byZone = {};
    for (const a of alerts) byZone[a.zoneId] = (byZone[a.zoneId] || 0) + 1;
    res.json({
      month,
      thisMonthBill: sum(bills.filter((b) => periodOf(b) === month)),
      outstanding: sum(bills.filter((b) => b.status !== "Paid")),
      paid: sum(payments),
      lastPayment: payments[0] ?? null,
      criticalAlerts: alerts.length,
      criticalAlertsByZone: byZone,
      currency: core.policy().currency,
      timeZone: core.policy().timeZone,
      dateFormat: core.policy().dateFormat || null,
    });
  });
  app.post("/jobs/retention", (req, res) => {
    allowed(req, "enterprise");
    const removed = core.cleanup(req.actor);
    db.write();
    res.json(removed);
  });
  app.get("/reports/export", (req, res) => {
    if (req.actor.role === "customer") fail("Admin access required.", 403);
    const rows = scoped(req, "bills");
    audit(req.actor, "EXPORT", "bills");
    db.write();
    res
      .attachment("bills.csv")
      .send(
        [
          "Bill,Meter,Amount,Status",
          ...rows.map((b) => [b.id, b.meterId, b.amount, b.status].join(",")),
        ].join("\n"),
      );
  });
  function maintenance() {
    const date = today();
    if (data.phase3Runs.includes(date)) return;
    const previous = offsetMonth(date.slice(0, 7), -1);
    // Catch up the previous closed month after downtime.
    if (!data.phase3Runs.some((d) => d.startsWith(date.slice(0, 7))))
      core.generate(previous, null);
    core.refreshBills();
    core.inactive();
    core.cleanup(null);
    data.phase3Runs.push(date);
    db.write();
  }
  maintenance();
  setInterval(maintenance, 60000).unref();
}
