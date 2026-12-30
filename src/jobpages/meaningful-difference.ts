// Lines that change on their own while the Job stays the same. A pattern must match the whole line, after its
// Markdown is stripped, and the line is then left out of the comparison.
const boilerplate = [
  // Relative dates: "Posted 3 days ago", "Updated: 30+ days ago", "today", "Just now".
  // Keeps "Founded 3 years ago" and "Posted 3 days ago by Ana".
  /^(?:(?:posted|updated|date posted|published|listed)\s*:?\s*)?(?:\d+\+?\s*(?:minutes?|hours?|days?|weeks?|months?)\s+ago|today|yesterday|just now)$/i,
  // Labelled calendar dates: "Date posted: 2026-03-14", "Listed March 14, 2026".
  // Keeps a date with no label, such as "March 14, 2026", and "Start date: 2026-03-14".
  /^(?:posted|updated|date posted|published|listed)\s*:?\s*(?:\d{4}-\d{2}-\d{2}|[a-z]{3,9}\s+\d{1,2},?\s+\d{4})$/i,
  // Activity counters: "Over 200 applicants this week", "Be among the first 25 applicants", "120 views".
  // Keeps "We interview 200 applicants".
  /^(?:over\s+)?\d+\+?\s+applicants?\b.*$|^be among the first \d+ applicants?$|^\d+\s+(?:views?|people clicked apply)$/i,
  // Buttons and links: "Share this job", "Apply now", "Save job", "Print", "Back to all jobs", "View all openings".
  // Keeps sentences that start the same way: "Apply your skills", "Share our values".
  /^(?:share(?: this (?:job|role|position|opening))?|apply(?: now| for this (?:job|role|position))?|save(?: this)? job|print|back to (?:all )?(?:jobs|careers|openings|search)|view all (?:jobs|openings))$/i,
  // Posting identifiers: "Job ID: R-12345", "Req ID 9876", "Ref #4521".
  // Keeps "Job ID R-12345 is open to everyone".
  /^(?:job id|requisition id|req id|posting id|ref #?)\s*:?\s*[a-z0-9_-]+$/i,
];

// Used only on the Candidate's Profile and Candidate Preferences, never on the Job's description. Those documents are
// prose, and we want just the words that say something about this Candidate, such as "kubernetes" or "canada", because
// one of them appearing in or disappearing from a description makes even a tiny edit meaningful. The first line of
// words is everyday English. The second is vocabulary found in almost any job posting ("team", "experience").
const stopwords = new Set(`about above across after again against all also am an and any are as at back be because been before being below between both but by can could did do does doing down during each either else enough even every few for from further get had has have having her here hers him his how if in into is it its just least less let like may me more most much my near neither never next nor not now of off on once one only or other our ours out over own per same she should since so some such than that the their them then there these they this those through to too under until up upon use used using very via was we well were what when where whether which while who why will with within without would you your yours
ability able applicant applicants application apply approach based basic benefit benefits build building business career careers collaborate collaboration company compensation core day days deliver delivery description design development engineering engineer engineers excellent experience experienced find grow growth help hiring impact including industry job jobs join key knowledge learn learning level looking member members new opportunity opportunities people platform platforms position positions preferred process product products professional provide quality related relevant required requirement requirements responsibilities responsibility role roles senior service services skill skilled skills software solution solutions strong support team teams technologies technology time tools understand understanding work working works year years`.split(/\s+/));
// Candidate terms normally need 3 characters. These shorter ones are kept.
const shortTech = new Set(['go', 'ai', 'ml', 'ts', 'js', 'ui', 'ux', 'qa']);

// The next five patterns strip Markdown, so the same text with different formatting compares as equal.

// "[Apply](https://acme.example)" becomes "Apply". The address may contain one level of parentheses.
const markdownLink = /\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g;
// "> > Remote" becomes "Remote". Also removes indentation.
const quoteMarkers = /^\s*(?:>\s*)*/;
// "## Benefits", "- Benefits", "• Benefits" and "2. Benefits" become "Benefits". Keeps "#1 choice" and "2.5 years".
const headingOrListMarker = /^\s*(?:#{1,6}\s+|[-*+•]\s+|\d+[.)]\s+)/;
// Bold, italic, strikethrough and code marks: "**Rust**", "~~Rust~~" and "`Rust`" become "Rust".
const emphasisAndCodeMarks = /[`*~]/g;
// "_Rust_" and "__Rust__" become "Rust". Underscores inside a word, as in "snake_case", are left alone. The space
// before an opening underscore is removed too, so "the _Rust_ team" becomes "theRust team".
const underscoreEmphasis = /(^|\s)_{1,3}|_{1,3}(?=\s|$)/g;
// Tabs and repeated spaces, collapsed to a single space.
const whitespaceRun = /\s+/g;
// One word in any language. Inner dots and hyphens and a final +, ++ or # belong to it: "node.js", "full-time", "c++",
// "c#", "5+". Other punctuation separates words, so "Vue/React" is two.
const wordPattern = /[\p{L}\p{N}]+(?:[.\-][\p{L}\p{N}]+)*(?:\+\+?|#)?/gu;
// "2026" and "401", but not "401k" or "5+".
const numberOnly = /^\p{N}+$/u;

// Turns text into lowercase words in reading order: strip Markdown, drop boilerplate lines, split what is left.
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

// How many times each word appears.
function counts(words: string[]) {
  const result = new Map<string, number>();
  for (const word of words) result.set(word, (result.get(word) ?? 0) + 1);
  return result;
}

// Whether two words are close enough to be a typo and its correction, such as "enviroment" and "environment". It counts
// the letters to insert, delete or replace to turn one into the other (Levenshtein distance) and allows 1 for words
// under 7 letters and 2 for longer ones. Words under 4 letters never qualify: "api" and "app" differ.
function isSpellingChange(a: string, b: string) {
  const shorter = Math.min(a.length, b.length);
  const limit = shorter < 7 ? 1 : 2;
  if (shorter < 4 || Math.abs(a.length - b.length) > limit) return false;

  // Ignore the letters both words share at the start and end; only the middle can differ.
  let start = 0, endA = a.length, endB = b.length;
  while (start < shorter && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const rows = endA - start, columns = endB - start;
  if (Math.max(rows, columns) <= limit) return true;

  // Fill the usual edit-distance table, keeping only the cells within `limit` of the diagonal: a cell further away
  // already needs too many edits. Only the previous and current rows are stored, and `outside` means "over the limit".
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
    // The smallest distance in a row never shrinks in later rows, so a whole row over the limit means no.
    if (best > limit) return false;
    [previous, current] = [current, previous];
  }
  return previous[columns - rows + limit]! <= limit;
}

// Decides whether a freshly fetched description differs enough from the saved one (`baseline`) to be worth a new
// Description Check. False means the page is treated as unchanged. The change is meaningful when any of these is true:
//   - the description became much longer or shorter;
//   - a large share of its words changed;
//   - a term from the Candidate's Profile or Candidate Preferences appeared or disappeared.
// Formatting, boilerplate, word order and spelling corrections do not count as changes.
export function hasMeaningfulDescriptionChange(baseline: string, description: string,
  candidate: { profile?: string | null; preferences?: string | null } = {},
): boolean {
  // Step 1: reduce both descriptions to plain words. If the length changed by at least 40 words and by at least 12% of
  // the baseline, that alone is meaningful.
  const before = tokens(baseline), after = tokens(description);
  const wordCountDelta = Math.abs(after.length - before.length);
  const baseLength = Math.max(1, before.length);
  if (wordCountDelta >= 40 && wordCountDelta / baseLength >= 0.12) return true;

  // Step 2: compare how often each word appears, ignoring order, so moved paragraphs are not a change. `removed` and
  // `added` hold how many times each word was lost or gained, and `changed` is the total of both.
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

  // Step 3: define the two remaining reasons to call the change meaningful.
  // Candidate hit: the word is specific to this Candidate and is present in only one of the two descriptions.
  // Mentioning "rust" three times instead of once is not a hit.
  const candidateTerms = new Set(tokens(`${candidate.profile ?? ''}\n${candidate.preferences ?? ''}`).filter(word =>
    (word.length >= 3 || /[+#]/.test(word) || shortTech.has(word)) && !numberOnly.test(word) && !stopwords.has(word),
  ));
  const isCandidateHit = (word: string) => candidateTerms.has(word) && beforeCounts.has(word) !== afterCounts.has(word);
  // Substantial: at least 30 changed words, and at least 8% of the text. The baseline length is doubled because
  // replacing a word counts twice, once as removed and once as added.
  const isSubstantial = (count: number) => count >= 30 && count / (2 * baseLength) >= 0.08;
  // If neither reason applies now, stop. The next step only takes changes away, so it could not make one apply.
  if (!isSubstantial(changed) && ![...added.keys(), ...removed.keys()].some(isCandidateHit)) return false;

  // Step 4: cancel out spelling corrections. Pair each added word with a similar removed word and take both out of the
  // totals. A correction changes the length by at most 2, so grouping removed words by length limits what to compare.
  const removedByLength = new Map<number, Set<string>>();
  for (const word of removed.keys()) {
    let group = removedByLength.get(word.length);
    if (!group) removedByLength.set(word.length, group = new Set());
    group.add(word);
  }
  for (const [word, extra] of added) {
    // `left` is how many additions of this word still have no removed word to pair with.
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
    // An added Candidate term that is not just a spelling correction is meaningful by itself.
    if (left && isCandidateHit(word)) return true;
  }

  // Step 5: with corrections gone, the change is meaningful if it is still substantial, or if a Candidate term was
  // removed and nothing similar replaced it.
  return isSubstantial(changed) || [...removed.keys()].some(isCandidateHit);
}
