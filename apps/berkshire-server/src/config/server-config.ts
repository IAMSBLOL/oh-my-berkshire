/**
 * Berkshire Server 的运行配置：解析并校验启动所需的环境变量，产出强类型的 ServerConfig。
 *
 * 本模块负责端口、SQLite 数据库地址和模型连接必填项的校验，并把数据库与 Harness 数据目录的相对路径
 * 统一解析到仓库根目录；patch 相对路径优先按仓库根目录解析，仅在仓库根下存在时采用，否则按 `apps/dsh-runtime` 包目录解析。
 * 这样默认资源和显式配置不随进程工作目录变化，也能兼容包内相对路径的写法。
 * 本模块不负责加载 `.env`、创建 Runtime 或数据库连接，也不负责决定模型提供方的具体实现；
 * 这些分别由进程入口、`dsh-runtime` 和执行存储完成。数据库地址 schema 同时会被 Prisma 配置复用。
 */
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// 以本文件所在位置反推仓库根目录，不依赖进程的当前工作目录；从 apps/berkshire-server/src/config 上溯四级。
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));
// 默认使用 dsh-runtime 包自带的 OpenAI 兼容提供方 patch，未显式配置时也能启动模型运行时。
const defaultPatchFile = resolve(
  repositoryRoot,
  "apps/dsh-runtime/patches/openai-compatible.patch.yml",
);
// Harness 运行数据默认落在仓库根目录，避免从不同工作目录启动时生成多份本地状态。
const defaultDshHome = resolve(repositoryRoot, ".dsh-data");

/**
 * 校验并规范化 SQLite 数据库地址的 Zod schema，同时供服务启动和 Prisma 配置使用。
 *
 * 只接受 `file:` 开头且指向非内存本地文件的地址：拒绝 `file::memory:`、纯空白路径、查询串、片段和空字符，
 * 因为内存库在进程退出后丢失，而额外 URL 语法会改变实际打开的数据库或破坏路径解析。
 * 省略时使用相对仓库根目录的默认文件；解析结果会把 `file:` 后的路径按仓库根目录解析为绝对路径，
 * 并统一使用 `/` 分隔，消除启动目录与操作系统路径分隔符差异。
 * 由于 Prisma 配置复用同一个 schema，迁移和服务始终连接同一个数据库文件。
 */
