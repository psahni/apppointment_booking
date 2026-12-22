import "server-only";
import { createDatabase } from "./connection";
import { readAuthEnvironment } from "@/platform/env";

// Share one connection pool across webpack-compiled Next.js route modules in the same Node process.
const globalForDatabase = globalThis as typeof globalThis & {
  __nuvortiqDatabase?: ReturnType<typeof createDatabase>;
};

export function getDatabase() {
  globalForDatabase.__nuvortiqDatabase ??= createDatabase(readAuthEnvironment().DATABASE_URL);
  return globalForDatabase.__nuvortiqDatabase;
}
