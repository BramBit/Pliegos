import { AiConfig } from '../../../../config/env';
import { GeminiAdapter } from '../../../recommendation/infrastructure/adapters/gemini/gemini.adapter';
import { OllamaAdapter } from '../../../recommendation/infrastructure/adapters/ollama/ollama.adapter';
import {
  EmbedderPort,
  TextGeneratorPort,
} from '../../../recommendation/domain/ports/ai-provider.port';
import { EMBEDDING_DIMENSIONS } from '../../domain/embedding-dimensions';

export function createAiAdapter(
  config: AiConfig,
): EmbedderPort & TextGeneratorPort {
  switch (config.provider) {
    case 'ollama':
      return new OllamaAdapter(config);
    case 'gemini':
      return new GeminiAdapter(config);
    case 'disabled':
      return {
        model: 'disabled',
        dimensions: EMBEDDING_DIMENSIONS,
        async embed() {
          throw new Error('AI provider is disabled');
        },
        async summarize() {
          throw new Error('AI provider is disabled');
        },
      };
  }
}
