const boilerplate = [
  /^(?:(?:posted|updated|date posted|published|listed)\s*:?\s*)?(?:\d+\+?\s*(?:minutes?|hours?|days?|weeks?|months?)\s+ago|today|yesterday|just now)$/i,
  /^(?:posted|updated|date posted|published|listed)\s*:?\s*(?:\d{4}-\d{2}-\d{2}|[a-z]{3,9}\s+\d{1,2},?\s+\d{4})$/i,
  /^(?:over\s+)?\d+\+?\s+applicants?\b.*$|^be among the first \d+ applicants?$|^\d+\s+(?:views?|people clicked apply)$/i,
  /^(?:share(?: this (?:job|role|position|opening))?|apply(?: now| for this (?:job|role|position))?|save(?: this)? job|print|back to (?:all )?(?:jobs|careers|openings|search)|view all (?:jobs|openings))$/i,
  /^(?:job id|requisition id|req id|posting id|ref #?)\s*:?\s*[a-z0-9_-]+$/i,
];

const stopwords = new Set(`about above across after again against all also am an and any are as at back be because been before being below between both but by can could did do does doing down during each either else enough even every few for from further get had has have having her here hers him his how if in into is it its just least less let like may me more most much my near neither never next nor not now of off on once one only or other our ours out over own per same she should since so some such than that the their them then there these they this those through to too under until up upon use used using very via was we well were what when where whether which while who why will with within without would you your yours
ability able applicant applicants application apply approach based basic benefit benefits build building business career careers collaborate collaboration company compensation core day days deliver delivery description design development engineering engineer engineers excellent experience experienced find grow growth help hiring impact including industry job jobs join key knowledge learn learning level looking member members new opportunity opportunities people platform platforms position positions preferred process product products professional provide quality related relevant required requirement requirements responsibilities responsibility role roles senior service services skill skilled skills software solution solutions strong support team teams technologies technology time tools understand understanding work working works year years`.split(/\s+/));
const shortTech = new Set(['go', 'ai', 'ml', 'ts', 'js', 'ui', 'ux', 'qa']);

const markdownLink = /\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
const quoteMarkers = /^\s*(?:>\s*)*/;
const headingOrListMarker = /^\s*(?:#{1,6}\s+|[-*+•]\s+|\d+[.)]\s+)/;
const emphasisAndCodeMarks = /[`*~]/g;
const underscoreEmphasis = /(^|\s)_{1,3}|_{1,3}(?=\s|$)/g;
const whitespaceRun = /\s+/g;
const wordPattern = /[\p{L}\p{N}]+(?:[.\-][\p{L}\p{N}]+)*(?:\+\+?|#)?/gu;
const numberOnly = /^\p{N}+$/u;

function tokens(text: string) {
  return text.replace(markdownLink, '$1').split(/\r?\n/).flatMap(line => {
    const plain = line
      .replace(quoteMarkers, '')
      .replace(headingOrListMarker, '')
      .replace(emphasisAndCodeMarks, '')
      .replace(underscoreEmphasis, '')
      .replace(whitespaceRun, ' ')
      .trim();
    if (boilerplate.some(pattern => pattern.test(plain))) return [];
    return plain.toLowerCase().match(wordPattern) ?? [];
  });
}

function counts(words: string[]) {
  const result = new Map<string, number>();
  for (const word of words) result.set(word, (result.get(word) ?? 0) + 1);
  return result;
}

function isSpellingChange(a: string, b: string) {
  const shorter = Math.min(a.length, b.length);
  const limit = shorter < 7 ? 1 : 2;
  if (shorter < 4 || Math.abs(a.length - b.length) > limit) return false;
  let start = 0, endA = a.length, endB = b.length;
  while (start < shorter && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const rows = endA - start, columns = endB - start;
  if (Math.max(rows, columns) <= limit) return true;
  const outside = limit + 1, width = 2 * limit + 1;
  let previous = Array.from({ length: width }, (_, index) => index < limit ? outside : index - limit);
  let current: number[] = [];
  for (let row = 1; row <= rows; row++) {
    let best = outside;
    for (let offset = -limit; offset <= limit; offset++) {
      const col = row + offset, index = offset + limit;
      const distance = col < 0 || col > columns ? outside : col === 0 ? row : Math.min(
        (previous[index + 1] ?? outside) + 1,
        (current[index - 1] ?? outside) + 1,
        previous[index]! + Number(a[start + row - 1] !== b[start + col - 1]),
      );
      current[index] = distance;
      best = Math.min(best, distance);
    }
    if (best > limit) return false;
    [previous, current] = [current, previous];
  }
  return previous[columns - rows + limit]! <= limit;
}

export function hasMeaningfulDescriptionChange(baseline: string, description: string,
  candidate: { profile?: string | null; preferences?: string | null } = {},
): boolean {
  const before = tokens(baseline), after = tokens(description);
  const wordCountDelta = Math.abs(after.length - before.length);
  const baseLength = Math.max(1, before.length);
  if (wordCountDelta >= 40 && wordCountDelta / baseLength >= 0.12) return true;

  const beforeCounts = counts(before), afterCounts = counts(after);
  const removed = new Map<string, number>(), added = new Map<string, number>();
  let changed = 0;
  for (const [word, count] of beforeCounts) {
    const missing = count - (afterCounts.get(word) ?? 0);
    if (missing > 0) { removed.set(word, missing); changed += missing; }
  }
  for (const [word, count] of afterCounts) {
    const extra = count - (beforeCounts.get(word) ?? 0);
    if (extra > 0) { added.set(word, extra); changed += extra; }
  }
  if (!changed) return false;

  const candidateTerms = new Set(tokens(`${candidate.profile ?? ''}\n${candidate.preferences ?? ''}`).filter(word =>
    (word.length >= 3 || /[+#]/.test(word) || shortTech.has(word)) && !numberOnly.test(word) && !stopwords.has(word),
  ));
  const isCandidateHit = (word: string) => candidateTerms.has(word) && beforeCounts.has(word) !== afterCounts.has(word);
  const isSubstantial = (count: number) => count >= 30 && count / (2 * baseLength) >= 0.08;
  if (!isSubstantial(changed) && ![...added.keys(), ...removed.keys()].some(isCandidateHit)) return false;

  const removedByLength = new Map<number, Set<string>>();
  for (const word of removed.keys()) {
    let group = removedByLength.get(word.length);
    if (!group) removedByLength.set(word.length, group = new Set());
    group.add(word);
  }
  for (const [word, extra] of added) {
    let left = extra;
    for (let length = Math.max(4, word.length - 2); left > 0 && length <= word.length + 2; length++) {
      const group = removedByLength.get(length);
      if (!group) continue;
      for (const old of group) {
        if (!isSpellingChange(old, word)) continue;
        const missing = removed.get(old)!;
        const paired = Math.min(missing, left);
        if (paired === missing) { group.delete(old); removed.delete(old); }
        else removed.set(old, missing - paired);
        left -= paired;
        changed -= 2 * paired;
        if (!left) break;
      }
    }
    if (left && isCandidateHit(word)) return true;
  }
  return isSubstantial(changed) || [...removed.keys()].some(isCandidateHit);
}
