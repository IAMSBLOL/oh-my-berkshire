import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime, RuntimeError, type RuntimeErrorCode } from "dsh-runtime";
import { z } from "zod";
import { parseServerConfig } from "../config/server-config.ts";
import { PrismaExecutionStore } from "../execution/prisma-store.ts";
import { StoreError } from "../execution/store.ts";
import {
  BerkshireServerShutdownError,
  closeBerkshireServer,
  startBerkshireServer,
} from "../lifecycle/server.ts";

const smokeResponseSchema = z.object({
  executionId: z.uuid(),
  sessionId: z.uuid(),
  runtimeSessionId: z.string().min(1),
  status: z.literal("completed"),
  output: z.string().min(1),
});
const failureResponseSchema = z.object({ error: z.object({ code: z.string() }) });
const httpFailureCodes: Readonly<Record<string, RuntimeErrorCode>> = {
  runtime_unavailable: "initialization",
  execution_timeout: "timeout",
  runtime_failure: "execution",
  persistence_failure: "protocol",
};

let smokePhase = "configuration";
let smokeHttpStatus = 0;
let smokeBodyKeys = "";

function migrateDatabase(databaseUrl: string): void {
  const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  try {
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: new URL("../../", import.meta.url),
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: "pipe",
    });
  } catch {
    throw new StoreError(new Error("Server smoke database migration failed"));
  }
}

async function assertRuntimeClosed(runtime: ReturnType<typeof createRuntime>): Promise<void> {
  try {
    runtime.session();
  } catch (error) {
    if (error instanceof RuntimeError && error.code === "closed") return;
    throw error;
  }
  throw new RuntimeError("protocol", "Server smoke test could create a session after shutdown");
}

async function postExecution(
  port: number,
  text: string,
  sessionId?: string,
): Promise<z.infer<typeof smokeResponseSchema>> {
  smokePhase = sessionId === undefined ? "HTTP execution" : "HTTP follow-up execution";
  const request = await fetch(`http://127.0.0.1:${port}/executions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, sessionId }),
  });
  smokePhase = "HTTP response validation";
  smokeHttpStatus = request.status;
  const rawResponse: unknown = await request.json();
  smokeBodyKeys =
    rawResponse !== null && typeof rawResponse === "object"
      ? Object.keys(rawResponse).sort().join(",")
      : typeof rawResponse;
  if (request.status !== 200) {
    const failure = failureResponseSchema.safeParse(rawResponse);
    const failureCode = failure.success
      ? (httpFailureCodes[failure.data.error.code] ?? "protocol")
      : "protocol";
    throw new RuntimeError(failureCode, "Server smoke test returned a non-success response");
  }
  return smokeResponseSchema.parse(rawResponse);
}

async function runSmokeTest(): Promise<void> {
  const config = parseServerConfig(process.env);
  smokePhase = "database migration";
  const directory = mkdtempSync(join(tmpdir(), "berkshire-server-smoke-"));
  const databaseUrl = "file:" + join(directory, "smoke.db");
  migrateDatabase(databaseUrl);

  const runtime = createRuntime(config.runtime);
  const store = new PrismaExecutionStore(databaseUrl);
  const events = { output: 0, completed: 0 };
  const serverConfig = { ...config, databaseUrl };
  let server: ReturnType<typeof startBerkshireServer> | undefined;
  let smokeCompleted = false;

  try {
    smokePhase = "server startup";
    server = startBerkshireServer({
      runtime,
      store,
      config: serverConfig,
      onRuntimeEvent: (event) => {
        if (event.type === "output") events.output += 1;
        if (event.type === "completed") events.completed += 1;
      },
    });
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new RuntimeError("protocol", "Server smoke test could not determine the HTTP port");
    }

    const response = await postExecution(
      address.port,
      "Reply with exactly: BERKSHIRE_SERVER_SMOKE_OK",
    );
    if (response.output.trim().length === 0) {
      throw new RuntimeError(
        "protocol",
        "Server smoke test returned an unexpected execution result",
      );
    }
    if (events.output < 1 || events.completed < 1) {
      throw new RuntimeError("protocol", "Server smoke test did not process Runtime events");
    }

    smokePhase = "persisted result query";
    const query = await fetch(
      `http://127.0.0.1:${address.port}/executions/${response.executionId}`,
    );
    smokePhase = "persisted result validation";
    const persisted = smokeResponseSchema.parse(await query.json());
    if (
      query.status !== 200 ||
      persisted.executionId !== response.executionId ||
      persisted.sessionId !== response.sessionId ||
      persisted.runtimeSessionId !== response.runtimeSessionId ||
      persisted.status !== "completed" ||
      persisted.output.trim().length === 0
    ) {
      throw new RuntimeError("protocol", "Server smoke test could not query the persisted result");
    }

    const followUp = await postExecution(
      address.port,
      "Reply with exactly: BERKSHIRE_SERVER_SMOKE_OK",
      response.sessionId,
    );
    if (
      followUp.executionId === response.executionId ||
      followUp.sessionId !== response.sessionId ||
      followUp.runtimeSessionId !== response.runtimeSessionId ||
      followUp.output.trim().length === 0 ||
      events.output < 2 ||
      events.completed < 2
    ) {
      throw new RuntimeError("protocol", "Server smoke test could not continue the session");
    }
    smokeCompleted = true;
  } finally {
    try {
      if (server !== undefined) {
        await closeBerkshireServer(server, { runtime, store });
      } else {
        await runtime.close();
        await store.close();
      }
      if (smokeCompleted) {
        smokePhase = "shutdown verification";
        await assertRuntimeClosed(runtime);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

try {
  await runSmokeTest();
  process.stdout.write("Berkshire Server integration smoke test passed.\n");
} catch (error) {
  const category =
    error instanceof RuntimeError
      ? error.code
      : error instanceof BerkshireServerShutdownError
        ? error.code
        : error instanceof StoreError
          ? "persistence"
          : "unexpected";
  const errorType = error instanceof Error ? error.name : typeof error;
  process.stderr.write(
    `Berkshire Server integration smoke test failed (${category}; ${errorType}; ${smokePhase}; HTTP ${smokeHttpStatus}; keys ${smokeBodyKeys}).\n`,
  );
  process.exitCode = 1;
}
