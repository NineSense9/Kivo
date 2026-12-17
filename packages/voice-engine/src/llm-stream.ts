import type { LlmApiProtocol } from "@kivo/protocol";

export interface LlmStreamMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmStreamRequest {
  protocol: LlmApiProtocol;
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: LlmStreamMessage[];
  extraHeaders?: Record<string, string>;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export function buildProviderHttpRequest(req: LlmStreamRequest): {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const base = req.baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(req.extraHeaders ?? {}),
  };
  const systemText = req.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const nonSystem = req.messages.filter((m) => m.role !== "system");

  switch (req.protocol) {
    case "openai-chat": {
      if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
      return {
        url: `${base}/chat/completions`,
        headers,
        body: {
          model: req.model,
          messages: req.messages,
          stream: true,
          temperature: req.temperature ?? 0.6,
          max_tokens: req.maxTokens ?? 320,
        },
      };
    }

    case "openai-responses": {
      if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
      return {
        url: `${base}/responses`,
        headers,
        body: {
          model: req.model,
          instructions: systemText || undefined,
          input: nonSystem.map((m) => ({ role: m.role, content: m.content })),
          stream: true,
          max_output_tokens: req.maxTokens ?? 320,
        },
      };
    }

    case "anthropic-messages": {
      if (req.apiKey) headers["x-api-key"] = req.apiKey;
      headers["anthropic-version"] = headers["anthropic-version"] ?? "2023-06-01";
      return {
        url: `${base}/messages`,
        headers,
        body: {
          model: req.model,
          system: systemText || undefined,
          messages: nonSystem.map((m) => ({ role: m.role, content: m.content })),
          stream: true,
          max_tokens: req.maxTokens ?? 320,
        },
      };
    }

    case "gemini-generate": {
      if (req.apiKey) headers["x-goog-api-key"] = req.apiKey;
      const modelPath = req.model.startsWith("models/") ? req.model : `models/${req.model}`;
      return {
        url: `${base}/${modelPath}:streamGenerateContent?alt=sse`,
        headers,
        body: {
          systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
          contents: nonSystem.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: [{ text: m.content }],
          })),
          generationConfig: {
            temperature: req.temperature ?? 0.6,
            maxOutputTokens: req.maxTokens ?? 320,
          },
        },
      };
    }

    case "ollama-native": {
      if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
      return {
        url: `${base}/api/chat`,
        headers,
        body: {
          model: req.model,
          messages: req.messages,
          stream: true,
        },
      };
    }
  }
}

export function extractTokenFromStreamLine(protocol: LlmApiProtocol, rawLine: string): string | null {
  const line = rawLine.trim();
  if (!line) return null;

  if (protocol === "ollama-native") {
    try {
      const parsed = JSON.parse(line) as { message?: { content?: string } };
      return parsed.message?.content ?? null;
    } catch {
      return null;
    }
  }

  if (!line.startsWith("data:")) return null;
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return null;

  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    if (protocol === "openai-chat") {
      const choices = parsed.choices as Array<{ delta?: { content?: string } }> | undefined;
      return choices?.[0]?.delta?.content ?? null;
    }
    if (protocol === "openai-responses") {
      if (parsed.type === "response.output_text.delta" && typeof parsed.delta === "string") {
        return parsed.delta;
      }
      return null;
    }
    if (protocol === "anthropic-messages") {
      if (parsed.type === "content_block_delta") {
        const delta = parsed.delta as { text?: string } | undefined;
        return delta?.text ?? null;
      }
      return null;
    }
    if (protocol === "gemini-generate") {
      const candidates = parsed.candidates as
        | Array<{ content?: { parts?: Array<{ text?: string }> } }>
        | undefined;
      const parts = candidates?.[0]?.content?.parts ?? [];
      const joined = parts.map((p) => p.text ?? "").join("");
      return joined || null;
    }
  } catch {
    return null;
  }
  return null;
}

export async function* streamLlmTokens(req: LlmStreamRequest): AsyncGenerator<string, void, void> {
  const built = buildProviderHttpRequest(req);
  const response = await fetch(built.url, {
    method: "POST",
    headers: built.headers,
    body: JSON.stringify(built.body),
    signal: req.signal,
  });

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => `HTTP ${response.status}`);
    throw new Error(`LLM stream failed (${req.protocol}, HTTP ${response.status}): ${errText.slice(0, 180)}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const token = extractTokenFromStreamLine(req.protocol, line);
      if (token) yield token;
    }
  }

  if (buffer.trim()) {
    const tailToken = extractTokenFromStreamLine(req.protocol, buffer);
    if (tailToken) yield tailToken;
  }
}
