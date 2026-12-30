import type { HarnessNotification } from "@deepseek-ai/dsh-sdk-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function assistantText(notification: HarnessNotification): string | undefined {
  if (notification.method !== "session.event") {
    return undefined;
  }

  const event = notification.params["event"];
  if (!isRecord(event) || event["type"] !== "assistant/message") {
    return undefined;
  }

  const data = event["data"];
  if (!isRecord(data)) {
    return undefined;
  }

  const message = data["message"];
  if (!isRecord(message) || !Array.isArray(message["content"])) {
    return undefined;
  }

  const textParts = message["content"].flatMap((block: unknown) =>
    isRecord(block) && block["type"] === "text" && typeof block["text"] === "string"
      ? [block["text"]]
      : [],
  );
  return textParts.length === 0 ? undefined : textParts.join("");
}
