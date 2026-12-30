import { closeSync, existsSync, openSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "prisma/config";
import { databaseUrlSchema } from "./src/config/server-config.ts";

const environment = new URL("../../.env", import.meta.url);
if (existsSync(environment)) loadEnvFile(environment);

const url = databaseUrlSchema.parse(process.env.DATABASE_URL);
// Windows 上迁移引擎需要目标文件已存在。生成 Client 时不触碰数据库。
if (
  process.argv.includes("migrate") &&
  (process.argv.includes("deploy") || process.argv.includes("dev"))
) {
  closeSync(openSync(url.slice("file:".length), "a"));
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url },
});
