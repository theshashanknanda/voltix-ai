import assert from 'node:assert/strict';
import {
  commentsForFile,
  filterComments,
  isValidLineRange,
  lineCount,
  sortComments,
} from './fileComments.ts';

assert.equal(lineCount(''), 0);
assert.equal(lineCount('only'), 1);
assert.equal(lineCount('a\nb\nc'), 3);

assert.equal(isValidLineRange(2, 5, 10), true);
assert.equal(isValidLineRange(1, 1, 1), true);
assert.equal(isValidLineRange(0, 1, 10), false);
assert.equal(isValidLineRange(5, 4, 10), false);
assert.equal(isValidLineRange(12, 12, 10), false);
assert.equal(isValidLineRange(1, 11, 10), false);
assert.equal(isValidLineRange(1.5, 2, 10), false);
assert.equal(isValidLineRange(1, 1, 0), false);

const comments = [
  { id: 'c', filePath: 'a.ts', startLine: 3, endLine: 3, createdAt: '2026-01-02T00:00:00.000Z', resolvedAt: null },
  { id: 'a', filePath: 'a.ts', startLine: 1, endLine: 2, createdAt: '2026-01-03T00:00:00.000Z', resolvedAt: null },
  { id: 'b', filePath: 'a.ts', startLine: 1, endLine: 1, createdAt: '2026-01-01T00:00:00.000Z', resolvedAt: null },
  { id: 'd', filePath: 'a.ts', startLine: 1, endLine: 1, createdAt: '2026-01-04T00:00:00.000Z', resolvedAt: '2026-01-05T00:00:00.000Z' },
  { id: 'e', filePath: 'b.ts', startLine: 1, endLine: 1, createdAt: '2026-01-01T00:00:00.000Z', resolvedAt: null },
];

assert.deepEqual(commentsForFile(comments, 'a.ts').map(c => c.id), ['c', 'a', 'b', 'd']);
assert.deepEqual(sortComments(commentsForFile(comments, 'a.ts')).map(c => c.id), ['b', 'a', 'c', 'd']);
assert.deepEqual(filterComments(sortComments(commentsForFile(comments, 'a.ts')), false).map(c => c.id), ['b', 'a', 'c']);
assert.deepEqual(filterComments(sortComments(commentsForFile(comments, 'a.ts')), true).map(c => c.id), ['b', 'a', 'c', 'd']);

console.log('fileComments checks passed');
