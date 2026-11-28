const MAX_NAME_BYTES = 200;

function capStem(stem: string, bytes: number) {
  let kept = '';
  let used = 0;
  for (const char of stem) {
    used += Buffer.byteLength(char);
    if (used > bytes) break;
    kept += char;
  }
  return kept;
}

const trimStem = (stem: string) => stem.replace(/^[ .]+|[ .]+$/g, '');

function cleanStem(name: string) {
  let stem = trimStem(name.normalize('NFC').replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-'));
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) stem += '-';
  return stem || 'candidate-file';
}

function withSuffix(stem: string, suffix: string) {
  return `${trimStem(capStem(stem, MAX_NAME_BYTES - Buffer.byteLength(suffix))) || 'candidate-file'}${suffix}`;
}

export const normalizeCandidateFileName = (name: string) => withSuffix(cleanStem(name), '.pdf');
