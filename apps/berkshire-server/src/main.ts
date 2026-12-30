import { createRuntime } from "dsh-runtime";
import { parseServerConfig } from "./config/server-config.ts";
import { PrismaExecutionStore } from "./execution/prisma-store.ts";
import {
  BerkshireServerShutdownError,
  closeBerkshireServer,
  startBerkshireServer,
} from "./lifecycle/server.ts";

async function main(): Promise<void> {
  const config = parseServerConfig(process.env);
  const runtime = createRuntime(config.runtime);
  const store = new PrismaExecutionStore(config.databaseUrl);
  let server: ReturnType<typeof startBerkshireServer> | undefined;

  try {
    server = startBerkshireServer({ runtime, store, config });
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
  } finally {
    await closeBerkshireServer(server, { runtime, store });
  }
}

try {
  await main();
} catch (error) {
  // no-excuse-ok: catch
  if (error instanceof BerkshireServerShutdownError) {
    process.stderr.write(
      `Berkshire Server ${error.code} for: ${error.failedResources.join(", ")}.\n`,
    );
  } else {
    process.stderr.write("Berkshire Server stopped after a startup or shutdown error.\n");
  }
  process.exitCode = 1;
}
