import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCourseGrade, calculateGroupGrade, courseGradeDisplay, formatPercent, mergeWhatIfValues } from './gradebook.js';

const group = (id, weight, scores) => ({ id, weight, assignments: scores.map(([earned, points], index) => ({ id: `${id}-${index}`, earned, points })) });
function calculate(groups, weighted = false) {
  const values = Object.fromEntries(groups.flatMap(item => item.assignments).map(item => [item.id, item.earned]));
  return calculateCourseGrade({ groups, weighted }, values);
}

test('extra credit and negative adjustments preserve the actual awarded points', () => {
  assert.equal(calculate([group('work', 100, [[110, 100]])]), 110);
  assert.equal(calculate([group('work', 100, [[-5, 10], [100, 100]])]), 86.36);
  assert.equal(calculate([group('work', 100, [[90, 100]]), group('bonus', 0, [[10, 0]])]), 100);
  assert.equal(calculate([group('bonus', 0, [[10, 0]])]), null);
});

test('weighted courses renormalize only below 100%, preserving extra-credit weights above 100%', () => {
  assert.equal(calculate([group('work', 100, [[80, 100]]), group('bonus', 10, [[100, 100]])], true), 90);
  assert.equal(calculate([group('a', 40, [[80, 100]]), group('b', 20, [[100, 100]])], true), 86.67);
  assert.equal(calculate([group('a', 0, [[80, 100]])], true), null);
  assert.equal(calculate([group('a', 50, [[90, 100]]), group('pending', 50, [['', 100]])], true), 90);
  assert.equal(calculate([group('a', 100, [[80, 100]]), group('ignored', 0, [[0, 100]])], true), 80);
  assert.equal(calculate([group('a', 100, [[1, 3]])], true), 33.33);
});

test('zero-point assignments participate in drop counts and all-zero groups drop by earned points', () => {
  const list = [{ id: 1, points: 100 }, { id: 2, points: 100 }, { id: 3, points: 0 }];
  const result = calculateGroupGrade(list, { 1: 100, 2: 100, 3: 0 }, { dropLowest: 1 });
  assert.deepEqual(result.droppedAssignmentIds, [3]);
  assert.deepEqual([result.earned, result.possible], [200, 200]);
  const bonus = [1, 2, 3].map(id => ({ id, points: 0 }));
  const dropped = calculateGroupGrade(bonus, { 1: 5, 2: 10, 3: 2 }, { dropLowest: 1 });
  assert.equal(dropped.earned, 15);
  assert.deepEqual(dropped.droppedAssignmentIds, [3]);
  assert.equal(calculateGroupGrade(bonus, { 1: 5, 2: 10, 3: 2 }, { dropHighest: 1 }).earned, 7);
});

test('Canvas zero-point fallback applies when combined drop rules remove every pointed assignment', () => {
  const assignments = [{ id: 1, points: 10 }, { id: 2, points: 10 }, { id: 3, points: 0 }, { id: 4, points: 0 }, { id: 5, points: 0 }];
  const result = calculateGroupGrade(assignments, { 1: 0, 2: 0, 3: 5, 4: 10, 5: 2 }, { dropLowest: 2, dropHighest: 1 });
  assert.deepEqual([result.earned, result.possible], [15, 0]);
  assert.deepEqual(new Set(result.droppedAssignmentIds), new Set([1, 2, 5]));
});

test('ungraded, excused, omitted, and never-drop work have independent semantics', () => {
  const list = [
    { id: 'graded', points: 10 }, { id: 'pending', points: 100 },
    { id: 'excused', points: 100, excused: true }, { id: 'omitted', points: 100, omitted: true },
    { id: 'protected', points: 10 }, { id: 'zero', points: 10, missing: true },
  ];
  const result = calculateGroupGrade(list, { graded: 8, pending: '', excused: 0, omitted: 0, protected: 1, zero: 0 }, { dropLowest: 1, neverDrop: ['protected'] });
  assert.deepEqual(result.droppedAssignmentIds, ['zero']);
  assert.deepEqual([result.earned, result.possible], [9, 20]);
  assert.equal(calculate([group('pending', 100, [[null, 20], ['', 10]])]), null);
});

test('an unedited course displays the reported Canvas grade and custom letter, with projections only after edits', () => {
  assert.deepEqual(courseGradeDisplay({ grade: 89.89, letter: 'B+' }, 89.57, false), { percent: 89.89, letter: 'B+', label: 'Canvas grade' });
  assert.deepEqual(courseGradeDisplay({ grade: 80, letter: 'C' }, 90, false), { percent: 80, letter: 'C', label: 'Canvas grade' });
  assert.equal(courseGradeDisplay({ grade: 80, letter: 'C' }, 90, true).percent, 90);
  assert.equal(courseGradeDisplay({ grade: 80, letter: 'C' }, 90, true).letter, null);
  assert.equal(courseGradeDisplay({ grade: 80 }, 90, true).label, 'Projected grade');
  assert.equal(courseGradeDisplay({ grade: null, letter: null }, 80, false).percent, null);
  assert.equal(courseGradeDisplay({}, 80, false).label, 'Calculated grade');
  for (const value of [null, undefined, '', 'pending']) assert.equal(formatPercent(value), '—');
});

test('background grade refresh preserves what-if scores and manual assignments while updating untouched scores', () => {
  assert.deepEqual(mergeWhatIfValues({ a: 10, b: 20, removed: 5 }, { a: 12, b: 25, added: 7 }, { a: 15, b: 20, removed: 5, 'manual-1': 9 }), {
    a: 15, b: 25, added: 7, 'manual-1': 9,
  });
  assert.deepEqual(mergeWhatIfValues({ a: 10 }, { a: 20 }, { a: '' }), { a: '' });
  assert.deepEqual(mergeWhatIfValues({ a: 10 }, { a: 20 }, { a: '10' }), { a: 20 });
  assert.deepEqual(mergeWhatIfValues({ a: 10 }, { a: '' }, { a: 20 }, ['a']), { a: '' });
});
