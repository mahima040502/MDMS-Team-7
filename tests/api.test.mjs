import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashPassword } from "../scripts/passwords.mjs";
import { offsetMonth } from "../scripts/phase3/billing.mjs";

const password = randomUUID();
const month = offsetMonth(new Date().toISOString().slice(0, 7), -2);
let dir,
  file,
  server,
  base,
  spec,
  tokens = {},
  bill,
  alert,
  receipt;
async function start(rate) {
  server = fork("scripts/server.mjs", [], {
    env: {
      ...process.env,
      MDMS_DB: file,
      PORT: "0",
      MDMS_GATEWAY_SUCCESS_RATE: rate,
    },
  });
  const [{ port }] = await Promise.race([
    once(server, "message"),
    once(server, "exit").then(() => {
      throw Error("Server exited during startup");
    }),
  ]);
  base = "http://127.0.0.1:" + port;
  spec = await (await fetch(base + "/openapi.json")).json();
  for (const role of ["enterprise", "zoneAdmin", "customer", "other"]) {
    const r = await call("post", "/auth/login", null, {
      email: role + "@test.local",
      password,
    });
    assert.equal(r.status, 200);
    tokens[role] = r.body.token;
  }
}
async function stop() {
  if (server?.exitCode === null && !server.killed) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}
