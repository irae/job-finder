import { expect, test } from 'vitest';
import { normalizeCandidateFileName } from '../../../src/store/candidate-files.ts';

test('keeps an ordinary name and lowercases the extension', () => {
  expect(normalizeCandidateFileName('Jane Doe – Résumé (2026).PDF')).toBe('Jane Doe – Résumé (2026).pdf');
});

test('replaces characters macOS, Windows or Linux cannot store with a dash', () => {
  expect(normalizeCandidateFileName('a<b>c:d"e/f\\g|h?i*j.pdf')).toBe('a-b-c-d-e-f-g-h-i-j.pdf');
  expect(normalizeCandidateFileName('tab\there\u0001\u007f.pdf')).toBe('tab-here--.pdf');
});

test('trims leading and trailing spaces and dots from the stem', () => {
  expect(normalizeCandidateFileName('  .cv. . .pdf')).toBe('cv.pdf');
  expect(normalizeCandidateFileName('..pdf')).toBe('candidate-file.pdf');
});

test('suffixes Windows reserved stems with a dash, ignoring case', () => {
  expect(normalizeCandidateFileName('CON.pdf')).toBe('CON-.pdf');
  expect(normalizeCandidateFileName('lpt9.pdf')).toBe('lpt9-.pdf');
  expect(normalizeCandidateFileName('com0.pdf')).toBe('com0.pdf');
  expect(normalizeCandidateFileName('console.pdf')).toBe('console.pdf');
  expect(normalizeCandidateFileName('CON.notes.pdf')).toBe('CON-.notes.pdf');
  expect(normalizeCandidateFileName('nul.tar.gz.pdf')).toBe('nul-.tar.gz.pdf');
  expect(normalizeCandidateFileName('console.notes.pdf')).toBe('console.notes.pdf');
  expect(normalizeCandidateFileName('COM¹.pdf')).toBe('COM¹-.pdf');
  expect(normalizeCandidateFileName('lpt³.notes.pdf')).toBe('lpt³-.notes.pdf');
  expect(normalizeCandidateFileName('CON .notes.pdf')).toBe('CON- .notes.pdf');
  expect(normalizeCandidateFileName('aux  .pdf')).toBe('aux-.pdf');
});

test('names an empty stem candidate-file', () => {
  expect(normalizeCandidateFileName('.pdf')).toBe('candidate-file.pdf');
  expect(normalizeCandidateFileName('   .pdf')).toBe('candidate-file.pdf');
});

test('composes NFD input to NFC', () => {
  const name = normalizeCandidateFileName('Re\u0301sume\u0301.pdf');
  expect(name).toBe('R\u00e9sum\u00e9.pdf');
  expect(name.length).toBe(10);
});

test('caps the name at 200 bytes of UTF-8 without splitting a character', () => {
  expect(normalizeCandidateFileName(`${'a'.repeat(300)}.pdf`)).toBe(`${'a'.repeat(196)}.pdf`);
  const accented = normalizeCandidateFileName(`${'é'.repeat(150)}.pdf`);
  expect(accented).toBe(`${'é'.repeat(98)}.pdf`);
  expect(Buffer.byteLength(accented)).toBe(200);
  const emoji = normalizeCandidateFileName(`a${'😀'.repeat(60)}.pdf`);
  expect(emoji).toBe(`a${'😀'.repeat(48)}.pdf`);
  expect(Buffer.byteLength(emoji)).toBe(197);
});

test('trims spaces and dots exposed by the byte cap', () => {
  expect(normalizeCandidateFileName(`${'a'.repeat(194)}. b.pdf`)).toBe(`${'a'.repeat(194)}.pdf`);
});
