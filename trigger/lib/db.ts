import { getDb as getDbFromPackage } from "@meridian/database";

let dbInstance: ReturnType<typeof getDbFromPackage> | null = null;

export function getDb() {
  if (!dbInstance) {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL environment variable is required");
    }
    dbInstance = getDbFromPackage(process.env.DATABASE_URL, {
      max: 10,
      idle_timeout: 20,
      connect_timeout: 10,
    });
  }
  return dbInstance;
}
