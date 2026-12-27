import { createAuthenticatedRouteHandler } from "./authenticated-route-handler.mjs";

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

/**
 * Creates a protected GET handler for tenant commercial reporting.
 * A real provider-backed request boundary is mandatory; this factory does not
 * create sessions, choose an identity provider, or trust browser tenant IDs.
 */
export function createCommercialReportingRoute({ boundary, reportingService } = {}) {
  if (typeof reportingService?.summary !== "function") {
    throw new TypeError("A commercial reporting service is required.");
  }
  return createAuthenticatedRouteHandler({
    boundary,
    handler: async ({ request, principal }) => {
      if (request.method !== "GET") {
        return json({ error: "METHOD_NOT_ALLOWED" }, 405);
      }
      try {
        const summary = await reportingService.summary(principal);
        return json({ data: summary }, 200);
      } catch (error) {
        const status = [401, 403, 503].includes(error?.status) ? error.status : 500;
        const code = status === 500 ? "REPORTING_UNAVAILABLE" :
          status === 401 ? "AUTHENTICATION_REQUIRED" : status === 403 ? "FORBIDDEN" : "SESSION_SERVICE_UNAVAILABLE";
        return json({ error: code }, status);
      }
    }
  });
}