async function call(method, path, role, body, id, query = "") {
  assert.ok(
    spec.paths[path]?.[method],
    method + " " + path + " missing in Swagger",
  );
  const r = await fetch(base + path.replace("{id}", id) + query, {
    method: method.toUpperCase(),
    headers: {
      "Content-Type": "application/json",
      ...(role ? { Authorization: "Bearer " + tokens[role] } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    status: r.status,
    body: r.headers.get("content-type")?.includes("application/json")
      ? await r.json()
      : Buffer.from(await r.arrayBuffer()),
  };
}
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "mdms-api-"));
  file = join(dir, "fixture.json");
  const hash = hashPassword(password);
  const users = ["enterprise", "zoneAdmin", "customer", "other"].map((id) => ({
    id,
    name: id,
    email: id + "@test.local",
    passwordHash: hash,
    role: id === "other" ? "customer" : id,
    zoneId: "z",
    status: "Active",
    emailNotifications: true,
    smsNotifications: false,
  }));
  const meter = {
    id: "m",
    ownerId: "customer",
    zoneId: "z",
    status: "Active",
    lastReading: 256,
    installedDate: "2020-01-01",
  };
  await writeFile(
    file,
    JSON.stringify({
      users,
      meters: [meter],
      settings: [
        {
          id: "ENTERPRISE",
          scope: "enterprise",
          timeZone: "UTC",
          autoLogout: 30,
          dataRetention: 365,
          auditRetention: 365,
          currency: "INR",
        },
        {
          scope: "zone",
          zoneId: "z",
          highConsumption: 10,
          lowConsumption: 1,
          inactiveDuration: 2,
          abnormalFrequency: 2,
        },
      ],
      zones: [{ id: "z", adminId: "zoneAdmin" }],
      readings: [
        {
          ...meter,
          id: "r",
          meterId: "m",
          timestamp: month + "-03T12:00:00.000Z",
          consumption: 256,
          reading: 256,
        },
      ],
      bills: [],
      billDays: [],
      notifications: [],
      alerts: [],
      auditLogs: [],
      mails: [],
      passwordResetTokens: [],
    }),
  );
  await start("0");
});
after(async () => {
  await stop();
  await rm(dir, { recursive: true, force: true });
});
test("Swagger UI serves and unauthenticated access is denied", async () => {
  assert.match(await (await fetch(base + "/swagger/")).text(), /Swagger UI/i);
  assert.equal((await call("get", "/payments")).status, 401);
});
test("Only Enterprise generates bills, retries skip the meter", async () => {
  assert.equal(
    (await call("post", "/billing/generate", "customer", { month })).status,
    403,
  );
  assert.deepEqual(
    (await call("post", "/billing/generate", "enterprise", { month })).body,
    { generated: 1, skipped: 0 },
  );
  assert.equal(
    (await call("post", "/billing/generate", "enterprise", { month })).body
      .generated,
    0,
  );
});
test("Overdue fee is applied once and daily costs reconcile", async () => {
  bill = (
    await call("get", "/bills", "customer", null, null, "?period=" + month)
  ).body[0];
  assert.deepEqual(
    [bill.energy, bill.tax, bill.total, bill.lateFee, bill.amount, bill.status],
    [1166, 60.8, 1276.8, 25, 1301.8, "Overdue"],
  );
  const days = (
    await call("get", "/billDays", "customer", null, null, "?billId=" + bill.id)
  ).body;
  assert.equal(
    days.reduce((n, d) => n + d.cost, 0),
    bill.amount,
  );
});
test("Customer cannot see or pay another customer's bill", async () => {
  assert.equal((await call("get", "/bills", "other")).body.length, 0);
  assert.equal(
    (await call("post", "/bills/{id}/pay", "other", { method: "UPI" }, bill.id))
      .status,
    404,
  );
});
test("Declined payment leaves bill unpaid and survives restart", async () => {
  assert.equal(
    (
      await call(
        "post",
        "/bills/{id}/pay",
        "customer",
        { method: "UPI" },
        bill.id,
      )
    ).status,
    402,
  );
  await stop();
  await start("1");
  assert.equal(
    (await call("get", "/payments", "customer")).body[0].status,
    "Failed",
  );
  assert.equal(
    (await call("get", "/bills", "customer", null, null, "?id=" + bill.id))
      .body[0].status,
    "Overdue",
  );
});
test("Two simultaneous payments yield one receipt and one conflict", async () => {
  const responses = await Promise.all(
    [1, 2].map(() =>
      call("post", "/bills/{id}/pay", "customer", { method: "card" }, bill.id),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  receipt = responses.find((r) => r.status === 201).body.id;
  assert.equal(
    (
      await call(
        "post",
        "/bills/{id}/pay",
        "customer",
        { method: "UPI" },
        bill.id,
      )
    ).status,
    409,
  );
  const pdf = await call(
    "get",
    "/payments/{id}/receipt",
    "customer",
    null,
    receipt,
  );
  assert.equal(pdf.status, 200);
  assert.match(pdf.body.toString("ascii", 0, 5), /^%PDF-/);
  assert.equal(
    (await call("get", "/payments/{id}/receipt", "other", null, receipt))
      .status,
    404,
  );
});
test("Readings trigger deduplicated alerts, scoped live feed and channel preferences", async () => {
  for (const consumption of [16, 19, 0.5]) {
    const r = await call("post", "/readings", "enterprise", {
      meterId: "m",
      consumption,
    });
    assert.equal(r.status, 201);
  }
  const alerts = (await call("get", "/alerts", "zoneAdmin")).body;
  assert.deepEqual(
    new Set(alerts.map((a) => a.rule)),
    new Set([
      "High consumption",
      "Low consumption",
      "Abnormal reading frequency",
      "Inactive meter",
    ]),
  );
  const high = alerts.filter((a) => a.rule === "High consumption");
  assert.equal(high.length, 1);
  alert = high[0].id;
  const live = await call(
    "get",
    "/live/readings",
    "customer",
    null,
    null,
    "?limit=2",
  );
  assert.deepEqual(
    live.body.map((r) => r.consumption),
    [0.5, 19],
  );
  assert.deepEqual((await call("get", "/live/readings", "other")).body, []);
  const messages = (await call("get", "/messages", "customer")).body;
  assert.ok(messages.length);
  assert.ok(messages.every((m) => m.channel === "email"));
});
test("Zone admin acknowledges and resolves, dashboards and audit reflect changes", async () => {
  const update = (status) => ({ status, note: "Checked meter" });
  const before = (await call("get", "/dashboard/summary", "enterprise")).body;
  assert.equal(before.lastPayment.amount, 1301.8);
  assert.equal(
    (await call("patch", "/alerts/{id}", "customer", update("Resolved"), alert))
      .status,
    403,
  );
  for (const s of ["Acknowledged", "Resolved"])
    assert.equal(
      (await call("patch", "/alerts/{id}", "zoneAdmin", update(s), alert))
        .status,
      200,
    );
  assert.equal(
    (await call("get", "/dashboard/summary", "enterprise")).body.criticalAlerts,
    before.criticalAlerts - 1,
  );
  const log = (await call("get", "/auditLogs", "enterprise")).body;
  for (const action of ["LOGIN", "PAY", "GENERATE", "Acknowledged", "Resolved"])
    assert.ok(log.some((l) => l.action === action));
});
test("Simulator, export and retention jobs execute", async () => {
  assert.equal(
    (await call("post", "/jobs/simulate", "enterprise", {})).status,
    200,
  );
  assert.match(
    (await call("get", "/reports/export", "zoneAdmin")).body.toString(),
    /Bill,Meter,Amount,Status/,
  );
  assert.equal(
    (await call("post", "/jobs/retention", "enterprise", {})).status,
    200,
  );
});
test("Enterprise export cannot be called by customers and invalid live window is rejected", async () => {
  assert.equal((await call("get", "/reports/export", "customer")).status, 403);
  assert.equal(
    (await call("get", "/live/readings", "customer", null, null, "?limit=501"))
      .status,
    400,
  );
});
test("Retention removes expired readings while preserving issued bills", async () => {
  const old = await call(
    "get",
    "/live/readings",
    "enterprise",
    null,
    null,
    "?since=" + month + "-01",
  );
  assert.ok(old.body.some((r) => r.id === "r"));
  const changed = await fetch(base + "/settings/ENTERPRISE", {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + tokens.enterprise,
    },
    body: JSON.stringify({ dataRetention: 1 }),
  });
  assert.equal(changed.status, 200);
  assert.ok(
    (await call("post", "/jobs/retention", "enterprise", {})).body.readings >=
      1,
  );
  assert.ok(
    (await call("get", "/bills", "customer")).body.some(
      (b) => b.id === bill.id && b.status === "Paid",
    ),
  );
});
test("Enterprise inactivity timeout expires bearer sessions", async () => {
  const changed = await fetch(base + "/settings/ENTERPRISE", {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + tokens.enterprise,
    },
    body: JSON.stringify({ autoLogout: 0.0001 }),
  });
  assert.equal(changed.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await call("get", "/payments", "customer")).status, 401);
});
