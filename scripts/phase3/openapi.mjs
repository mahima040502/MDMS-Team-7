import swagger from "swagger-ui-express";
const paths = {};
function add(
  method,
  path,
  summary,
  {
    fields = {},
    optional = [],
    params = [],
    code = 200,
    errors = [],
    type = "application/json",
    login = false,
  } = {},
) {
  const op = {
    summary,
    security: login ? [] : [{ bearer: [] }],
    responses: {
      [code]: {
        description: "Success",
        content: {
          [type]: {
            schema:
              type === "application/pdf"
                ? { type: "string", format: "binary" }
                : {},
          },
        },
      },
    },
  };
  for (const n of new Set([...(login ? [] : [401]), ...errors]))
    op.responses[n] = {
      description: {
        400: "Validation error",
        401: "Sign-in required",
        402: "Mock payment declined",
        403: "Role denied",
        404: "Record unavailable",
        409: "Conflict",
      }[n],
    };
  if (Object.keys(fields).length)
    op.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: fields,
            required: Object.keys(fields).filter((k) => !optional.includes(k)),
          },
        },
      },
    };
  op.parameters = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    in: "path",
    name: m[1],
    required: true,
    schema: { type: "string" },
  }));
  for (const name of params)
    op.parameters.push({
      in: "query",
      name,
      schema: { type: name === "limit" ? "integer" : "string" },
    });
  (paths[path] ??= {})[method] = op;
}
const str = { type: "string" };
add("post", "/auth/login", "Sign in and copy token into Authorize", {
  login: true,
  fields: { email: str, password: { type: "string", format: "password" } },
  errors: [401, 403],
});
add(
  "patch",
  "/settings/{id}",
  "Save thresholds or Enterprise policy for your scope",
  {
    fields: {
      highConsumption: { type: "number" },
      lowConsumption: { type: "number" },
      abnormalFrequency: { type: "number" },
      inactiveDuration: { type: "number" },
      dataRetention: { type: "number" },
      auditRetention: { type: "number" },
      autoLogout: { type: "number" },
      timeZone: str,
      currency: str,
      dateFormat: str,
      emailNotifications: { type: "boolean" },
      smsNotifications: { type: "boolean" },
    },
    optional: [
      "highConsumption",
      "lowConsumption",
      "abnormalFrequency",
      "inactiveDuration",
      "dataRetention",
      "auditRetention",
      "autoLogout",
      "timeZone",
      "currency",
      "dateFormat",
      "emailNotifications",
      "smsNotifications",
    ],
    errors: [400, 403, 404],
  },
);
add("get", "/tariff", "Read official INR tariff");
add("post", "/billing/generate", "Generate bills for a completed month", {
  fields: { month: { type: "string", example: "2026-11" } },
  errors: [400, 403],
});
add("post", "/bills/{id}/pay", "Pay your bill through the mock gateway", {
  fields: { method: { type: "string", enum: ["UPI", "card", "net banking"] } },
  code: 201,
  errors: [400, 402, 403, 404, 409],
});
add("get", "/payments/{id}/receipt", "Download a PDF receipt", {
  type: "application/pdf",
  errors: [404],
});
add("post", "/readings", "Record consumption for an active meter", {
  fields: {
    meterId: str,
    consumption: { type: "number", minimum: 0 },
    timestamp: { type: "string", format: "date-time" },
  },
  optional: ["timestamp"],
  code: 201,
  errors: [400, 403, 404, 409],
});
add("get", "/live/readings", "Retrieve recent readings newest first", {
  params: ["meterId", "since", "limit"],
  errors: [400],
});
add(
  "get",
  "/dashboard/summary",
  "Billing and alert totals visible to your role",
  { params: ["month"] },
);
add("patch", "/alerts/{id}", "Update a zone alert with a note", {
  fields: {
    status: { type: "string", enum: ["Acknowledged", "Resolved"] },
    note: str,
  },
  errors: [400, 403, 404, 409],
});
for (const c of [
  "bills",
  "billDays",
  "alerts",
  "notifications",
  "payments",
  "messages",
  "auditLogs",
  "meters",
  "settings",
])
  add("get", "/" + c, "List visible " + c, {
    params: ["_limit", "_page", ...(c === "billDays" ? ["billId"] : [])],
  });
add("post", "/jobs/simulate", "Run one simulator and alert-check tick", {
  errors: [403],
});
add("post", "/jobs/retention", "Apply Enterprise retention policies", {
  errors: [403],
});
add("get", "/reports/export", "Export visible bills as CSV", {
  type: "text/csv",
  errors: [403],
});
export function mountDocs(app) {
  const spec = {
    openapi: "3.0.3",
    info: { title: "MDMS Phase 3 API", version: "3.0.0" },
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    },
    paths,
  };
  app.get("/openapi.json", (_, res) => res.json(spec));
  app.use("/swagger", swagger.serve, swagger.setup(spec));
}
