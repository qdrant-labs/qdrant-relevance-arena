/*
 * SPDX-License-Identifier: Apache-2.0
 *
 * A minimal client for the Claude API. The server has no npm dependencies, so it uses plain HTTP.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError } from './errors.ts';

const API_VERSION = '2026-10-21';
const ATTEMPTS = 4;
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504, 529]);

/** `fatal` means that every other request would fail too, for example because the key is wrong. */
export class ModelError extends HttpError {
  fatal: boolean;

  constructor(message: string, fatal = false) {
    super(502, message);
    this.fatal = fatal;
  }
}

export interface ModelRequest {
  model: string;
  system: string;
  prompt: string;
  /** JSON schema of the answer. */
  schema: object;
  signal?: AbortSignal;
}

export interface ModelAnswer {
  data: any;
  inputTokens: number;
  outputTokens: number;
}

export interface ClaudeOptions {
  apiKey?: string;
  models: string[];
  url?: string;
  timeoutMs?: number;
  /** The wait before the first retry. It doubles each time. */
  retryDelayMs?: number;
}

export class Claude {
  /** The models that users can choose. Empty without an API key. */
  readonly models: string[];
  private apiKey: string | undefined;
  private url: string;
  private timeoutMs: number;
  private retryDelayMs: number;

  constructor({ apiKey, models, url, timeoutMs = 240_000, retryDelayMs = 1000 }: ClaudeOptions) {
    this.apiKey = apiKey;
    this.models = apiKey ? models : [];
    this.url = (url || 'https://api.anthropic.com').replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.retryDelayMs = retryDelayMs;
  }

  assertUsable(model: unknown): asserts model is string {
    if (!this.apiKey) {
      throw new HttpError(400, 'LLM judgments need a Claude API key. Set ANTHROPIC_API_KEY on the server.');
    }
    if (typeof model !== 'string' || !this.models.includes(model)) {
      throw new HttpError(400, `Select one of these models: ${this.models.join(', ')}`);
    }
  }

  /** Asks for an answer that follows the schema. Callers still have to check its values. */
  async ask(request: ModelRequest): Promise<ModelAnswer> {
    for (let attempt = 1; ; attempt++) {
      const last = attempt === ATTEMPTS;
      let retryAfterMs = 0;
      let response: Response | undefined;
      let body: any;
      try {
        response = await this.send(request);
        body = await response.json().catch(() => undefined);
      } catch (error) {
        request.signal?.throwIfAborted();
        if (last) {
          throw new ModelError(
            (error as Error).name === 'TimeoutError'
              ? `The model did not answer within ${this.timeoutMs / 1000} seconds`
              : `Can't reach the Claude API at ${this.url}`
          );
        }
      }

      if (response?.ok) {
        const reason = body?.stop_reason;
        if (reason !== 'schema_enforcement_failed') return readAnswer(body);
        // Asking again can work, but each try is billed, so there is only one more.
        if (attempt > 1) throw new ModelError('The model did not answer in the expected format');
      } else if (response) {
        if (!RETRYABLE.has(response.status) || last) throw toError(response.status, body, request.model);
        retryAfterMs = Number(response.headers.get('retry-after')) * 1000 || 0;
      }
      const delay = Math.max(this.retryDelayMs * 2 ** (attempt - 1), Math.min(retryAfterMs, 60_000));
      await sleep(delay, undefined, { signal: request.signal });
    }
  }

  private send({ model, system, prompt, schema, signal }: ModelRequest): Promise<Response> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return fetch(`${this.url}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey!,
        'anthropic-version': API_VERSION,
      },
      // There is no `fallbacks` parameter on purpose: all ratings of a list come from one model.
      body: JSON.stringify({
        model,
        max_tokens: 16_000,
        system,
        messages: [{ role: 'user', content: prompt }],
        output_config: { format: { type: 'json_schema', schema } },
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }
}

function readAnswer(body: any): ModelAnswer {
  if (body?.stop_reason === 'refusal') throw new ModelError('The model declined to rate these documents');
  if (body?.stop_reason === 'max_tokens') throw new ModelError("The model's answer was cut off");
  const text = body?.content?.findLast?.((block: any) => block.type === 'text')?.text;
  try {
    return {
      data: JSON.parse(text),
      inputTokens: body.usage?.input_tokens ?? 0,
      outputTokens: body.usage?.output_tokens ?? 0,
    };
  } catch {
    throw new ModelError('The model did not answer in the expected format');
  }
}

function toError(status: number, body: any, model: string): ModelError {
  const reason = body?.error?.message ?? `HTTP ${status}`;
  if (status === 401) return new ModelError('Claude refused the API key. Check ANTHROPIC_API_KEY.', true);
  if (status === 404) return new ModelError(`The model "${model}" is not available: ${reason}`, true);
  return new ModelError(`Claude API: ${reason}`, status === 402 || status === 403);
}
