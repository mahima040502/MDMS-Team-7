import { engine } from "./phase3/engine.mjs";
import { mountPhase3 } from "./phase3/routes.mjs";
import { mountDocs } from "./phase3/openapi.mjs";
import { openDatabase } from "./upgrade-data.mjs";
import jsonServer from "json-server";
import { randomBytes, createHash } from "node:crypto";
import { hashPassword, matchesPassword } from "./passwords.mjs";

import { deliverVerification } from "./verification-mail.mjs";

const app = jsonServer.create();
const db = jsonServer.router(openDatabase()).db;
const core = engine(db);
mountDocs(app);
const sessions = new Map();
const rows = (name) => db.get(name).value();
const byId = (name, id) => rows(name).find((row) => row.id === id);
const nextId = (name) =>
  name.slice(0, 1).toUpperCase() + "-" + randomBytes(8).toString("hex");
const now = () => new Date().toISOString();
const random = () => randomBytes(24).toString("hex");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const area = (user) =>
  user.role === "enterprise"
    ? "enterprise"
    : user.role === "zoneAdmin"
      ? "zone"
      : "user";
const publicUser = ({ passwordHash, ...user }) => ({
  ...user,
  area: area(user),
});
const emailKey = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase();
const findEmail = (email) =>
  rows("users").find((user) => emailKey(user.email) === emailKey(email));
const validPassword = (value) =>
  typeof value === "string" &&
  value.length >= 8 &&
  value.length <= 256 &&
  /[a-z]/i.test(value) &&
  /\d/.test(value);
function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
function mail(to, subject, body, link) {
  const message = {
    id: nextId("mails"),
    to,
    subject,
    body,
    link,
    time: now(),
  };
  rows("mails").push(message);
  return message;
}
function audit(actor, action, user) {
  rows("auditLogs").push({
    id: nextId("auditLogs"),
    userId: actor.id,
    userName: actor.name,
    action,
    module: "Users",
    resource: "User",
    status: "Success",
    description: action + " " + user.name,
    timestamp: now(),
  });
}
app.use(jsonServer.bodyParser);
app.post("/auth/login", (req, res) => {
  const user = findEmail(req.body.email);
  if (!user) fail("Unknown email address.", 401);
  if (!matchesPassword(req.body.password, user.passwordHash))
    fail("Incorrect password.", 401);
  if (user.status !== "Active") fail("This account is deactivated.", 403);
  if (user.verification && user.verification !== "accepted") fail("Email verification is " + user.verification + ".", 403);
  const token = random();
  sessions.set(token, {id:user.id, seen:Date.now()});
  core.audit(user,"LOGIN","auth"); db.write();
  res.json({ token, user: publicUser(user) });
});
app.post("/auth/forgot", (req, res) => {
  const user = findEmail(req.body.email);
  if (user?.status === "Active") {
    const token = random();
    rows("passwordResetTokens").push({
      id: nextId("passwordResetTokens"),
      token: digest(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + 1800000).toISOString(),
      used: false,
    });
    mail(
      user.email,
      "Reset your MDMS password",
      "Open this link within 30 minutes.",
      "/reset-password/" + token,
    );
    db.write();
  }
  res.sendStatus(204);
});
function validReset(token) {
  const record = rows("passwordResetTokens").find(
    (item) => item.token === digest(String(token)),
  );
  if (!record || record.used || Date.parse(record.expiresAt) <= Date.now())
    fail("This reset link is invalid, expired or already used.");
  return record;
}
app.post("/auth/reset-check", (req, res) => {
  validReset(req.body.token);
  res.sendStatus(204);
});
app.post("/auth/reset", (req, res) => {
  const record = validReset(req.body.token);
  if (!validPassword(req.body.password))
    fail("Use 8–256 characters including a letter and number.");
  const user = byId("users", record.userId);
  user.passwordHash = hashPassword(req.body.password);
  invalidate(user.id);
  db.write();
  res.sendStatus(204);
});
function invalidate(userId) {
  for (const record of rows("passwordResetTokens"))
    if (record.userId === userId) record.used = true;
  for (const [key, session] of sessions) if (session.id === userId) sessions.delete(key);
}
// Opening a link never decides the request. Only the explicit button submits it.
app.post("/auth/verify-email", (req, res) => {
  const { token, choice } = req.body;
  if (!["accept", "reject"].includes(choice)) fail("Choose Accept or Reject.");
  const message = rows("mails").find((m) => m.decision && m.link === "/verify-email/" + token);
  const user = message && byId("users", message.userId);
  if (!user || user.email !== message.to || message.expiresAt <= Date.now()) fail("This verification link is invalid or expired.");
  if (message.decision !== "pending") fail("This request was already " + message.decision + ".", 409);
  message.decision = user.verification = choice === "accept" ? "accepted" : "rejected";
  db.write();
  res.json({ decision: message.decision });
});

