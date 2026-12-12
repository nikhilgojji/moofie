function group(id, weight, rows) {
  return { id, name: `Category ${id}`, weight, rules: {}, assignments: rows.map(([earned, points], index) => ({
    id: `${id}-${index}`, title: `Work ${id}-${index}`, earned, points, graded: earned !== null,
  })) };
}
const specs = [
  ['Weighted', true, 86, 'B', [group(101, 40, [[80, 100]]), group(102, 60, [[90, 100]])], 110, '98%'],
  ['Weighted bonus', true, 90, 'A-', [group(201, 100, [[80, 100]]), group(202, 10, [[100, 100]])], 110, '120%'],
  ['Point bonus', false, 100, 'A', [group(301, 100, [[90, 100]]), group(302, 0, [[10, 0]])], 110, '120%'],
  ['Pending category', true, 90, 'A-', [group(401, 30, [[90, 100]]), group(402, 70, [[null, 100]])], 110, '110%'],
  ['Ungraded', false, null, null, [group(501, 100, [[null, 20]])], 10, '50%'],
  ['Reported override', false, 92, 'Pass', [group(601, 100, [[80, 100]])], 110, '110%'],
];
export const auditCases = specs.map(([name, weighted, grade, letter, groups, edited, projected], index) => ({
  course: { id: index + 100, name, weighted, grade, letter, groups, assignments: groups.flatMap(item => item.assignments) }, edited, projected,
}));
