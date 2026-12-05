export const DEEPSEEK_MODEL = "deepseek-v4.1-flash"; // 仅用于缓存版本号；实际模型由百宝箱用途路由决定
export const GATEWAY_CHAT_PATH = "/api/internal/ai/chat";
export const GATEWAY_IMAGE_PATH = "/api/internal/ai/image";

export type ChatMessage = {
  readonly role: "system" | "user";
  readonly content: string;
};

// 经百宝箱 AI 网关：Key、额度、费用由百宝箱统一管理
export function gatewayChatBody(userId: number, messages: readonly ChatMessage[]) {
  return { userId, purpose: "text" as const, messages, responseFormat: "json" as const, maxTokens: 131072, stream: true, extra: { enable_thinking: true, reasoning_effort: "max" as const } };
}
