import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseServerConfig } from "../src/config/server-config.ts";

const validEnvironment = {
  OPENAI_BASE_URL: "https://relay.example.com/v1",
  OPENAI_API_KEY: "test-key",
  OPENAI_MODEL: "test-model",
  OPENAI_API_PROTOCOL: "openai-completions",
};

describe("Server 运行配置", () => {
  it("没有显式端口时使用默认端口", () => {
    expect(parseServerConfig(validEnvironment)).toMatchObject({
      port: 3000,
      databaseUrl: expect.stringMatching(/\/apps\/berkshire-server\/berkshire\.db$/),
      runtime: {
        model: "test-model",
        provider: "berkshire-openai",
        apiKeyEnv: "OPENAI_API_KEY",
        dshHome: fileURLToPath(new URL("../../../.dsh-data", import.meta.url)),
      },
    });
  });

  it("allows overriding the Harness home with a repository-relative path", () => {
    const config = parseServerConfig({
      ...validEnvironment,
      BERKSHIRE_DSH_HOME: ".local/harness-data",
    });

    expect(config.runtime.dshHome).toBe(
      fileURLToPath(new URL("../../../.local/harness-data", import.meta.url)),
    );
  });

  it("将 SQLite 相对文件名解析到仓库根目录", () => {
    const config = parseServerConfig({ ...validEnvironment, DATABASE_URL: "file:./test.db" });
    const path = fileURLToPath(new URL("../../../test.db", import.meta.url));
    expect(config.databaseUrl).toBe("file:" + path.replaceAll("\\", "/"));
  });

  it.each(["", "file:", "file:   ", "file::memory:", "https://example.com"])(
    "拒绝无法持久化到本地文件的 DATABASE_URL %s",
    (databaseUrl) => {
      expect(() => parseServerConfig({ ...validEnvironment, DATABASE_URL: databaseUrl })).toThrow();
    },
  );

  it("解析端口并将相对 patch 路径解析到仓库根目录", () => {
    const config = parseServerConfig({
      ...validEnvironment,
      PORT: "4312",
      BERKSHIRE_DSH_PATCH_FILE: "apps/dsh-runtime/patches/openai-compatible.patch.yml",
    });

    expect(config.port).toBe(4312);
    expect(config.runtime.patches[0]).toMatch(/apps[\\/]dsh-runtime[\\/]patches/);
  });

  it("支持以 Runtime 包目录为基准的 patch 路径", () => {
    const config = parseServerConfig({
      ...validEnvironment,
      BERKSHIRE_DSH_PATCH_FILE: "patches/openai-compatible.patch.yml",
    });

    expect(config.runtime.patches[0]).toMatch(
      /apps[\\/]dsh-runtime[\\/]patches[\\/]openai-compatible\.patch\.yml$/,
    );
  });

  it.each(["", "invalid", "-1", "65536"])("拒绝无效 PORT %s", (port) => {
    expect(() => parseServerConfig({ ...validEnvironment, PORT: port })).toThrow();
  });

  it("缺少模型连接配置时拒绝启动", () => {
    expect(() => parseServerConfig({ PORT: "3000" })).toThrow();
  });
});
