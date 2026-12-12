import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCourseGrade, calculateGroupGrade, groupPointTotals } from './gradebook.js';
import { twoDropCourse } from '../../tests/fixtures/twoDropCourse.js';

const assignments = [1, 2, 3, 'manual'].map(id => ({ id, points: 10 }));
test('drop indicators come from the same calculation as the displayed total', () => {
  const values = { 1: 10, 2: 5, 3: 10, manual: 2 };
  const result = calculateGroupGrade(assignments, values, { dropLowest: 1 });
  assert.deepEqual(result.droppedAssignmentIds, ['manual']);
  assert.equal(result.earned, 25);
  assert.equal(result.possible, 30);
  assert.deepEqual(groupPointTotals(assignments, values, { dropLowest: 1 }), { earned: 25, possible: 30 });
  const changed = calculateGroupGrade(assignments, { ...values, manual: 10 }, { dropLowest: 1 });
  assert.deepEqual(changed.droppedAssignmentIds, [2]);
  assert.equal(changed.percent, 100);
});

test('blank, excused, omitted and never-drop assignments are not marked dropped', () => {
  const list = [...assignments, { id: 'excused', points: 10, excused: true }, { id: 'omitted', points: 10, omitted: true }];
  const result = calculateGroupGrade(list, { 1: '', 2: 5, 3: 10, manual: 2, excused: 0, omitted: 0 }, { dropLowest: 1, neverDrop: ['manual'] });
  assert.deepEqual(result.droppedAssignmentIds, [2]);
  assert.equal(result.earned, 12);
  assert.equal(result.possible, 20);
  assert.deepEqual(calculateGroupGrade(assignments, { 1: 5 }, { dropLowest: 1 }).droppedAssignmentIds, []);
  assert.deepEqual(calculateGroupGrade(assignments, { 1: 5, 2: 10 }).droppedAssignmentIds, []);
});

test('highest and multiple drops expose every excluded score', () => {
  assert.deepEqual(calculateGroupGrade(assignments, { 1: 9, 2: 5, 3: 10, manual: 2 }, { dropLowest: 1, dropHighest: 1 }).droppedAssignmentIds, ['manual', 3]);
});

test('mixed-point lab drop matches the Canvas 554/650 group and 854/950 course totals', () => {
  // Aggregate the unaffected lab work; the two candidates reproduce the
  // screenshot discrepancy without using any private assignment data.
  const labs = [{ id: 'other-labs', points: 600 }, { id: 'lab-05', points: 100 }, { id: 'short-lab', points: 50 }];
  const values = { 'other-labs': 554, 'lab-05': 23, 'short-lab': 0, prelabs: 220, checkins: 80 };
  const rules = { dropLowest: 1, neverDrop: ['other-labs'] };
  const grade = calculateGroupGrade(labs, values, rules);
  assert.deepEqual(grade.droppedAssignmentIds, ['lab-05']);
  assert.equal(grade.earned, 554);
  assert.equal(grade.possible, 650);
  assert.equal(grade.percent.toFixed(2), '85.23');
  const course = { weighted: false, groups: [
    { assignments: labs, rules },
    { assignments: [{ id: 'prelabs', points: 220 }] },
    { assignments: [{ id: 'checkins', points: 80 }] },
  ] };
  const totals = course.groups.map(group => groupPointTotals(group.assignments, values, group.rules));
  assert.equal(totals.reduce((sum, group) => sum + group.earned, 0), 854);
  assert.equal(totals.reduce((sum, group) => sum + group.possible, 0), 950);
  assert.equal(calculateCourseGrade(course, values).toFixed(2), '89.89');
  assert.equal(calculateCourseGrade({ ...course, weighted: true, groups: [{ assignments: labs, rules, weight: 100 }] }, values).toFixed(2), '85.23');
});

test('drop rules optimize whole subsets, respecting fixed work and what-if scores', () => {
  // Compare against exhaustive independent subsets for small, varied groups.
  // This checks both multiple drops and the inverse highest-drop rule.
  let seed = 13;
  const random = max => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % max; };
  for (let trial = 0; trial < 300; trial++) {
    const list = Array.from({ length: 6 }, (_, id) => ({ id, points: 10 + random(100) }));
    const values = Object.fromEntries(list.map(item => [item.id, random(item.points + 21) - 10]));
    const count = 1 + random(3);
    const maximize = trial % 2 === 0;
    const rules = { [maximize ? 'dropLowest' : 'dropHighest']: count, neverDrop: [0] };
    const result = calculateGroupGrade(list, values, rules);
    let optimum = maximize ? -Infinity : Infinity;
    for (let mask = 0; mask < (1 << list.length); mask++) {
      if (!(mask & 1) || mask.toString(2).replaceAll('0', '').length !== list.length - count) continue;
      const kept = list.filter((_, index) => mask & (1 << index));
      const ratio = kept.reduce((sum, item) => sum + values[item.id], 0) / kept.reduce((sum, item) => sum + item.points, 0);
      optimum = maximize ? Math.max(optimum, ratio) : Math.min(optimum, ratio);
    }
    assert.ok(Math.abs(result.percent / 100 - optimum) < 1e-10, `trial ${trial}`);
    assert.equal(result.droppedAssignmentIds.includes(0), false);
  }
});

test('impossible highest-drop rules leave remaining work counted', () => {
  const result = calculateGroupGrade(assignments, { 1: 9, 2: 5, 3: 10, manual: 2 }, { dropLowest: 1, dropHighest: 3 });
  assert.deepEqual(result.droppedAssignmentIds, ['manual']);
  assert.equal(result.possible, 30);
});

test('full two-drop course matches every Canvas category, with excused work excluded separately', () => {
  const values = Object.fromEntries(twoDropCourse.assignments.map(assignment => [assignment.id, assignment.earned]));
  const results = twoDropCourse.groups.map(group => calculateGroupGrade(group.assignments, values, group.rules));
  assert.deepEqual(results.map(({ earned, possible }) => [earned, possible]), [[0, 0], [220, 220], [80, 80], [554, 650]]);
  const labs = results[3];
  assert.deepEqual(new Set(labs.droppedAssignmentIds), new Set(['lab-03-complete', 'lab-05']));
  assert.equal(labs.droppedAssignmentIds.includes('lab-03-progress'), false);
  assert.equal(labs.droppedAssignmentIds.includes('lab-02'), false);
  assert.equal(labs.percent.toFixed(2), '85.23');
  assert.equal(calculateCourseGrade(twoDropCourse, values).toFixed(2), '89.89');
});

test('equally optimal perfect prelabs retain the Canvas point totals regardless of API assignment order', () => {
  const values = Object.fromEntries(twoDropCourse.assignments.map(assignment => [assignment.id, assignment.earned]));
  const prelabs = twoDropCourse.groups[1].assignments;
  const orders = [
    prelabs,
    [...prelabs].reverse(),
    [...prelabs].sort((a, b) => a.points - b.points),
    [...prelabs].sort((a, b) => b.points - a.points),
    ...prelabs.map((_, index) => [...prelabs.slice(index), ...prelabs.slice(0, index)]),
  ];
  for (const assignments of orders) {
    const group = { ...twoDropCourse.groups[1], assignments };
    const result = calculateGroupGrade(assignments, values, group.rules);
    assert.deepEqual([result.earned, result.possible], [220, 220]);
    const groups = twoDropCourse.groups.map(item => item.id === group.id ? group : item);
    assert.equal(calculateCourseGrade({ ...twoDropCourse, groups }, values).toFixed(2), '89.89');
  }
});
