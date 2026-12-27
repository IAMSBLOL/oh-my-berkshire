import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createSdkRuntimeHarness } from "./sdk-harness.ts";

describe("DeepSeek Harness SDK provider profile", () => {
  it("registers a runtime provider in the real SDK profile without making a model request", async () => {
    const dshHome = mkdtempSync(join(tmpdir(), "dsh-runtime-sdk-profile-test-"));
    const previousEnvironment = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      OPENAI_API_PROTOCOL: process.env.OPENAI_API_PROTOCOL,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
      OPENAI_MODEL: process.env.OPENAI_MODEL,
    };
    process.env.OPENAI_API_KEY = "profile-test-key";
    process.env.OPENAI_API_PROTOCOL = "openai-completions";
    process.env.OPENAI_BASE_URL = "https://example.invalid/v1";
    process.env.OPENAI_MODEL = "runtime-route-probe-model";
    try {
      const harness = createSdkRuntimeHarness({
        model: "runtime-route-probe-model",
        provider: "berkshire-openai",
        apiKeyEnv: "OPENAI_API_KEY",
        patchFiles: [
          fileURLToPath(new URL("../patches/openai-compatible.patch.yml", import.meta.url)),
        ],
        dshHome,
      });
      try {
        const session = await harness.createSession();

        expect(session.id.value).not.toBe("");
      } finally {
        await harness.close();
      }
    } finally {
      rmSync(dshHome, { recursive: true, force: true });
      for (const [name, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });
});