async function sendRegistrationMail(user) {
  const message = rows("mails").find((m) => m.userId === user.id && m.decision === "pending");
  message.delivery = await deliverVerification(message);
  db.write();
}

// The brief permits this local training mailbox for demonstrating delivery.
app.get("/dev/mailbox", (_, res) => res.json(rows("mails").slice().reverse()));
app.use((req, res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer /, "");
  const session = sessions.get(token);
  if (session && Date.now()-session.seen >= Number(core.policy().autoLogout || 30)*60000) {
    sessions.delete(token); return res.status(401).json({message:"Session expired."});
  }
  if (session) session.seen=Date.now();
  const user = byId("users", session?.id);
  if (!user || user.status !== "Active")
    return res.status(401).json({ message: "Please sign in." });
  req.actor = user;
  req.token = token;
  next();
});
mountPhase3(app,core,{db,fail,visible});
app.post("/notifications/mark-read", (req, res) => {
  if (!Array.isArray(req.body.ids)) fail("Choose notifications.");
  const ids = new Set(req.body.ids);
  for (const note of rows("notifications")) {
    if (note.userId === req.actor.id && ids.has(note.id)) note.read = true;
  }
  db.write();
  res.sendStatus(204);
});
app.get("/auth/session", (req, res) => res.json(publicUser(req.actor)));
app.post("/auth/logout", (req, res) => {
  sessions.delete(req.token);
  core.audit(req.actor,"LOGOUT","auth"); db.write();
  res.sendStatus(204);
});
app.patch("/profile", (req, res) => {
  const user = req.actor;
  const {
    name,
    phone,
    password,
    currentPassword,
    emailNotifications,
    smsNotifications,
  } = req.body;
  if (!name?.trim()) fail("Enter your name.");
  const email = emailKey(req.body.email ?? user.email);
  const duplicate = findEmail(email);
  if (!/^\S+@\S+\.\S+$/.test(email) || (duplicate && duplicate.id !== user.id))
    fail("Enter a unique, valid email.");
  if (
    password &&
    (!validPassword(password) ||
      !matchesPassword(currentPassword, user.passwordHash))
  )
    fail("Check the current password and new password requirements.");
  if (password) {
    user.passwordHash = hashPassword(password);
    invalidate(user.id);
    sessions.set(req.token, {id:user.id, seen:Date.now()});
  }
  Object.assign(user, {
    name: name.trim(),
    email,
    phone,
    emailNotifications: !!emailNotifications,
    smsNotifications: !!smsNotifications,
  });
  audit(user, "UPDATE", user);
  db.write();
  res.json(publicUser(user));
});

