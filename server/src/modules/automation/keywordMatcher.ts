export type MatchMode =
  | 'exact'
  | 'contains'
  | 'whole_word'
  | 'starts_with'
  | 'ends_with'
  | 'all_keywords'
  | 'any_comment';

export interface KeywordMatchRule {
  keywords: string[];
  matchMode: MatchMode;
  excludedKeywords?: string[];
  caseSensitive?: boolean;
  normalizePunctuation?: boolean;
}

const PUNCT_RE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~“”‘’]/g;

export function normalizeText(
  input: string,
  opts: { caseSensitive?: boolean; normalizePunctuation?: boolean } = {}
): string {
  let out = input || '';
  if (opts.normalizePunctuation !== false) {
    out = out.replace(PUNCT_RE, ' ');
  }
  out = out.replace(/\s+/g, ' ').trim();
  if (!opts.caseSensitive) {
    out = out.toLowerCase();
  }
  return out;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWholeWord(haystack: string, needle: string): boolean {
  if (!needle) return false;
  // If needle contains only non-word/emoji chars, fall back to substring check
  if (!/[\p{L}\p{N}_]/u.test(needle)) {
    return haystack.includes(needle);
  }
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapeRegex(needle)}(?![\\p{L}\\p{N}_])`,
    'u'
  );
  return re.test(haystack);
}

export function matchKeywordRule(
  rawText: string,
  rule: KeywordMatchRule
): { matched: boolean; matchedKeyword: string | null } {
  const normOpts = {
    caseSensitive: Boolean(rule.caseSensitive),
    normalizePunctuation: rule.normalizePunctuation !== false,
  };
  const text = normalizeText(rawText, normOpts);

  // Check exclusions first
  if (rule.excludedKeywords && rule.excludedKeywords.length > 0) {
    for (const exRaw of rule.excludedKeywords) {
      const ex = normalizeText(exRaw, normOpts);
      if (ex && hasWholeWord(text, ex)) {
        return { matched: false, matchedKeyword: null };
      }
    }
  }

  if (rule.matchMode === 'any_comment') {
    return { matched: true, matchedKeyword: '*' };
  }

  const keywords = (rule.keywords || [])
    .map((k) => normalizeText(k, normOpts))
    .filter(Boolean);

  if (!keywords.length) {
    return { matched: false, matchedKeyword: null };
  }

  if (rule.matchMode === 'all_keywords') {
    const allMatch = keywords.every((kw) => hasWholeWord(text, kw));
    return {
      matched: allMatch,
      matchedKeyword: allMatch ? keywords.join('+') : null,
    };
  }

  for (let i = 0; i < keywords.length; i++) {
    const kw = keywords[i];
    const origKw = rule.keywords[i] || kw;
    let hit = false;
    switch (rule.matchMode) {
      case 'exact':
        hit = text === kw;
        break;
      case 'starts_with':
        hit = text.startsWith(kw);
        break;
      case 'ends_with':
        hit = text.endsWith(kw);
        break;
      case 'whole_word':
        hit = hasWholeWord(text, kw);
        break;
      case 'contains':
      default:
        hit = text.includes(kw);
        break;
    }
    if (hit) {
      return { matched: true, matchedKeyword: origKw.trim() };
    }
  }

  return { matched: false, matchedKeyword: null };
}
