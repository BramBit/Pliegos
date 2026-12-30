import { z } from 'zod';
import {
  EmbedderPort,
  TextGeneratorPort,
} from '../../../domain/ports/ai-provider.port';
import {
  ensureSafeDatoEnvelope,
  SUMMARY_SYSTEM_PROMPT,
} from '../summary-prompt';
import { EMBEDDING_DIMENSIONS } from '../../../../shared/domain/embedding-dimensions';

const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_EMBEDDING_BATCH_SIZE = 100;

const embeddingBatch = z.object({
  embeddings: z.array(
    z.object({ values: z.array(z.number()).length(EMBEDDING_DIMENSIONS) }),
  ),
});
const summaryResponse = z.object({
  candidates: z.tuple([
    z.object({
      finishReason: z.literal('STOP'),
      content: z.object({
        parts: z.array(
          z.object({
            text: z.string().optional(),
            thought: z.boolean().optional(),
          }),
        ),
      }),
    }),
  ]),
});

export interface GeminiAdapterOptions {
  readonly apiKey: string;
  readonly embedModel: string;
  readonly embeddingRevision: string;
  readonly chatModel: string;
  readonly embedTimeoutMs: number;
  readonly chatTimeoutMs: number;
  readonly fetchFn?: typeof fetch;
}

export class GeminiError extends Error {
  constructor(
    readonly operation: 'batchEmbedContents' | 'generateContent',
    readonly kind:
      | 'quota'
      | 'timeout'
      | 'unavailable'
      | 'rejected'
      | 'invalid-response',
    readonly status?: number,
  ) {
    super(`Gemini ${operation}: ${kind}${status ? ` (HTTP ${status})` : ''}`);
    this.name = 'GeminiError';
  }
}

export class GeminiAdapter implements EmbedderPort, TextGeneratorPort {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  readonly model: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: GeminiAdapterOptions) {
    this.model = `gemini:${options.embedModel}:${options.embeddingRevision}:${this.dimensions}`;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (
      texts.length === 0 ||
      texts.length > MAX_EMBEDDING_BATCH_SIZE ||
      texts.some((text) => !text.trim())
    ) {
      throw new GeminiError('batchEmbedContents', 'rejected');
    }

    const model = `models/${this.options.embedModel}`;
    const payload = await this.post(
      model,
      'batchEmbedContents',
      {
        requests: texts.map((text) => ({
          model,
          content: { parts: [{ text }] },
          outputDimensionality: this.dimensions,
        })),
      },
      this.options.embedTimeoutMs,
    );
    const decoded = embeddingBatch.safeParse(payload);
    if (!decoded.success || decoded.data.embeddings.length !== texts.length) {
      throw new GeminiError('batchEmbedContents', 'invalid-response');
    }

    return decoded.data.embeddings.map(({ values }) => {
      const norm = Math.hypot(...values);
      if (!Number.isFinite(norm) || norm === 0) {
        throw new GeminiError('batchEmbedContents', 'invalid-response');
      }
      return values.map((value) => value / norm);
    });
  }

  async summarize(text: string): Promise<string> {
    if (!text.trim()) return '';

    const payload = await this.post(
      `models/${this.options.chatModel}`,
      'generateContent',
      {
        systemInstruction: { parts: [{ text: SUMMARY_SYSTEM_PROMPT }] },
        contents: [
          { role: 'user', parts: [{ text: ensureSafeDatoEnvelope(text) }] },
        ],
        generationConfig: { candidateCount: 1, maxOutputTokens: 1024 },
      },
      this.options.chatTimeoutMs,
    );
    const decoded = summaryResponse.safeParse(payload);
    if (!decoded.success) {
      throw new GeminiError('generateContent', 'invalid-response');
    }
    const summary = decoded.data.candidates[0].content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('')
      .trim();
    if (!summary) throw new GeminiError('generateContent', 'invalid-response');
    return summary;
  }

  private async post(
    model: string,
    operation: GeminiError['operation'],
    body: object,
    timeoutMs: number,
  ): Promise<unknown> {
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(`${GEMINI_API}/${model}:${operation}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.options.apiKey,
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal,
      });
    } catch {
      throw new GeminiError(
        operation,
        signal.aborted ? 'timeout' : 'unavailable',
      );
    }
    if (!response.ok) {
      const status = response.status;
      const kind =
        status === 429 ? 'quota' : status >= 500 ? 'unavailable' : 'rejected';
      await response.body?.cancel().catch(() => undefined);
      throw new GeminiError(operation, kind, status);
    }
    try {
      return await response.json();
    } catch {
      throw new GeminiError(
        operation,
        signal.aborted ? 'timeout' : 'invalid-response',
      );
    }
  }
}
