// Treat an amendment heading or a nearby change to financial rules as a signal
// for review. It provides no value, threshold, or predecessor by itself.
const AMENDMENT_HEADING = /^\s*adendas?\b[^\n.!?;]{0,100}/im;
const FINANCIAL_CHANGE =
  /\b(?:se\s+)?(?:ajust|actualiz|modific|rectific|sustitu|reemplaz|cambi|corrig|correg)\p{L}*[^.!?;]{0,120}\b(?:liquidez|pasivo corriente|(?:reglas?|requisitos?|indicadores?|condiciones?|capacidad)\s+financier\p{L}*)\b/iu;
const PASSIVE_FINANCIAL_CHANGE =
  /\b(?:(?:el|la|los|las)\s+)?(?:liquidez|pasivos?\s+corrientes?|(?:reglas?|requisitos?|indicadores?|condiciones?|capacidad)\s+financier\p{L}*)\s+(?:queda[n]?|qued[oó]|fue(?:ron)?|ser[aá]n?|ha[n]?\s+sido)\s+(?:ajustad|actualizad|modificad|rectificad|sustituid|reemplazad|cambiad|corregid)\p{L}+\b/iu;

const INLINE_AMENDMENT =
  /\badendas?\b[\s\S]{0,200}\b(?:modifica|sustituye|reemplaza|modificar|sustituir|reemplazar)\b/i;

export function findLiquidityAmendmentSignal(
  text: string,
): RegExpExecArray | null {
  return (
    AMENDMENT_HEADING.exec(text) ??
    INLINE_AMENDMENT.exec(text) ??
    FINANCIAL_CHANGE.exec(text) ??
    PASSIVE_FINANCIAL_CHANGE.exec(text)
  );
}
