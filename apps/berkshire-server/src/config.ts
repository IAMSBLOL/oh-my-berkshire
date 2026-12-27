import { existsSync } from "node:fs";
import { z } from "zod";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const defaultPatchFile = resolve(
  repositoryRoot,
  "apps/dsh-runtime/patches/openai-compatible.patch.yml",
);
const defaultDshHome = resolve(repositoryRoot, ".dsh-data");

export const databaseUrlSchema = z
  .string()
  .regex(/^file:(?!:memory:$)(?=.*\S)[^?#\0]+$/)
  .default("file:./apps/berkshire-server/berkshire.db")
  .transform((url) => "file:" + resolve(repositoryRoot, url.slice(5)).replaceAll("\\", "/"));

const serverConfigSchema = z.object({
  PORT: z
    .string()
    .regex(/^\d+$/)
    .default("3000")
    .transform(Number)
    .pipe(z.number().int().min(0).max(65535)),
  DATABASE_URL: databaseUrlSchema,
  OPENAI_BASE_URL: z.url(),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().min(1),
  OPENAI_API_PROTOCOL: z.string().min(1),
  BERKSHIRE_DSH_PATCH_FILE: z.string().min(1).optional(),
  BERKSHIRE_DSH_HOME: z.string().min(1).optional(),
});

export interface ServerConfig {
  readonly port: number;
  readonly databaseUrl: string;
  readonly runtime: {
    readonly model: string;
    readonly provider: "berkshire-openai";
    readonly apiKeyEnv: "OPENAI_API_KEY";
    readonly patchFiles: readonly [string];
    readonly dshHome: string;
  };
}

function resolvePatchFile(value: string | undefined): string {
  if (value === undefined || isAbsolute(value)) {
    return value === undefined ? defaultPatchFile : value;
  }

  const repositoryRelative = resolve(repositoryRoot, value);
  if (existsSync(repositoryRelative)) return repositoryRelative;
  return resolve(repositoryRoot, "apps/dsh-runtime", value);
}

export function parseServerConfig(input: unknown): ServerConfig {
  const parsed = serverConfigSchema.parse(input);
  return {
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    runtime: {
      model: parsed.OPENAI_MODEL,
      provider: "berkshire-openai",
      apiKeyEnv: "OPENAI_API_KEY",
      patchFiles: [resolvePatchFile(parsed.BERKSHIRE_DSH_PATCH_FILE)],
      dshHome: resolve(repositoryRoot, parsed.BERKSHIRE_DSH_HOME ?? defaultDshHome),
    },
  };
}
