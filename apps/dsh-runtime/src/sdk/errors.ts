import {
  JsonRpcResponseError,
  RequestTimeoutError,
  SdkProtocolError,
  TransportClosedError,
} from "@deepseek-ai/dsh-sdk-client";
import { RuntimeError } from "../shared/contract.ts";

type RuntimeErrorFallback = "initialization" | "execution" | "transport" | "protocol";

function sanitizeMessage(error: unknown, apiKeyEnv: string | undefined): string {
  const message = error instanceof Error ? error.message : "Unknown Harness failure";
  const secret = apiKeyEnv === undefined ? undefined : process.env[apiKeyEnv];
  return secret === undefined || secret.length === 0
    ? message
    : message.replaceAll(secret, "[redacted]");
}

function knownSdkError(
  error: unknown,
):
  | JsonRpcResponseError
  | RequestTimeoutError
  | SdkProtocolError
  | TransportClosedError
  | undefined {
  if (
    error instanceof JsonRpcResponseError ||
    error instanceof RequestTimeoutError ||
    error instanceof SdkProtocolError ||
    error instanceof TransportClosedError
  ) {
    return error;
  }

  if (error instanceof AggregateError) {
    for (const nestedError of error.errors) {
      const sdkError = knownSdkError(nestedError);
      if (sdkError !== undefined) {
        return sdkError;
      }
    }
  }

  return undefined;
}

export function toRuntimeError(
  fallback: RuntimeErrorFallback,
  error: unknown,
  apiKeyEnv: string | undefined,
): RuntimeError {
  if (error instanceof RuntimeError) {
    const message = sanitizeMessage(error, apiKeyEnv);
    return message === error.message ? error : new RuntimeError(error.code, message);
  }

  const sdkError = knownSdkError(error);
  const code =
    sdkError instanceof RequestTimeoutError
      ? "timeout"
      : sdkError instanceof SdkProtocolError || sdkError instanceof JsonRpcResponseError
        ? "protocol"
        : sdkError instanceof TransportClosedError
          ? "transport"
          : fallback;

  return new RuntimeError(code, sanitizeMessage(error, apiKeyEnv));
}
