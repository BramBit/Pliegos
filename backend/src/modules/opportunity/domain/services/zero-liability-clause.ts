// A financial ratio with denominator zero needs an express rule. Limit affirmative
// matches to complete, attributable consequences rather than mentions of "cumple".
export const ZERO_EXCEPTION =
  /\bpasivos?\s+corrientes?\s+(?:sea[n]?|es|son|fuera[n]?|result[ae]n?|equivale[n]?\s+a|igual(?:es)?\s+a)\s+(?:igual(?:es)?\s+a\s+)?(?:cero\b|0(?:[,.]0+)?(?!\w|[,.]\d))/i;

const POSSIBLE_ZERO_EXCEPTION =
  /\bpasivos?\s+corrientes?\b[^.!?;]{0,36}\b(?:cero\b|0(?:[,.]0+)?(?!\w|[,.]\d))/u;
const QUALIFIED_ANTECEDENT =
  /\b(?:no|nunca|tampoco|sin|salvo|excepto|prohibid[oa]s?|rechaz\w*|descalific\w*|exclu\w*|errone[oa]s?|hipotesis)\b/u;

const SUBJECT =
  /(?:(?:el|la|los|las) (?:proponentes?|oferentes?|empresas?|entidad(?:es)?)\s+)?/
    .source;
const EFFECT =
  '(?:cumple[n]?|cumplira[n]?|se (?:considera(?:ra)?|entiende|entendera) (?:que cumple[n]?|cumplido))';
const OBJECT =
  '(?:(?: con)? (?:el indicador(?: de liquidez)?|el requisito(?: de liquidez)?|la exigencia))?';
const AFFIRMATIVE = new RegExp(`^${SUBJECT}${EFFECT}${OBJECT}$`, 'u');
const NEGATIVE = new RegExp(
  `^${SUBJECT}(?:no ${EFFECT}|incumple[n]?|se (?:considera(?:ra)?|entiende|entendera) no cumplido)${OBJECT}$`,
  'u',
);

export function confirmedZeroLiabilityBehavior(
  citations: readonly { purpose: string; quote: string }[],
  pages: readonly { text: string }[],
): 'explicitly_complies' | 'none' | 'unresolved' {
  const context = classifyZeroLiabilityClause(pages.map(({ text }) => text));
  const cited = classifyZeroLiabilityClause(
    citations
      .filter(({ purpose }) => purpose === 'exception')
      .map(({ quote }) => quote),
  );
  if (context === 'negative') return 'none';
  return context === 'affirmative' && cited === 'affirmative'
    ? 'explicitly_complies'
    : 'unresolved';
}

export type ZeroLiabilityClause =
  | 'absent'
  | 'affirmative'
  | 'negative'
  | 'ambiguous'
  | 'contradictory';

export function classifyZeroLiabilityClause(
  excerpts: readonly string[],
): ZeroLiabilityClause {
  const classifications = new Set<'affirmative' | 'negative' | 'ambiguous'>();
  for (const excerpt of excerpts) {
    const text = excerpt
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/\s+/gu, ' ');
    // A semicolon can separate an ostensibly favorable result from its
    // qualification. Keep those clauses together and abstain on that context.
    const sentences = text.split(/[.!?](?:\s+|$)/u);
    for (const [index, sentence] of sentences.entries()) {
      const condition = ZERO_EXCEPTION.exec(sentence);
      if (!condition) {
        if (POSSIBLE_ZERO_EXCEPTION.test(sentence))
          classifications.add('ambiguous');
        continue;
      }
      const antecedent = sentence.slice(0, condition.index).trim();
      const consequence = sentence
        .slice(condition.index + condition[0].length)
        .replace(/^\s*(?:\(\s*0\s*\))?\s*[,–—:]?\s*/u, '')
        .trim();
      const followingQualification =
        /^(?:sin embargo|no obstante|pero|salvo|excepto|siempre que|a condicion de)\b/u.test(
          sentences[index + 1]?.trim() ?? '',
        );
      if (QUALIFIED_ANTECEDENT.test(antecedent) || followingQualification) {
        classifications.add('ambiguous');
      } else if (AFFIRMATIVE.test(consequence)) {
        classifications.add('affirmative');
      } else if (NEGATIVE.test(consequence)) {
        classifications.add('negative');
      } else {
        classifications.add('ambiguous');
      }
    }
  }
  if (classifications.has('affirmative') && classifications.has('negative'))
    return 'contradictory';
  if (classifications.has('ambiguous')) return 'ambiguous';
  if (classifications.has('affirmative')) return 'affirmative';
  return classifications.has('negative') ? 'negative' : 'absent';
}
