/**
 * Named Nodecode Cyber v1 provider.
 *
 * Nodecode exposes an OpenAI-compatible Chat Completions endpoint at
 * `https://api.nodecode.ai/v1` with Bearer authentication (`sk-nc-...`).
 * Operated by Foresight Labs (based in the Netherlands, EU) with memory-only
 * zero data retention. This adapter only forwards the gateway's
 * already-sanitized prompts.
 */

import { BaseProvider } from './base.js';
import { normalizeOrigin } from './orcarouter.js';
import type { LLMResponse, ProviderName, SanitizedLLMRequest } from '../types.js';

export const NODECODE_PROVIDER_ID = 'nodecode' as const;
export const NODECODE_DISPLAY_NAME = 'Nodecode Cyber v1';
export const NODECODE_DOCS_URL = 'https://nodecode.ai/docs/cyber';
export const NODECODE_KEYS_URL = 'https://nodecode.ai/account/keys';
export const NODECODE_API_BASE_URL = 'https://api.nodecode.ai/v1';
export const NODECODE_DEFAULT_MODEL = 'nodecode-cyber-v1';
export const NODECODE_KEY_PREFIX = 'sk-nc-';

/**
 * Resolve the Nodecode API origin. Explicit NODECODE_BASE_URL overrides the
 * public default. Remote plaintext HTTP origins and URLs with userinfo are
 * rejected; HTTP is only allowed for loopback development.
 */
export function nodecodeApiBase(env: NodeJS.ProcessEnv = process.env): string {
  return normalizeOrigin(env.NODECODE_BASE_URL || NODECODE_API_BASE_URL, 'Nodecode API');
}

/** Mask an API key for status surfaces. Never returns the full secret. */
export function maskNodecodeKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return '****';
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

interface OpenAIChatResponse {
  choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string };
}

export class NodecodeProvider extends BaseProvider {
  readonly name: ProviderName = NODECODE_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly explicitApiKey?: string;

  constructor(opts: { baseUrl?: string; apiKey?: string } = {}) {
    super();
    this.baseUrl = opts.baseUrl
      ? normalizeOrigin(opts.baseUrl, 'Nodecode API')
      : nodecodeApiBase();
    this.explicitApiKey = opts.apiKey;
  }

  private resolveApiKey(): string | undefined {
    const raw =
      this.explicitApiKey !== undefined ? this.explicitApiKey : process.env.NODECODE_API_KEY;
    const trimmed = raw?.trim();
    return trimmed ? trimmed : undefined;
  }

  isConfigured(): boolean {
    return Boolean(this.resolveApiKey());
  }

  async generate(req: SanitizedLLMRequest, signal?: AbortSignal): Promise<LLMResponse> {
    this.assertSanitized(req);
    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      return {
        provider: this.name,
        modelAlias: req.modelAlias,
        model: req.resolvedModel,
        outputText: '',
        latencyMs: 0,
        error: {
          code: 'NOT_CONFIGURED',
          message: 'NODECODE_API_KEY is not set',
          retryable: false,
        },
      };
    }

    const body: Record<string, unknown> = {
      model: req.resolvedModel,
      max_tokens: req.effectiveMaxOutputTokens,
      temperature: req.temperature ?? 0.2,
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
    };
    if (req.requireJson) {
      body.response_format = { type: 'json_object' };
    }

    try {
      const { status, data, latencyMs } = await this.fetchJSON(
        `${this.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          timeoutMs: req.effectiveTimeoutMs,
          signal,
        },
      );
      const parsed = data as OpenAIChatResponse;
      if (status >= 400) {
        return {
          provider: this.name,
          modelAlias: req.modelAlias,
          model: req.resolvedModel,
          outputText: '',
          latencyMs,
          error: {
            code: parsed.error?.code || `HTTP_${status}`,
            message:
              status === 401
                ? 'Nodecode rejected the configured API key. Check NODECODE_API_KEY.'
                : parsed.error?.message || `Nodecode returned status ${status}`,
            retryable: status === 429 || status >= 500,
          },
        };
      }
      return {
        provider: this.name,
        modelAlias: req.modelAlias,
        model: req.resolvedModel,
        outputText: parsed.choices?.[0]?.message?.content ?? '',
        inputTokens: parsed.usage?.prompt_tokens,
        outputTokens: parsed.usage?.completion_tokens,
        latencyMs,
        finishReason: parsed.choices?.[0]?.finish_reason,
      };
    } catch (e) {
      return {
        provider: this.name,
        modelAlias: req.modelAlias,
        model: req.resolvedModel,
        outputText: '',
        latencyMs: 0,
        error: this.normalizeFetchError(e),
      };
    }
  }
}
