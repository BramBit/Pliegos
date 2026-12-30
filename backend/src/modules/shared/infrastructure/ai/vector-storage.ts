import { AiConfig } from '../../../../config/env';

export function opportunityVectorTable(
  config: AiConfig,
): 'opportunity_embeddings' | 'gemini_opportunity_embeddings' {
  return config.provider === 'gemini'
    ? 'gemini_opportunity_embeddings'
    : 'opportunity_embeddings';
}
