import { z } from "zod";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const defaultPatchFile = resolve(
  repositoryRoot,
  "apps/dsh-runtime/patches/openai-compatible.patch.yml",
);

const serverConfigSchema = z.object({
  PORT: z
    .string()
    .regex(/^\d+$/)
    .default("3000")
    .transform(Number)
    .pipe(z.number().int().min(0).max(65535)),
  OPENAI_BASE_URL: z.url(),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().min(1),
  OPENAI_API_PROTOCOL: z.string().min(1),
  BERKSHIRE_DSH_PATCH_FILE: z.string().min(1).optional(),
});

export interface ServerConfig {
  readonly port: number;
  readonly runtime: {
    readonly model: string;
    readonly provider: "berkshire-openai";
    readonly apiKeyEnv: "OPENAI_API_KEY";
    readonly patchFiles: readonly [string];
  };
}

export function parseServerConfig(input: unknown): ServerConfig {
  const parsed = serverConfigSchema.parse(input);
  const patchFile = parsed.BERKSHIRE_DSH_PATCH_FILE;
  return {
    port: parsed.PORT,
    runtime: {
      model: parsed.OPENAI_MODEL,
      provider: "berkshire-openai",
      apiKeyEnv: "OPENAI_API_KEY",
      patchFiles: [patchFile === undefined ? defaultPatchFile : resolve(repositoryRoot, patchFile)],
    },
  };
}
