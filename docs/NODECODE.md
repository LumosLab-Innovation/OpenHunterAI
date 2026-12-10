# Nodecode Cyber v1

OpenHunterAI includes a named **Nodecode Cyber v1** provider (`nodecode`) in
`shared/llm-gateway-core`. It targets Nodecode's OpenAI-compatible Chat
Completions endpoint for authorized, scoped security testing and remediation
reasoning.

- Documentation: <https://nodecode.ai/docs/cyber>
- API keys: <https://nodecode.ai/account/keys>
- Inference API: `https://api.nodecode.ai/v1`
- Model ID: `nodecode-cyber-v1` (1,048,576 context / 131,072 max output)
- Key prefix: `sk-nc-`

Using Nodecode does not alter OpenHunterAI's own verification, domain scope,
prompt sanitization, budget, or approval guardrails.

## Local setup

Add your key and route configuration to the private `.env.local`:

```bash
NODECODE_API_KEY=sk-nc-...
LLM_LOW_REASONING_PROVIDER=nodecode
LLM_LOW_REASONING_MODEL=nodecode-cyber-v1
LLM_HIGH_REASONING_PROVIDER=nodecode
LLM_HIGH_REASONING_MODEL=nodecode-cyber-v1
```

Then recreate the local stack so `public-api`, `findings`, and `reporting`
receive the updated environment:

```bash
node ops/local.mjs restart
```

## Optional base URL override

`NODECODE_BASE_URL` overrides the default `https://api.nodecode.ai/v1` origin
when routing through an internal proxy or loopback stub. Remote plaintext HTTP
origins and URLs containing userinfo are rejected; plaintext HTTP is permitted
only on loopback (`localhost`, `127.0.0.1`, `[::1]`).

## Security and error handling

- Prompts pass through `LLMGateway` sanitization before reaching
  `NodecodeProvider`; unsanitized requests and raw `sk-nc-...` tokens in
  prompt content are rejected.
- HTTP `401` responses are non-retryable and do not echo the API key.
- HTTP `429` and `5xx` responses are marked retryable for gateway retry or
  fallback handling.
