import { OpenAPIRegistry, OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { ErrorResponse } from "./schemas/common.ts";
import { routes, type RouteDef } from "./routes.ts";

const errorDescriptions: Record<number, string> = {
  400: "Invalid request",
  401: "Missing, invalid or revoked credentials",
  404: "Not found",
  409: "Conflict",
  413: "Request body too large",
  429: "Too many attempts",
};

/** Builds the OpenAPI 3.0 document from the route registry. Deterministic. */
export function buildOpenApiDocument() {
  const registry = new OpenAPIRegistry();
  const bearer = registry.registerComponent("securitySchemes", "bearer", {
    type: "http",
    scheme: "bearer",
  });

  for (const route of Object.values(routes) as RouteDef[]) {
    const responses: Record<string, object> = {
      200: {
        description: "OK",
        content: route.binary
          ? { [route.binary]: { schema: { type: "string", format: "binary" } } }
          : { "application/json": { schema: route.response } },
      },
    };
    for (const status of route.errors) {
      responses[status] = {
        description: errorDescriptions[status] ?? "Error",
        content: { "application/json": { schema: ErrorResponse } },
      };
    }

    registry.registerPath({
      method: route.method,
      path: route.path,
      summary: route.summary,
      ...(route.auth ? { security: [{ [bearer.name]: [] }] } : {}),
      request: {
        ...("params" in route ? { params: route.params } : {}),
        ...("query" in route ? { query: route.query } : {}),
        ...("body" in route
          ? { body: { required: true, content: { "application/json": { schema: route.body } } } }
          : {}),
      },
      responses,
    });
  }

  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: "3.0.3",
    info: { title: "Cairn API", version: "0.0.0" },
  });
}