const collections = [
  "zones",
  "meters",
  "users",
  "bills",
  "billDays",
  "payments",
  "messages",
  "readings",
  "alerts",
  "notifications",
  "auditLogs",
  "settings",
  "chartSeries",
];
function visible(name, row, user) {
  if (name === "notifications" || name === "messages") return row.userId === user.id;
  if (area(user) === "enterprise") return true;
  if (name === "zones") return row.id === user.zoneId;
  if (area(user) === "zone")
    return (
      row.zoneId === user.zoneId &&
      (name !== "users" || row.role === "customer" || row.id === user.id)
    );
  if (name === "users") return row.id === user.id;
  return (
    ["meters", "bills", "billDays", "readings", "alerts", "payments"].includes(name) &&
    row.ownerId === user.id
  );
}
function list(name, query, user) {
  let result = rows(name).filter((row) => visible(name, row, user));
  if (name === "users") result = result.map(publicUser);
  for (const [key, value] of Object.entries(query)) {
    if (key.startsWith("_") || key === "q") continue;
    if (key.endsWith("_gte"))
      result = result.filter((row) => row[key.slice(0, -4)] >= value);
    else if (key.endsWith("_lte"))
      result = result.filter((row) => row[key.slice(0, -4)] <= value);
    else if (key.endsWith("_ne"))
      result = result.filter((row) => String(row[key.slice(0, -3)]) !== value);
    else
      result = result.filter((row) =>
        [value].flat().includes(String(row[key])),
      );
  }
  if (query.q)
    result = result.filter((row) =>
      Object.values(row).some((value) =>
        String(value).toLowerCase().includes(String(query.q).toLowerCase()),
      ),
    );
  if (query._sort)
    result.sort(
      (a, b) =>
        String(a[query._sort] ?? "").localeCompare(
          String(b[query._sort] ?? ""),
          undefined,
          { numeric: true },
        ) * (query._order === "desc" ? -1 : 1),
    );
  return result;
}
app.get("/:collection/:id?", (req, res) => {
  const { collection, id } = req.params;
  if (!collections.includes(collection)) fail("Unknown collection.", 404);
  const data = list(collection, req.query, req.actor);
  if (id) {
    const record = data.find((row) => row.id === id);
    if (!record) fail("Record not found.", 404);
    return res.json(record);
  }
  res.set("X-Total-Count", String(data.length));
  const limit = Math.max(
    1,
    Math.floor(Number(req.query._limit)) || data.length,
  );
  const start = (Math.max(1, Number(req.query._page) || 1) - 1) * limit;
  res.json(data.slice(start, start + limit));
});

