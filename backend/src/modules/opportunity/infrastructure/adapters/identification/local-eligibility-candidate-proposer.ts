import { ok } from '../../../../shared/domain/result';
import type {
  CandidateDraft,
  CandidatePage,
  EligibilityCandidateProposer,
} from '../../../application/ports/eligibility-candidate-proposer.port';
import {
  EXACT_PERIOD,
  LATEST_PERIOD,
  LIQUIDITY_THRESHOLD,
  ZERO_EXCEPTION,
} from '../../../application/use-cases/propose-eligibility-requirements.use-case';

const INDICATORS = [
  { indicator: 'liquidity', name: /\b(?:índice\s+de\s+)?liquidez\b/i },
  { indicator: 'indebtedness', name: /\bendeudamiento\b/i },
  { indicator: 'interest_coverage', name: /\bcobertura\s+de\s+intereses\b/i },
  { indicator: 'profitability', name: /\brentabilidad\b/i },
] as const;

function contexts(pages: readonly CandidatePage[], regex: RegExp) {
  return pages.flatMap(({ page, text }) => {
    const index = text.search(regex);
    if (index < 0) return [];
    const start = Math.max(0, index - 130);
    return [{ page, quote: text.slice(start, start + 480).trim() }];
  });
}

export class LocalEligibilityCandidateProposer
  implements EligibilityCandidateProposer
{
  readonly version = 'local-financial-clauses-v1';

  async propose(pages: readonly CandidatePage[]) {
    const drafts: CandidateDraft[] = [];
    for (const { indicator, name } of INDICATORS) {
      const mentions = contexts(pages, name);
      const threshold =
        mentions.find(({ quote }) => LIQUIDITY_THRESHOLD.test(quote)) ??
        mentions[0];
      if (!threshold) continue;
      drafts.push({
        indicator,
        citations: [
          { ...threshold, purpose: 'threshold' },
          ...contexts(
            pages,
            /último\s+año\s+fiscal|corte\s+(?:al?|a fecha de)\s+\d/i,
          )
            .filter(
              ({ quote }) =>
                LATEST_PERIOD.test(quote) || EXACT_PERIOD.test(quote),
            )
            .slice(0, 3)
            .map((ref) => ({ ...ref, purpose: 'period' as const })),
          ...contexts(pages, ZERO_EXCEPTION)
            .slice(0, 1)
            .map((ref) => ({ ...ref, purpose: 'exception' as const })),
          ...contexts(
            pages,
            /\badenda\b[\s\S]{0,200}\b(?:modifica|sustituye|reemplaza|modificar|sustituir|reemplazar)\b/i,
          )
            .slice(0, 1)
            .map((ref) => ({ ...ref, purpose: 'supersession' as const })),
        ],
      });
    }
    return ok(drafts);
  }
}