export const databaseUrlSchema = z
  .string()
  // 拒绝内存库、纯空白路径、查询串、片段和空字符，只保留可持久化的本地文件路径。
  .regex(/^file:(?!:memory:$)(?=.*\S)[^?#\0]+$/)
  .default("file:./apps/berkshire-server/berkshire.db")
  // `file:` 后的相对路径固定按仓库根目录解析；反斜杠换成 `/`，避免 Windows 路径在 file: URL 中需要转义。
  .transform((url) => "file:" + resolve(repositoryRoot, url.slice(5)).replaceAll("\\", "/"));

/**
 * 环境变量到内部字段的校验规则。
 * 缺少模型连接配置、端口越界或数据库地址非法时都在启动阶段直接失败，避免服务带着不完整配置开始监听。
 */
const serverConfigSchema = z.object({
  // 先限制为纯数字字符串再转数字，避免 Number() 接受空串、带空白或科学计数法；显式 0 合法，表示由系统分配临时端口。
  PORT: z
    .string()
    .regex(/^\d+$/)
    .default("3000")
    .transform(Number)
    .pipe(z.number().int().min(0).max(65535)),
  // 与 Prisma 配置共用同一个 schema，迁移和运行时必须指向同一个数据库文件。
  DATABASE_URL: databaseUrlSchema,
  // 必填的模型服务地址，仅做 URL 格式校验；Runtime 加载默认 patch 时会从进程环境读取同名变量。
  OPENAI_BASE_URL: z.url(),
  // 只校验存在且非空，不把密钥复制进返回配置；返回配置只携带环境变量名，避免凭据被日志或快照带出。
  OPENAI_API_KEY: z.string().min(1),
  // 模型标识会映射到 Runtime 配置的 model 字段，是唯一以明文值进入运行配置的模型连接项（密钥只传环境变量名，提供方固定）。
  OPENAI_MODEL: z.string().min(1),
  // 与 OPENAI_BASE_URL 一样由 patch 在 Runtime 内读取，但 Server 仍要求显式非空，缺失时在启动阶段立即报错。
  OPENAI_API_PROTOCOL: z.string().min(1),
  // 可选的自定义 patch 文件路径；相对路径的解析顺序见 resolvePatchFile。
  BERKSHIRE_DSH_PATCH_FILE: z.string().min(1).optional(),
  // 可选的 Harness 数据目录；相对路径按仓库根目录解析，默认使用仓库根的 .dsh-data。
  BERKSHIRE_DSH_HOME: z.string().min(1).optional(),
});

/**
 * 解析并规范化后的 Server 运行配置，由 `parseServerConfig` 产出。
 * 对象不包含模型密钥本身，只记录凭据所在的环境变量名，便于在内部传递而不扩散敏感值。
 */
export interface ServerConfig {
  /** HTTP 服务监听端口；`0` 表示由操作系统分配临时端口。 */
  readonly port: number;
  /** 已解析为绝对路径的本地 SQLite 文件 URL，`file:` 后为绝对路径并统一使用 `/` 分隔。 */
  readonly databaseUrl: string;
  /** 传给 `dsh-runtime` 的 Runtime 配置，决定模型、提供方、patch 与 Harness 数据目录。 */
  readonly runtime: {
    /** 使用的模型标识，来自 `OPENAI_MODEL`。 */
    readonly model: string;
    /** 固定为默认 patch 中声明的提供方标识，Server 不开放其他提供方选择；自定义 patch 仍须声明同名 provider。 */
    readonly provider: "berkshire-openai";
    /** 凭据所在的环境变量名；这里只保存变量名，不保存密钥本身。 */
    readonly apiKeyEnv: "OPENAI_API_KEY";
    /** 传给 Runtime 的 patch 文件绝对路径列表；当前固定包含且仅包含一个 patch。 */
    readonly patches: readonly [string];
    /** 已解析的 Harness 运行数据目录绝对路径，默认位于仓库根目录的 `.dsh-data`。 */
    readonly dshHome: string;
  };
}

/**
 * 解析 patch 文件路径，兼容相对仓库根目录和相对 `apps/dsh-runtime` 包目录两种写法。
 *
 * 优先级：未设置时使用默认 patch；绝对路径原样使用；相对路径先按仓库根目录解析，文件存在才采用，
 * 否则按 `apps/dsh-runtime` 包目录解析。先检查仓库根路径是否存在，是为了只把真实存在的显式路径当作覆盖，
 * 避免一个不存在的仓库根相对路径遮蔽包内位置；两处都不存在时仍返回包内解析结果，由 Runtime 加载时报告文件缺失。
 *
 * @param value `BERKSHIRE_DSH_PATCH_FILE` 的原始值，未设置时为 `undefined`。
 * @returns 解析后的绝对文件路径；本函数不保证文件存在，存在性由后续 Runtime 加载 patch 时校验。
 */
function resolvePatchFile(value: string | undefined): string {
  // 未配置时使用默认 patch；绝对路径已经明确指向目标，不做仓库根目录拼接。
  if (value === undefined || isAbsolute(value)) {
    return value === undefined ? defaultPatchFile : value;
  }

  // 相对路径有两套约定：优先按仓库根目录解释，只有该路径不存在时才回退到 dsh-runtime 包目录。
  const repositoryRelative = resolve(repositoryRoot, value);
  if (existsSync(repositoryRelative)) return repositoryRelative;
  return resolve(repositoryRoot, "apps/dsh-runtime", value);
}

/**
 * 校验外部配置输入并生成 ServerConfig。
 *
 * 函数不修改输入，也不主动读取 `process.env` 或 `.env` 文件；调用方负责传入环境变量来源。
 * 端口、数据库地址和模型连接项全部通过 Zod 校验，数据库与 Harness 数据目录统一解析到仓库根目录，
 * patch 相对路径按 `resolvePatchFile` 的规则解析（优先仓库根，存在才采用，否则相对 `apps/dsh-runtime` 包目录）。
 *
 * @param input 待校验的配置输入，通常为 `process.env` 或等价的字符串键值对象。
 * @returns 规范化后的 ServerConfig。
 * @throws {ZodError} 缺少必填项或任一项格式非法时由 Zod 抛出，不会返回部分配置，也不会创建运行时资源。
 */
export function parseServerConfig(input: unknown): ServerConfig {
  const parsed = serverConfigSchema.parse(input);
  return {
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    runtime: {
      model: parsed.OPENAI_MODEL,
      provider: "berkshire-openai",
      apiKeyEnv: "OPENAI_API_KEY",
      // Server 当前只接受一个 patch 文件，因此包装为单元素元组；数组形式满足 Runtime 的 patches 配置。
      patches: [resolvePatchFile(parsed.BERKSHIRE_DSH_PATCH_FILE)],
      // resolve 对绝对路径原样保留，对相对路径以仓库根为基准；未配置时使用仓库根下的默认数据目录。
      dshHome: resolve(repositoryRoot, parsed.BERKSHIRE_DSH_HOME ?? defaultDshHome),
    },
  };
}
