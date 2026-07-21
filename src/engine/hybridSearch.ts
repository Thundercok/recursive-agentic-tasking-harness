import type { SearchHit, VerificationResult, WorkspaceDocument } from '../types';

const STOP_WORDS = new Set([
  'la', 'gi', 'cua', 'va', 'cac', 'nhung', 'mot', 'trong', 'cho', 'voi', 'tai', 'tu', 'den',
  'khi', 'nao', 'co', 'duoc', 'khong', 'hay', 've', 'theo', 'tren', 'duoi', 'bao', 'nhieu',
  'nhu', 'the', 'sao', 'de', 'bang', 'nay', 'do', 'o', 'bi', 'ma', 'thi', 'se', 'da', 'dang',
  'the', 'is', 'are', 'was', 'were', 'what', 'which', 'who', 'where', 'when', 'how', 'why',
  'of', 'in', 'to', 'for', 'with', 'on', 'at', 'by', 'from', 'and', 'or', 'a', 'an', 'it',
  'this', 'that', 'be', 'as', 'about', 'can', 'do', 'does', 'if', 'into',
]);

export function foldVietnamese(input: string): string {
  return input
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Accent-free, case-free substring test: "du an" finds "Dự án", NFD or NFC. */
export function foldedIncludes(text: string, query: string): boolean {
  const q = foldVietnamese(query.trim());
  return !q || foldVietnamese(text).includes(q);
}

// Chinese and Japanese are written without spaces: each character is a word for search purposes.
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const WORD_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+/gu;

/** Words of any script (Cyrillic, Greek, CJK…), accent-folded; it used to keep only a-z and 0-9. */
export function tokenize(input: string, dropStopWords = true): string[] {
  const folded = foldVietnamese(input);
  const raw = folded.match(WORD_RE) ?? [];
  if (!dropStopWords) return raw;
  const longEnough = (tok: string) => tok.length >= 2 || CJK_RE.test(tok);
  const filtered = raw.filter((tok) => longEnough(tok) && !STOP_WORDS.has(tok));
  return filtered.length > 0 ? filtered : raw.filter(longEnough);
}

function charNgrams(input: string, n = 3): Map<string, number> {
  const clean = foldVietnamese(input).replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const counts = new Map<string, number>();
  if (clean.length < n) {
    if (clean.length > 0) counts.set(clean, 1);
    return counts;
  }
  for (let i = 0; i <= clean.length - n; i += 1) {
    const gram = clean.slice(i, i + n);
    if (gram.trim().length < 2) continue;
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

export function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const val of a.values()) normA += val * val;
  for (const val of b.values()) normB += val * val;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const [key, val] of smaller.entries()) {
    const other = larger.get(key);
    if (other !== undefined) dot += val * other;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function extractSnippet(text: string, queryTokens: string[], maxLen = 220, phrase = ''): string {
  // NFC first: folding strips combining marks, so on NFD text the folded index would land before the hit.
  const clean = text.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const folded = foldVietnamese(clean);
  // Prefer the whole query phrase, then a token as a whole word: "an" must not land inside "thanh".
  let bestPos = phrase.length >= 3 ? folded.indexOf(phrase) : -1;
  if (bestPos === -1) {
    for (const tok of queryTokens) {
      const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`).exec(folded);
      const idx = m ? m.index : -1;
      if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
        bestPos = idx;
      }
    }
  }
  if (bestPos === -1) {
    for (const tok of queryTokens) {
      const idx = folded.indexOf(tok);
      if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
        bestPos = idx;
      }
    }
  }
  if (bestPos === -1) {
    return `${clean.slice(0, maxLen).trimEnd()}…`;
  }
  const start = Math.max(0, bestPos - 55);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

interface IndexedPage {
  docId: string;
  docName: string;
  pageNumber: number;
  heading?: string;
  text: string;
  bodyTokens: string[];
  titleTokens: Set<string>;
  tf: Map<string, number>;
  ngrams: Map<string, number>;
}

export interface HybridSearchOptions {
  docId?: string;
  limit?: number;
  minScore?: number;
}

/**
 * Hybrid page retrieval mirroring RAT's BM25 + semantic similarity + RRF fusion.
 * Enforces a lexical/semantic evidence gate so out-of-scope queries return [] cleanly.
 */
export function hybridSearchPages(
  documents: WorkspaceDocument[],
  query: string,
  options: HybridSearchOptions = {}
): SearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const targetDocs = options.docId
    ? documents.filter((d) => d.id === options.docId)
    : documents;
  if (targetDocs.length === 0) return [];

  const queryTokens = tokenize(trimmed, true);
  if (queryTokens.length === 0) return [];
  const uniqueQueryTokens = Array.from(new Set(queryTokens));
  const queryNgrams = charNgrams(trimmed, 4);
  const foldedQuery = foldVietnamese(trimmed);

  const pages: IndexedPage[] = [];
  for (const doc of targetDocs) {
    const titleTokens = new Set(tokenize(doc.name, false));
    for (const page of doc.pages) {
      const combined = `${page.heading ?? ''} ${page.text}`;
      const bodyTokens = tokenize(combined, false);
      const tf = new Map<string, number>();
      for (const tok of bodyTokens) {
        tf.set(tok, (tf.get(tok) ?? 0) + 1);
      }
      pages.push({
        docId: doc.id,
        docName: doc.name,
        pageNumber: page.pageNumber,
        heading: page.heading,
        text: page.text,
        bodyTokens,
        titleTokens,
        tf,
        ngrams: charNgrams(`${doc.name} ${combined}`, 4),
      });
    }
  }

  if (pages.length === 0) return [];

  const totalDocs = pages.length;
  const avgLen =
    pages.reduce((sum, p) => sum + Math.max(1, p.bodyTokens.length), 0) / totalDocs;

  // Document frequency per query token
  const df = new Map<string, number>();
  for (const qt of uniqueQueryTokens) {
    let count = 0;
    for (const p of pages) {
      if (p.tf.has(qt) || p.titleTokens.has(qt)) count += 1;
    }
    df.set(qt, count);
  }

  const k1 = 1.5;
  const b = 0.75;

  // Phrases come from words that are adjacent in the query: pairing across a dropped stop word made
  // "hợp đồng với khách hàng" match "đông khách".
  const adjacentTokens = tokenize(trimmed, false);
  const queryBigrams: string[] = [];
  for (let i = 0; i < adjacentTokens.length - 1; i += 1) {
    queryBigrams.push(`${adjacentTokens[i]} ${adjacentTokens[i + 1]}`);
  }

  const scored = pages.map((page) => {
    let bm25 = 0;
    const matchedTerms: string[] = [];
    const docLen = Math.max(1, page.bodyTokens.length);
    const headingFolded = foldVietnamese(page.heading ?? '');
    const bodyFolded = foldVietnamese(page.text);
    const fullFolded = `${foldVietnamese(page.docName)} ${headingFolded} ${bodyFolded}`;

    for (const qt of uniqueQueryTokens) {
      const freq = page.tf.get(qt) ?? 0;
      const inTitle = page.titleTokens.has(qt);
      const inHeading = headingFolded.includes(qt);
      const substringHit = freq === 0 && qt.length >= 5 && bodyFolded.includes(qt);

      if (freq > 0 || inTitle || inHeading || substringHit) {
        matchedTerms.push(qt);
      }
      if (freq > 0) {
        const docFreq = df.get(qt) ?? 0;
        const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
        const tfNorm = (freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (docLen / avgLen)));
        bm25 += idf * tfNorm;
      } else if (substringHit) {
        bm25 += 0.35;
      }
      if (inHeading) bm25 += 0.65;
      if (inTitle) bm25 += 0.4;
    }

    // Count adjacent 2-word Vietnamese/English compound phrase matches
    let bigramMatches = 0;
    for (const bg of queryBigrams) {
      if (fullFolded.includes(bg)) {
        bigramMatches += 1;
        bm25 += 0.9;
      }
    }

    // Exact phrase bonus
    if (foldedQuery.length >= 5 && (bodyFolded.includes(foldedQuery) || headingFolded.includes(foldedQuery))) {
      bm25 += 2.2;
    }

    const semantic = cosineSimilarity(queryNgrams, page.ngrams);
    const coverage = matchedTerms.length / uniqueQueryTokens.length;
    const hasDistinctiveToken = matchedTerms.some((t) => t.length >= 6);

    return {
      page,
      bm25,
      semantic,
      coverage,
      bigramMatches,
      hasDistinctiveToken,
      matchedTerms,
    };
  });

  // RRF ranking (k = 60)
  const byBm25 = [...scored].sort((a, b) => b.bm25 - a.bm25);
  const bySemantic = [...scored].sort((a, b) => b.semantic - a.semantic);
  const rrfK = 60;

  const bm25Rank = new Map<IndexedPage, number>();
  byBm25.forEach((item, idx) => bm25Rank.set(item.page, idx + 1));
  const semRank = new Map<IndexedPage, number>();
  bySemantic.forEach((item, idx) => semRank.set(item.page, idx + 1));

  const minScore = options.minScore ?? 0.28;

  const hits: SearchHit[] = [];
  for (const item of scored) {
    // Evidence gate: guard against accidental Vietnamese single-syllable collisions
    const strongShortQuery =
      uniqueQueryTokens.length <= 2 && item.matchedTerms.length >= 1 && item.bm25 >= 0.7;
    const strongLongQuery =
      item.bigramMatches >= 1 ||
      (item.hasDistinctiveToken && item.matchedTerms.length >= 1) ||
      (item.coverage >= 0.4 && item.bm25 >= 1.2) ||
      item.semantic >= 0.48;

    const hasEvidence = strongShortQuery || strongLongQuery;
    if (!hasEvidence) continue;

    const rrf =
      1 / (rrfK + (bm25Rank.get(item.page) ?? totalDocs)) +
      1 / (rrfK + (semRank.get(item.page) ?? totalDocs));

    // Combined normalized relevance score (clamped to [0, 1] so UI percentages never exceed 100%)
    const combined = Math.min(
      1,
      Math.min(1, item.bm25 / 4.5) * 0.55 +
        Math.min(1, item.semantic * 2.2) * 0.25 +
        item.coverage * 0.2 +
        rrf * 1.5
    );

    if (combined < minScore) continue;

    hits.push({
      docId: item.page.docId,
      docName: item.page.docName,
      pageNumber: item.page.pageNumber,
      heading: item.page.heading,
      snippet: extractSnippet(
        item.page.text,
        item.matchedTerms.length ? item.matchedTerms : uniqueQueryTokens,
        220,
        foldedQuery.replace(/[^a-z0-9]+/g, ' ').trim()
      ),
      score: Number(combined.toFixed(3)),
      bm25Score: Number(item.bm25.toFixed(3)),
      semanticScore: Number(item.semantic.toFixed(3)),
      matchedTerms: item.matchedTerms,
    });
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, options.limit ?? 6);
}

/** "50" is in "50 dollars" or "fee:50", but not in "150" or "50.5". */
function containsWholeNumber(text: string, num: string): boolean {
  const esc = num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\d.,])${esc}(?![\\d]|[.,]\\d)`).test(text);
}

/**
 * Deterministic verification check (mirrors RAT's verification.py literal/evidence guard).
 * Checks how many key tokens & numbers in the answer appear in the cited source excerpts.
 */
export function verifyAnswerAgainstEvidence(
  answerText: string,
  evidenceTexts: string[]
): VerificationResult {
  const combinedEvidence = foldVietnamese(evidenceTexts.join(' '));
  const evidenceTokens = new Set(tokenize(combinedEvidence, true));
  const evidenceNumbers = new Set(combinedEvidence.match(/\d+(?:[.,]\d+)?%?/g) ?? []);

  const answerTokens = Array.from(new Set(tokenize(answerText, true)));
  const answerNumbers = Array.from(new Set(foldVietnamese(answerText).match(/\d+(?:[.,]\d+)?%?/g) ?? []));

  if (answerTokens.length === 0 || combinedEvidence.trim().length === 0) {
    return {
      passed: false,
      matchRatio: 0,
      matchedClaims: 0,
      totalClaims: 0,
      label: 'unverified',
    };
  }

  let matchedTokens = 0;
  for (const tok of answerTokens) {
    if (evidenceTokens.has(tok) || (tok.length >= 4 && combinedEvidence.includes(tok))) {
      matchedTokens += 1;
    }
  }

  let numberMismatch = false;
  for (const num of answerNumbers) {
    if (num.length >= 2 && !evidenceNumbers.has(num) && !containsWholeNumber(combinedEvidence, num)) {
      numberMismatch = true;
    }
  }

  const ratio = matchedTokens / answerTokens.length;
  const passed = ratio >= 0.32 && !numberMismatch;

  return {
    passed,
    matchRatio: Number(ratio.toFixed(2)),
    matchedClaims: matchedTokens,
    totalClaims: answerTokens.length,
    label: passed ? 'grounded' : 'unverified',
  };
}
