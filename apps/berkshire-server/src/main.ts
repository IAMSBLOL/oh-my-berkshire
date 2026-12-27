import { createRuntime } from "dsh-runtime";
import { parseServerConfig } from "./config.ts";
import { startBerkshireServer } from "./server.ts";

async function main(): Promise<void> {
  const config = parseServerConfig(process.env);
  const runtime = createRuntime(config.runtime);

  try {
    const server = startBerkshireServer({ runtime, config });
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
    await runtime.close();
  }
}

try {
  await main();
} catch (error) {
  // no-excuse-ok: catch
  process.stderr.write("Berkshire Server stopped after a startup or shutdown error.\n");
  if (error instanceof Error) {
    process.stderr.write(`${error.name}: ${error.message}\n`);
  }
  process.exitCode = 1;
}
