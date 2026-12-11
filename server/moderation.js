/**
 * Normaliza un texto eliminando acentos y colapsando espacios, conservando
 * los indices de origen para poder enmascarar coincidencias exactas.
 */
export function normalizedTextWithOffsets(value) {
  let normalized = "";
  const starts = [];
  const ends = [];

  for (let offset = 0; offset < value.length;) {
    const character = String.fromCodePoint(value.codePointAt(offset));
    const nextOffset = offset + character.length;
    const folded = character.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es-SV");
    for (const foldedCharacter of folded) {
      if (/\s/u.test(foldedCharacter)) {
        if (normalized.endsWith(" ")) {
          ends[ends.length - 1] = nextOffset;
        } else {
          normalized += " ";
          starts.push(offset);
          ends.push(nextOffset);
        }
        continue;
      }
      normalized += foldedCharacter;
      for (let index = 0; index < foldedCharacter.length; index += 1) {
        starts.push(offset);
        ends.push(nextOffset);
      }
    }
    offset = nextOffset;
  }

  return { normalized, starts, ends };
}

/**
 * Reemplaza los terminos prohibidos encontrados en `value` por su mascara.
 */
export function maskProhibitedTerms(value, terms) {
  const mappedText = normalizedTextWithOffsets(value);
  const spans = [];
  const orderedTerms = terms
    .map((term) => ({ ...term, pattern: normalizedTextWithOffsets(term.termino.trim()).normalized.trim() }))
    .filter((term) => term.pattern.length > 0)
    .sort((left, right) => right.pattern.length - left.pattern.length);

  for (const term of orderedTerms) {
    const escapedPattern = term.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
    const matcher = new RegExp(`(?<![\\p{L}\\p{N}])${escapedPattern}(?![\\p{L}\\p{N}])`, "gu");
    for (const match of mappedText.normalized.matchAll(matcher)) {
      const start = mappedText.starts[match.index];
      const end = mappedText.ends[match.index + match[0].length - 1];
      if (start === undefined || end === undefined) continue;
      if (spans.some((span) => start < span.end && end > span.start)) continue;
      spans.push({ start, end, mask: term.mascara || "****" });
    }
  }

  let masked = value;
  for (const span of spans.sort((left, right) => right.start - left.start)) {
    masked = `${masked.slice(0, span.start)}${span.mask}${masked.slice(span.end)}`;
  }
  return { value: masked, changed: spans.length > 0 };
}

/**
 * Carga desde PostgreSQL los terminos prohibidos activos ordenados por longitud.
 */
export async function loadActiveProhibitedTerms(dbClient) {
  const result = await dbClient.query(
    `SELECT termino, mascara
     FROM public.terminos_prohibidos
     WHERE activo = TRUE
     ORDER BY char_length(termino) DESC`,
  );
  return result.rows;
}

/**
 * Consulta los terminos activos y censura un texto en una sola llamada.
 */
export async function censorText(dbClient, value) {
  const terms = await loadActiveProhibitedTerms(dbClient);
  return maskProhibitedTerms(value, terms);
}
<<<<<<< HEAD


/**
 * Indica si un texto contiene algún término prohibido activo.
 * Se utiliza para nombres y alias que deben rechazarse, no enmascararse.
 */
export async function hasProhibitedTerms(dbClient, value) {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  const terms = await loadActiveProhibitedTerms(dbClient);
  return maskProhibitedTerms(value, terms).changed;
}
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