function account(actor, role, zoneId, name, email) {
  email = emailKey(email);
  if (!name?.trim() || !/^\S+@\S+\.\S+$/.test(email))
    fail("Enter a name and a valid email.");
  if (findEmail(email)) fail("This email is already in use.");
  const password = random().slice(0, 14) + "A1";
  const user = {
    id: nextId("users"),
    name: name.trim(),
    email,
    role,
    zoneId,
    status: "Active",
    createdAt: now(),
    deactivatedAt: null,
    passwordHash: hashPassword(password),
    emailNotifications: true,
    smsNotifications: false,
  };
  rows("users").push(user);
  user.verification = "pending";
  const message = mail(email, "Confirm your MDMS email",
    "An MDMS account was created for this address. Accept to enable sign-in or reject if this account is unexpected. Temporary password: " + password,
    "/verify-email/" + random());
  Object.assign(message, { userId: user.id, decision: "pending", expiresAt: Date.now() + 86400000, delivery: "Queued" });
  audit(actor, "CREATE", user);
  return user;
}
app.post("/users", (req, res, next) => {
  if (area(req.actor) !== "zone")
    fail("Only zone admins can add customers.", 403);
  const user = account(
    req.actor,
    "customer",
    req.actor.zoneId,
    req.body.name,
    req.body.email,
  );
  user.phone = String(req.body.phone ?? "");
  db.write();
  sendRegistrationMail(user).then(() => res.status(201).json(publicUser(user))).catch(next);
});
app.post("/zones", (req, res, next) => {
  if (area(req.actor) !== "enterprise")
    fail("Enterprise access required.", 403);
  const { name, city, adminName, adminEmail, latitude, longitude } = req.body;
  if (!name?.trim() || !city?.trim() || !validLocation(latitude, longitude))
    fail("Enter a zone name, city and valid coordinates.");
  const id = nextId("zones");
  const admin = account(req.actor, "zoneAdmin", id, adminName, adminEmail);
  const zone = {
    id,
    name,
    city,
    latitude: Number(latitude),
    longitude: Number(longitude),
    adminId: admin.id,
    zoneCode: "ZONE-" + id,
    status: "Active",
    createdAt: now(),
    totalMeters: 0,
  };
  rows("zones").push(zone);
  core.audit(req.actor,"CREATE","zones/"+zone.id);
  rows("settings").push({
    id: nextId("settings"),
    scope: "zone",
    zoneId: id,
    highConsumption: 30,
    lowConsumption: 2,
    abnormalFrequency: 3,
    inactiveDuration: 24,
  });
  db.write();
  sendRegistrationMail(admin).then(() => res.status(201).json(zone)).catch(next);
});
function validLocation(lat, lng) {
  return (
    [lat, lng].every(
      (v) => v != null && String(v).trim() !== "" && Number.isFinite(Number(v)),
    ) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}
function meterValues(body, zoneId, existing) {
  const owner = byId("users", body.ownerId ?? existing?.ownerId);
  if (!owner || owner.zoneId !== zoneId || owner.role !== "customer")
    fail("Choose a customer from this zone.");
  const number = String(body.meterNumber ?? existing?.meterNumber ?? "").trim();
  if (
    !number ||
    rows("meters").some(
      (m) => m.id !== existing?.id && m.meterNumber === number,
    )
  )
    fail("Enter a unique meter number.");
  return {
    meterNumber: number,
    zoneId,
    ownerId: owner.id,
    consumerName: owner.name,
  };
}
function makeMeter(body, zoneId, id) {
  const values = meterValues(body, zoneId);
  const address = String(body.address ?? "").trim();
  if (!address) fail("Enter the installation address.");
  return {
    id,
    ...values,
    address,
    installedDate: body.installedDate || now(),
    tariffCategory: body.tariffCategory || "Residential",
    status: "Active",
    lastReading: 0,
  };
}
app.post("/meters", (req, res) => {
  if (area(req.actor) !== "zone") fail("Zone admin access required.", 403);
  const meter = makeMeter(req.body, req.actor.zoneId, nextId("meters"));
  rows("meters").push(meter);
  core.audit(req.actor,"CREATE","meters/"+meter.id);
  db.write();
  res.status(201).json(meter);
});
app.post("/meters/import", (req, res) => {
  if (area(req.actor) !== "zone") fail("Zone admin access required.", 403);
  if (!Array.isArray(req.body.entries) || !req.body.entries.length)
    fail("Choose a CSV containing meter rows.");
  const numbers = new Set();
  const ready = [];
  const firstId = nextId("meters");
  const preview = req.body.entries.map((entry, index) => {
    let issue = "";
    try {
      const meter = makeMeter(entry, req.actor.zoneId, firstId + "-" + index);
      if (numbers.has(meter.meterNumber))
        fail("Duplicate meter number in this file.");
      numbers.add(meter.meterNumber);
      ready.push(meter);
    } catch (error) {
      issue = error.message;
    }
    return {
      meterNumber: entry.meterNumber,
      ownerId: entry.ownerId,
      address: entry.address,
      issue,
    };
  });
  // Recheck the entire file on confirmation before writing any of its rows.
  if (req.body.confirm && ready.length === preview.length) {
    rows("meters").push(...ready);
    core.audit(req.actor,"IMPORT","meters/"+ready.length);
    db.write();
  }
  res.json(preview);
});
app.patch("/:collection/:id", (req, res) => {
  const { collection, id } = req.params;
  const actor = req.actor;
  if (
    ![
      "users",
      "zones",
      "meters",
      "settings",
      "notifications",
      "alerts",
    ].includes(collection)
  )
    fail("Update unavailable.", 403);
  const record = byId(collection, id);
  if (!record || !visible(collection, record, actor))
    fail("Record not found.", 404);
  const body = req.body;
  let keys = [];
  if (
    collection === "notifications" ||
    (collection === "alerts" && area(actor) === "user")
  )
    keys = ["read"];
  else {
    if (area(actor) === "user") fail("Admin access required.", 403);
    if (collection === "users") {
      if (area(actor) === "zone" && record.role !== "customer")
        fail("Choose a customer.", 403);
      if (body.email !== undefined) {
        const email = emailKey(body.email);
        const duplicate = findEmail(email);
        if (
          !/^\S+@\S+\.\S+$/.test(email) ||
          (duplicate && duplicate.id !== record.id)
        )
          fail("Enter a unique, valid email.");
        body.email = email;
      }
      if (body.name !== undefined && !body.name.trim()) fail("Enter a name.");
      if (body.status && !["Active", "Deactivated"].includes(body.status))
        fail("Invalid status.");
      if (body.status && body.status !== record.status) {
        record.deactivatedAt = body.status === "Deactivated" ? now() : null;
        if (record.deactivatedAt) invalidate(record.id);
      }
      keys = ["name", "email", "phone", "status"];
      audit(
        actor,
        body.status
          ? body.status === "Active"
            ? "ACTIVATE"
            : "DEACTIVATE"
          : "UPDATE",
        record,
      );
    } else if (collection === "meters") {
      if (
        body.status &&
        !["Active", "Deactivated", "Maintenance"].includes(body.status)
      )
        fail("Invalid meter status.");
      Object.assign(record, meterValues(body, record.zoneId, record));
      keys = ["address", "installedDate", "tariffCategory", "status"];
    } else if (collection === "zones") {
      if (area(actor) !== "enterprise")
        fail("Enterprise access required.", 403);
      if (
        !validLocation(
          body.latitude ?? record.latitude,
          body.longitude ?? record.longitude,
        )
      )
        fail("Invalid coordinates.");
      if (
        (body.name !== undefined && !body.name.trim()) ||
        (body.city !== undefined && !body.city.trim())
      )
        fail("Enter a zone name and city.");
      if (body.status && !["Active", "Deactivated"].includes(body.status))
        fail("Invalid zone status.");
      keys = ["name", "city", "latitude", "longitude", "status"];
    } else if (collection === "settings") {
      if (area(actor) === "enterprise" && record.zoneId)
        fail("Choose enterprise settings.");
      keys = record.zoneId
        ? [
            "highConsumption",
            "lowConsumption",
            "inactiveDuration",
            "abnormalFrequency",
            "emailNotifications",
            "smsNotifications",
          ]
        : [
            "dataRetention",
            "auditRetention",
            "autoLogout",
            "companyName",
            "timeZone",
            "language",
            "currency",
            "dateFormat",
            "maintenanceMode",
            "defaultNotifications",
            "emailNotifications",
            "smsNotifications",
          ];
    }
  }
  if (collection === "settings") {
    for (const k of ["autoLogout","dataRetention","auditRetention","abnormalFrequency","inactiveDuration","highConsumption","lowConsumption"]) {
      if (body[k] !== undefined && (!Number.isFinite(Number(body[k])) || Number(body[k]) < (k.endsWith("Consumption") ? 0 : 0.000001))) fail("Invalid "+k);
    }
    if (body.timeZone !== undefined) {
      try { new Intl.DateTimeFormat("en",{timeZone:body.timeZone}); } catch { fail("Unknown time zone."); }
    }
  }
  if (["settings","zones","meters"].includes(collection)) core.audit(actor,body.status || "UPDATE",collection+"/"+id);
  for (const key of keys) if (body[key] !== undefined) record[key] = body[key];
  db.write();
  res.json(collection === "users" ? publicUser(record) : record);
});
app.use((error, req, res, next) => {
  res.status(error.status || 500).json({
    message: error.status ? error.message : "Could not complete the request.",
  });
});
const server = app.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
  process.send?.({port:server.address().port});
});
