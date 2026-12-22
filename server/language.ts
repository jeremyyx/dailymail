export type DetectedLanguageCode = 'en' | 'zh' | 'nl' | 'de' | 'fr' | 'es' | 'ja' | 'ko';

export const LANGUAGE_LABELS: Record<DetectedLanguageCode, string> = {
  en: 'English',
  zh: 'Chinese',
  nl: 'Dutch',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  ja: 'Japanese',
  ko: 'Korean',
};

const LATIN_LANG_STOPWORDS: Record<'en' | 'nl' | 'de' | 'fr' | 'es', Set<string>> = {
  en: new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'have', 'from', 'would', 'could', 'should',
    'please', 'thanks', 'thank', 'regards', 'hello', 'best', 'your', 'you', 'about', 'just',
    'let', 'know', 'meeting', 'attached', 'update', 'confirm', 'are', 'were', 'been', 'will',
    'what', 'when', 'where', 'which', 'there', 'their', 'here', 'also', 'need', 'can',
  ]),
  nl: new Set([
    'het', 'een', 'van', 'voor', 'met', 'zijn', 'niet', 'maar', 'naar', 'ook', 'graag',
    'beste', 'groet', 'groeten', 'vriendelijke', 'bedankt', 'alvast', 'kunt', 'kunnen',
    'jullie', 'wij', 'deze', 'wordt', 'worden', 'hebben', 'heeft', 'vandaag', 'morgen',
    'volgende', 'week', 'aan', 'bij', 'nog', 'wel', 'geen', 'over', 'uit', 'zou', 'zouden',
    'als', 'dan', 'hoe', 'wat', 'wie', 'waar', 'alles', 'goed', 'prima', 'hoor',
  ]),
  de: new Set([
    'und', 'der', 'die', 'das', 'nicht', 'mit', 'für', 'auf', 'ist', 'sind', 'bitte',
    'danke', 'grüße', 'freundlichen', 'sehr', 'geehrte', 'hallo', 'wir', 'haben', 'können',
    'werden', 'möchte', 'über', 'eine', 'einen', 'einem', 'einer', 'auch', 'noch', 'aber',
    'oder', 'wenn', 'wie', 'hier', 'heute', 'morgen', 'woche', 'vielen', 'dank', 'ihnen',
  ]),
  fr: new Set([
    'le', 'la', 'les', 'des', 'une', 'pour', 'avec', 'dans', 'pas', 'vous', 'nous',
    'bonjour', 'merci', 'cordialement', 'bien', 'très', 'être', 'avoir', 'cette', 'mais',
    'aussi', 'semaine', 'est', 'sont', 'sur', 'par', 'plus', 'tout', 'tous', 'fait',
    'faire', 'peut', 'pouvez', 'demain', 'aujourd', 'hui', 'salutations', 'cher', 'chère',
  ]),
  es: new Set([
    'el', 'la', 'los', 'las', 'para', 'con', 'por', 'que', 'una', 'hola', 'gracias',
    'saludos', 'atentamente', 'podemos', 'tengo', 'tiene', 'está', 'este', 'esta',
    'también', 'mañana', 'como', 'pero', 'más', 'todo', 'todos', 'favor', 'buenos',
    'días', 'buenas', 'tardes', 'sobre', 'desde', 'hasta', 'nuestro', 'nuestra', 'muy',
  ]),
};

/**
 * Lightweight, zero-dependency email language detector focused on stripping
 * quoted reply chains and URLs before scoring CJK/Kana/Hangul vs Latin languages.
 * Returns null when the text is too short or ambiguous so the LLM can infer directly.
 */
export function detectEmailLanguage(rawText: string): DetectedLanguageCode | null {
  if (!rawText) return null;
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .split(/\n(?:On .+ wrote:|Op .+ schreef:|Am .+ schrieb:|Le .+ a écrit\s*:|El .+ escribió:|---+|\s*From:\s|在 .+ 写道)/i)[0]
    .replace(/^>.*$/gm, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, ' ')
    .trim();

  if (cleaned.length < 10) return null;

  const kana = (cleaned.match(/[\u3040-\u30ff]/g) || []).length;
  if (kana >= 3) return 'ja';

  const hangul = (cleaned.match(/[\uac00-\ud7af]/g) || []).length;
  if (hangul >= 3) return 'ko';

  const cjk = (cleaned.match(/[\u4e00-\u9fff]/g) || []).length;
  if (cjk >= 4) return 'zh';

  const words = cleaned
    .toLowerCase()
    .match(/[a-zà-öø-ÿ]{2,}/g);
  if (!words || words.length < 3) return null;

  const scores: Record<'en' | 'nl' | 'de' | 'fr' | 'es', number> = {
    en: 0,
    nl: 0,
    de: 0,
    fr: 0,
    es: 0,
  };

  for (const w of words) {
    if (LATIN_LANG_STOPWORDS.en.has(w)) scores.en++;
    if (LATIN_LANG_STOPWORDS.nl.has(w)) scores.nl++;
    if (LATIN_LANG_STOPWORDS.de.has(w)) scores.de++;
    if (LATIN_LANG_STOPWORDS.fr.has(w)) scores.fr++;
    if (LATIN_LANG_STOPWORDS.es.has(w)) scores.es++;
  }

  // Distinct high-signal diacritics & greetings break short-email ties cleanly
  if (/\b(?:met vriendelijke groet|hartelijke groeten|beste\s+\w+|alvast bedankt)\b/i.test(cleaned)) scores.nl += 4;
  if (/\b(?:mit freundlichen grüßen|viele grüße|sehr geehrte)\b/i.test(cleaned)) scores.de += 4;
  if (/\b(?:cordialement|bien cordialement|bonjour\s+\w+|bonne journée)\b/i.test(cleaned)) scores.fr += 4;
  if (/\b(?:un saludo|saludos cordiales|muchas gracias|buenos días)\b/i.test(cleaned)) scores.es += 4;
  if (/\b(?:best regards|kind regards|thanks in advance|looking forward to)\b/i.test(cleaned)) scores.en += 3;

  const ranked = (Object.entries(scores) as Array<['en' | 'nl' | 'de' | 'fr' | 'es', number]>).sort(
    (a, b) => b[1] - a[1]
  );
  const [bestLang, bestScore] = ranked[0];
  const secondScore = ranked[1]?.[1] ?? 0;

  if (bestScore < 2) return null;
  if (bestScore === secondScore) return null;
  return bestLang;
}

export function getLanguageLabel(code: DetectedLanguageCode | string | null | undefined): string {
  if (!code) return '';
  return LANGUAGE_LABELS[code as DetectedLanguageCode] || code;
}
