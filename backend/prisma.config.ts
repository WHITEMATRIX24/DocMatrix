
import { defineConfig, env } from "prisma/config";
import {
  assertDatabaseEnvironmentIsolation,
  loadEnvironmentFiles,
} from "./src/common/config/database-env.config.js";

loadEnvironmentFiles(process.env);
const isPrismaGenerateOnly =
  process.argv.includes("generate") &&
  !process.argv.some((arg) => ["migrate", "db", "push", "reset"].includes(arg));
if (!isPrismaGenerateOnly) {
  assertDatabaseEnvironmentIsolation(process.env, { requireUrl: true });
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  engine: "classic",
  datasource: {
    url: env("DATABASE_URL"),
  },
});
