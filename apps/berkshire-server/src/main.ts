import { createRuntime } from "dsh-runtime";
import { parseServerConfig } from "./config.ts";
import { startBerkshireServer } from "./server.ts";
import { PrismaExecutionStore } from "./store.ts";

async function main(): Promise<void> {
  const config = parseServerConfig(process.env);
  const runtime = createRuntime(config.runtime);
  const store = new PrismaExecutionStore(config.databaseUrl);

  try {
    const server = startBerkshireServer({ runtime, store, config });
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  } finally {
    await Promise.all([runtime.close(), store.close()]);
  }
}

try {
  await main();
} catch {
  // no-excuse-ok: catch
  process.stderr.write("Berkshire Server stopped after a startup or shutdown error.\n");
  process.exitCode = 1;
}
