import fs from "node:fs";
import path from "node:path";
import { hashPassword } from "./passwords.mjs";

// Keep the team fixture and all its string IDs. Only the local working copy receives writes.
export function openDatabase() {
  const file = process.env.MDMS_DB || ".mdms/runtime.json";
  if (fs.existsSync(file)) return file;
  const db = JSON.parse(fs.readFileSync("db.json", "utf8"));
  const coordinates = {
    Mangalore: [12.914, 74.856],
    Udupi: [13.341, 74.742],
    Surathkal: [12.991, 74.804],
    Mulki: [13.091, 74.791],
  };
  const now = new Date();
  const byUser = new Map(db.users.map((u) => [u.id, u]));
  const byMeter = new Map(db.meters.map((m) => [m.id, m]));
  const byBill = new Map(db.bills.map((b) => [b.id, b]));
  const seedPassword = process.env.MDMS_SEED_PASSWORD;
  if (!seedPassword || seedPassword.length < 8) throw new Error("Set MDMS_SEED_PASSWORD to at least eight characters for the initial seed.");
  for (const user of db.users) {
    user.passwordHash = hashPassword(seedPassword);
    user.createdAt =
      db.bills
        .filter((b) => b.userId === user.id)
        .map((b) => b.dueDate)
        .sort()[0] || now.toISOString();
    user.deactivatedAt = user.status === "Active" ? null : now.toISOString();
    user.emailNotifications = true;
    user.smsNotifications = false;
  }
  for (const z of db.zones) {
    z.city = z.name;
    [z.latitude, z.longitude] = coordinates[z.name] || [null, null];
  }
  for (const m of db.meters) {
    m.meterNumber = m.id;
    m.consumerName = byUser.get(m.ownerId)?.name || m.ownerId;
  }
  for (const b of db.bills) b.ownerId = b.userId;
  for (const day of db.billDays) {
    const b = byBill.get(day.billId);
    if (b)
      Object.assign(day, {
        zoneId: b.zoneId,
        ownerId: b.userId,
        meterId: b.meterId,
      });
  }
  for (const alert of db.alerts) {
    alert.ownerId = byMeter.get(alert.meterId)?.ownerId;
    alert.read = false;
  }
  for (const entry of db.auditLogs) {
    entry.userName = byUser.get(entry.userId)?.name;
    entry.description = entry.resource + " · " + entry.status;
  }
  db.readings = [];
  now.setUTCMinutes(0, 0, 0);
  for (const z of db.zones) {
    const meter = db.meters.find((m) => m.zoneId === z.id);
    if (!meter) continue;
    for (let h = 0; h < 93 * 24; h++) {
      db.readings.push({
        id: meter.id + "-" + h,
        meterId: meter.id,
        ownerId: meter.ownerId,
        zoneId: z.id,
        timestamp: new Date(now.getTime() - h * 3600000).toISOString(),
        consumption: (2 + ((h * 7) % 31)) / 10,
      });
    }
  }
  for (const user of db.users) {
    if (!db.notifications.some((note) => note.userId === user.id)) {
      db.notifications.push({
        id: "welcome-" + user.id,
        userId: user.id,
        title: "Welcome to MDMS",
        type: "Account",
        read: false,
        createdAt: user.createdAt,
      });
    }
  }
  db.passwordResetTokens = [];
  db.mails = [];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const staging = file + "." + process.pid + ".tmp";
  fs.writeFileSync(staging, JSON.stringify(db, null, 2));
  fs.renameSync(staging, file);
  return file;
}
