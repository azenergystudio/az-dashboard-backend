import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isIP } from 'node:net';

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export type ToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type ToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

/**
 * Talks to a self-hosted model server through the OpenAI-compatible
 * /v1/chat/completions API (Ollama, vLLM, llama.cpp server, LM Studio).
 *
 *   AI_BASE_URL   e.g. http://10.0.2.4:11434/v1  (Ollama) — not set = AI off
 *   AI_MODEL      e.g. qwen3:14b
 *   AI_API_KEY    optional bearer token for the model server
 *   AI_TIMEOUT_MS default 120000
 *   AI_REASONING_EFFORT optional: low | medium | high (thinking models such as
 *                 gpt-oss / qwen3; lower = faster answers). Not sent when empty.
 *   AI_THINKING   on | off. "off" asks Qwen3 models to answer without a long
 *                 hidden reasoning step (much faster on CPU-only machines).
 *
 * Data must not leave the client's network, so the base URL has to be a
 * private address (localhost, 10.x, 172.16–31.x, 192.168.x, *.internal,
 * *.local, *.lan) unless AI_ALLOW_PUBLIC_ENDPOINT=true is set on purpose.
 */
@Injectable()
export class LlmClient {
  private readonly logger = new Logger(LlmClient.name);

  constructor(private readonly config: ConfigService) {}

  private get baseUrl() {
    return (this.config.get<string>('AI_BASE_URL') ?? '')
      .trim()
      .replace(/\/+$/, '');
  }

  get model() {
    return this.config.get<string>('AI_MODEL') ?? 'qwen3:8b';
  }

  /** Why the model cannot be used, or null when it can. */
  get problem(): string | null {
    if (!this.baseUrl)
      return 'No AI model server is configured (AI_BASE_URL is not set). Diagnosis still runs with the built-in rules.';
    let url: URL;
    try {
      url = new URL(this.baseUrl);
    } catch {
      return 'AI_BASE_URL is not a valid URL.';
    }
    if (this.config.get<string>('AI_ALLOW_PUBLIC_ENDPOINT') === 'true')
      return null;
    if (!isPrivateHost(url.hostname)) {
      return `AI_BASE_URL points to a public address (${url.hostname}). Only a model server on the private network is allowed, so building data never leaves it.`;
    }
    return null;
  }

  get enabled() {
    return this.problem === null;
  }

  status() {
    let host: string | null = null;
    try {
      host = this.baseUrl ? new URL(this.baseUrl).host : null;
    } catch {
      host = null;
    }
    return {
      enabled: this.enabled,
      model: this.enabled ? this.model : null,
      host,
      reason: this.problem,
    };
  }

  async complete(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
  ): Promise<{ content: string | null; toolCalls: ToolCall[] }> {
    const problem = this.problem;
    if (problem) throw new ServiceUnavailableException(problem);

    const timeout = Number(this.config.get<string>('AI_TIMEOUT_MS') ?? 120000);
    const apiKey = this.config.get<string>('AI_API_KEY');
    const thinkingOff =
      (this.config.get<string>('AI_THINKING') ?? '').trim().toLowerCase() ===
        'off' &&
      /qwen3/i.test(this.model) &&
      !/instruct/i.test(this.model);
    const first = messages[0];
    if (
      thinkingOff &&
      first?.role === 'system' &&
      !first.content.includes('/no_think')
    ) {
      messages = [
        { role: 'system', content: `${first.content}\n/no_think` },
        ...messages.slice(1),
      ];
    }
    const effort = (
      this.config.get<string>('AI_REASONING_EFFORT') ?? ''
    ).trim();
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature: 0.2,
          stream: false,
          ...(effort ? { reasoning_effort: effort } : {}),
          ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
        }),
        signal: AbortSignal.timeout(
          Number.isFinite(timeout) ? timeout : 120000,
        ),
      });
    } catch (error) {
      this.logger.warn(`Model server unreachable: ${(error as Error).message}`);
      throw new ServiceUnavailableException(
        'The AI model server did not respond. Check that it is running and reachable from the backend.',
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      this.logger.warn(
        `Model server error ${response.status}: ${text.slice(0, 300)}`,
      );
      throw new ServiceUnavailableException(
        `The AI model server returned an error (${response.status}).`,
      );
    }
    const data = (await response.json()) as {
      choices?: {
        message?: { content?: string | null; tool_calls?: ToolCall[] };
      }[];
    };
    const message = data.choices?.[0]?.message;
    return {
      content: stripThinking(message?.content ?? null),
      toolCalls: message?.tool_calls ?? [],
    };
  }
}

/** Reasoning models (Qwen3, DeepSeek-R1) may include <think>…</think>; users only see the answer. */
function stripThinking(content: string | null) {
  return content
    ? content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
    : content;
}

function isPrivateHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host.endsWith('.lan')
  )
    return true;
  // Single-label names (e.g. "ollama" in Docker / a private DNS zone) resolve inside the network.
  if (!host.includes('.') && !isIP(host)) return true;
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (isIP(host) === 6)
    return host === '::1' || host.startsWith('fc') || host.startsWith('fd');
  return false;
}
