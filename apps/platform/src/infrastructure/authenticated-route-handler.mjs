import { isVerifiedTenantPrincipal } from "./tenant-principal.mjs";

const SAFE_AUTH_ERRORS = new Map([
  ["AUTHENTICATION_REQUIRED", { status: 401, message: "Authentication is required." }],
  ["FORBIDDEN", { status: 403, message: "This workspace is not accessible." }],
  ["CSRF_REJECTED", { status: 403, message: "The request could not be validated." }],
  ["SESSION_SERVICE_UNAVAILABLE", { status: 503, message: "Authentication is temporarily unavailable. Please try again." }]
]);

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function authenticationFailure(error) {
  const safe = SAFE_AUTH_ERRORS.get(error?.code);
  if (safe) {
    return jsonResponse({ error: error.code, message: safe.message }, safe.status);
  }
  return jsonResponse({ error: "INTERNAL_SERVER_ERROR" }, 500);
}

/**
 * Composes the provider-neutral authenticated request boundary with a
 * framework-compatible Web Request -> Response handler.
 *
 * This does not configure an identity provider or database connection. The
 * caller must supply a real boundary created by
 * createPostgresAuthenticatedRequestBoundary. A route is protected only
 * when it explicitly exports the returned handler.
 */
export function createAuthenticatedRouteHandler({ boundary, handler } = {}) {
  if (typeof boundary?.authenticate !== "function") {
    throw new TypeError("An authenticated request boundary is required.");
  }
  if (typeof handler !== "function") {
    throw new TypeError("An authenticated route handler is required.");
  }

  return async function authenticatedRoute(request, context) {
    let principal;
    try {
      principal = await boundary.authenticate(request);
    } catch (error) {
      return authenticationFailure(error);
    }

    if (!isVerifiedTenantPrincipal(principal)) {
      return jsonResponse({ error: "AUTHENTICATION_BOUNDARY_INVALID" }, 500);
    }

    let response;
    try {
      response = await handler({ request, principal, context });
    } catch {
      return jsonResponse({ error: "INTERNAL_SERVER_ERROR" }, 500);
    }
    if (!(response instanceof Response)) {
      return jsonResponse({ error: "ROUTE_RESPONSE_INVALID" }, 500);
    }

    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  };
}
