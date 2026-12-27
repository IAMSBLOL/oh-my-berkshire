import * as z from "zod";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRuntime, RuntimeError } from "./index.ts";

const smokeEnvironmentSchema = z.object({
  OPENAI_BASE_URL: z.url(),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().min(1),
  OPENAI_API_PROTOCOL: z.string().min(1),
  BERKSHIRE_DSH_PATCH_FILE: z.string().min(1).optional(),
});

const defaultPatchFile = fileURLToPath(
  new URL("../patches/openai-compatible.patch.yml", import.meta.url),
);

function resolvePatchFile(value: string | undefined): string {
  if (value === undefined) {
    return defaultPatchFile;
  }

  return isAbsolute(value) ? value : resolve(process.cwd(), value);
}

async function runSmokeTest(): Promise<void> {
  const parsedEnvironment = smokeEnvironmentSchema.safeParse(process.env);
  if (!parsedEnvironment.success) {
    throw new RuntimeError(
      "initialization",
      "Runtime smoke test requires OPENAI_BASE_URL, OPENAI_API_KEY, OPENAI_MODEL, and OPENAI_API_PROTOCOL in .env",
    );
  }

  const environment = parsedEnvironment.data;
  const runtime = createRuntime({
    model: environment.OPENAI_MODEL,
    provider: "berkshire-openai",
    apiKeyEnv: "OPENAI_API_KEY",
    patchFiles: [resolvePatchFile(environment.BERKSHIRE_DSH_PATCH_FILE)],
    executionTimeoutMs: 120_000,
  });

  try {
    const session = await runtime.createSession();
    let receivedAssistantOutput = false;
    const result = await session.execute(
      { text: "Reply with exactly: RUNTIME_SMOKE_OK" },
      {
        onEvent: (event) => {
          if (event.type === "output") {
            receivedAssistantOutput = true;
          }
        },
      },
    );

    if (result.output.trim() !== "RUNTIME_SMOKE_OK" || !receivedAssistantOutput) {
      throw new RuntimeError(
        "protocol",
        "Runtime smoke test did not observe the expected assistant response",
      );
    }
  } finally {
    await runtime.close();
  }
}

try {
  await runSmokeTest();
  process.stdout.write("Runtime SDK smoke test passed.\n");
} catch (error) {
  const message =
    error instanceof RuntimeError ? `${error.code}: ${error.message}` : "Runtime smoke test failed";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
