import { defineConfig } from "drizzle-kit";

// Migrations are generated from src/db/schema.ts with `pnpm db:generate`,
// reviewed, and committed. Never use `drizzle-kit push`.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
});
