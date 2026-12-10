import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NODECODE_API_BASE_URL,
  NODECODE_DEFAULT_MODEL,
  NodecodeProvider,
  maskNodecodeKey,
  nodecodeApiBase,
} from './nodecode.js';
import type { SanitizedLLMRequest } from '../types.js';

function req(overrides: Partial<SanitizedLLMRequest> = {}): SanitizedLLMRequest {
  return {
    useCase: 'signal_summary',
    projectId: 'p1',
    scanId: 's1',
    packageTier: 'free_hunter',
    systemPrompt: 'system',
    userPrompt: 'user',
    sanitized: true,
    modelAlias: 'low_reasoning_model',
    resolvedProvider: 'nodecode',
    resolvedModel: NODECODE_DEFAULT_MODEL,
    effectiveMaxOutputTokens: 256,
    effectiveTimeoutMs: 5_000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const FAKE_KEY = 'sk-nc-test-000000000000000000000000';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete process.env.NODECODE_API_KEY;
  delete process.env.NODECODE_BASE_URL;
  delete process.env.LLM_LOW_REASONING_PROVIDER;
  delete process.env.LLM_LOW_REASONING_MODEL;
  delete process.env.LLM_HIGH_REASONING_PROVIDER;
  delete process.env.LLM_HIGH_REASONING_MODEL;
  vi.resetModules();
});

describe('NodecodeProvider', () => {
  it('routes inference to the Nodecode API origin with Bearer auth and optional JSON mode', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonResponse({
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 5 },
      });
    });

    const provider = new NodecodeProvider({ apiKey: FAKE_KEY });
    expect(provider.isConfigured()).toBe(true);
    const res = await provider.generate(req({ requireJson: true }));

    expect(res.outputText).toBe('{"ok":true}');
    expect(res.provider).toBe('nodecode');
    expect(res.model).toBe(NODECODE_DEFAULT_MODEL);
    expect(res.inputTokens).toBe(12);
    expect(res.outputTokens).toBe(5);
    expect(res.finishReason).toBe('stop');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.nodecode.ai/v1/chat/completions');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${FAKE_KEY}`);
    const payload = JSON.parse(String(calls[0].init?.body));
    expect(payload.model).toBe('nodecode-cyber-v1');
    expect(payload.response_format).toEqual({ type: 'json_object' });
  });

  it('reads NODECODE_API_KEY dynamically when no explicit apiKey option is passed', () => {
    const provider = new NodecodeProvider();
    expect(provider.isConfigured()).toBe(false);
    process.env.NODECODE_API_KEY = FAKE_KEY;
    expect(provider.isConfigured()).toBe(true);
  });

  it('treats 401 as non-retryable and does not leak the key', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse({ error: { message: 'invalid key', code: 'invalid_api_key' } }, 401),
    );
    const res = await new NodecodeProvider({ apiKey: FAKE_KEY }).generate(req());
    expect(res.error?.code).toBe('invalid_api_key');
    expect(res.error?.retryable).toBe(false);
    expect(res.error?.message).not.toContain(FAKE_KEY);
  });

  it('marks 429 and 5xx errors retryable', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse({ error: { message: 'rate limited', code: 'rate_limit_exceeded' } }, 429),
    );
    const r429 = await new NodecodeProvider({ apiKey: FAKE_KEY }).generate(req());
    expect(r429.error?.code).toBe('rate_limit_exceeded');
    expect(r429.error?.retryable).toBe(true);

    vi.stubGlobal('fetch', async () =>
      jsonResponse({ error: { message: 'upstream error' } }, 503),
    );
    const r503 = await new NodecodeProvider({ apiKey: FAKE_KEY }).generate(req());
    expect(r503.error?.code).toBe('HTTP_503');
    expect(r503.error?.retryable).toBe(true);
  });

  it('does not call the network when unconfigured', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const res = await new NodecodeProvider({ apiKey: '   ' }).generate(req());
    expect(res.error?.code).toBe('NOT_CONFIGURED');
    expect(res.error?.retryable).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects unsanitized requests', async () => {
    const provider = new NodecodeProvider({ apiKey: FAKE_KEY });
    await expect(provider.generate(req({ sanitized: false } as never))).rejects.toThrow(
      /non-sanitized/,
    );
  });
});

describe('nodecodeApiBase', () => {
  it('defaults to the public Nodecode API origin', () => {
    expect(nodecodeApiBase({})).toBe(NODECODE_API_BASE_URL);
  });

  it('honours NODECODE_BASE_URL and strips trailing slashes', () => {
    expect(nodecodeApiBase({ NODECODE_BASE_URL: 'https://proxy.example/v1///' })).toBe(
      'https://proxy.example/v1',
    );
    expect(nodecodeApiBase({ NODECODE_BASE_URL: 'http://127.0.0.1:8080/v1' })).toBe(
      'http://127.0.0.1:8080/v1',
    );
  });

  it('rejects remote plaintext HTTP and userinfo URLs', () => {
    expect(() => nodecodeApiBase({ NODECODE_BASE_URL: 'http://api.example/v1' })).toThrow(/HTTPS/);
    expect(() =>
      nodecodeApiBase({ NODECODE_BASE_URL: 'https://user:pass@api.example/v1' }),
    ).toThrow(/userinfo/);
    expect(() => new NodecodeProvider({ baseUrl: 'http://evil.example/v1' })).toThrow(/HTTPS/);
  });
});

describe('maskNodecodeKey', () => {
  it('never returns the full secret', () => {
    const masked = maskNodecodeKey(FAKE_KEY);
    expect(masked).not.toBe(FAKE_KEY);
    expect(masked.startsWith('sk-nc-')).toBe(true);
    expect(masked.length).toBeLessThan(FAKE_KEY.length);
    expect(maskNodecodeKey('')).toBe('');
    expect(maskNodecodeKey('short')).toBe('****');
  });
});

describe('LLMGateway Nodecode routing regression', () => {
  it('routes low and high aliases through nodecode and falls back cleanly', async () => {
    vi.resetModules();
    process.env.LLM_LOW_REASONING_PROVIDER = 'nodecode';
    process.env.LLM_LOW_REASONING_MODEL = NODECODE_DEFAULT_MODEL;
    process.env.LLM_HIGH_REASONING_PROVIDER = 'nodecode';
    process.env.LLM_HIGH_REASONING_MODEL = NODECODE_DEFAULT_MODEL;
    const { ALIAS_ROUTES } = await import('../config.js');
    const { LLMGateway } = await import('../gateway.js');

    expect(ALIAS_ROUTES.low_reasoning_model.primary).toEqual({
      provider: 'nodecode',
      model: 'nodecode-cyber-v1',
    });
    expect(ALIAS_ROUTES.high_reasoning_model.primary).toEqual({
      provider: 'nodecode',
      model: 'nodecode-cyber-v1',
    });

    vi.stubGlobal('fetch', async () =>
      jsonResponse({
        choices: [{ message: { content: 'cyber-ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4 },
      }),
    );

    const gw = new LLMGateway({
      providers: {
        nodecode: new NodecodeProvider({ apiKey: FAKE_KEY }),
      },
    });
    const res = await gw.generate({
      useCase: 'signal_summary',
      projectId: 'p1',
      scanId: 's1',
      packageTier: 'free_hunter',
      systemPrompt: 'sys',
      userPrompt: 'summarize',
    });
    expect(res.provider).toBe('nodecode');
    expect(res.model).toBe('nodecode-cyber-v1');
    expect(res.outputText).toBe('cyber-ok');
  });
});
