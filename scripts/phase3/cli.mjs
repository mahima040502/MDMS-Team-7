import { setTimeout as delay } from "node:timers/promises";
const [job, month] = process.argv.slice(2);
const paths = {
  simulate: "/jobs/simulate",
  generate: "/billing/generate",
  retention: "/jobs/retention",
};
if (!Object.hasOwn(paths, job))
  throw new Error("Choose simulate, generate or retention.");
const base = process.env.MDMS_API || "http://127.0.0.1:3000";
async function post(path, body, token) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  return result;
}
const { token } = await post("/auth/login", {
  email: process.env.MDMS_EMAIL,
  password: process.env.MDMS_PASSWORD,
});
do {
  const result = await post(paths[job], { month }, token);
  process.stdout.write(JSON.stringify(result) + "\n");
  if (job === "simulate")
    await delay(10000 + Math.floor(Math.random() * 20001));
} while (job === "simulate");
