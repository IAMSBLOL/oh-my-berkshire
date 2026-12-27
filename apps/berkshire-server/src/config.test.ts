import { describe, expect, it } from "vitest";
import { parseServerConfig } from "./config.ts";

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
      runtime: {
        model: "test-model",
        provider: "berkshire-openai",
        apiKeyEnv: "OPENAI_API_KEY",
      },
    });
  });

  it("解析端口并将相对 patch 路径解析到仓库根目录", () => {
    const config = parseServerConfig({
      ...validEnvironment,
      PORT: "4312",
      BERKSHIRE_DSH_PATCH_FILE: "apps/dsh-runtime/patches/openai-compatible.patch.yml",
    });

    expect(config.port).toBe(4312);
    expect(config.runtime.patchFiles[0]).toMatch(/apps[\\/]dsh-runtime[\\/]patches/);
  });

  it.each(["", "invalid", "-1", "65536"])("拒绝无效 PORT %s", (port) => {
    expect(() => parseServerConfig({ ...validEnvironment, PORT: port })).toThrow();
  });

  it("缺少模型连接配置时拒绝启动", () => {
    expect(() => parseServerConfig({ PORT: "3000" })).toThrow();
  });
});
