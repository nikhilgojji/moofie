// Synthetic IDs and labels; score/point pairs reproduce the reported mismatch.
const prelabs = [
  [10, 10], [10, 10], [20, 20], [20, 20], [20, 20], [20, 20],
  [17, 20], [40, 40], [20, 20], [20, 20], [20, 20], [20, 20], [10, 10],
].map(([earned, points], index) => ({ id: `prelab-${index}`, title: `Prelab ${index + 1}`, points, earned }));
const checkins = [10, null, 10, 10, 10, 7, 10, 10, 10, 10, 10].map((earned, index) => ({
  id: `checkin-${index}`, title: `Check-in ${index + 1}`, points: 10, earned, excused: earned === null,
}));
const labs = [
  { id: 'lab-01', title: 'Lab01', earned: 100, points: 100 },
  { id: 'lab-02', title: 'Excused lab', earned: null, points: 100, excused: true },
  { id: 'lab-03-progress', title: 'Lab03 progress', earned: 0, points: 50 },
  { id: 'lab-03-complete', title: 'Lab03 complete', earned: 0, points: 100 },
  { id: 'lab-04', title: 'Lab04', earned: 64, points: 100 },
  { id: 'peer-lab', title: 'Peer lab', earned: 100, points: 100 },
  { id: 'lab-06-progress', title: 'Lab06 progress', earned: 50, points: 50 },
  { id: 'lab-06-complete', title: 'Lab06 complete', earned: 95, points: 100 },
  { id: 'lab-07-progress', title: 'Lab07 progress', earned: 50, points: 50 },
  { id: 'lab-07-complete', title: 'Lab07 complete', earned: 95, points: 100 },
  { id: 'lab-05', title: 'Lab05', earned: 23, points: 100 },
];
const groups = [
  { id: 1, name: 'Assignments', assignments: [], rules: {} },
  { id: 2, name: 'Prelabs & Surveys', assignments: prelabs, rules: { dropLowest: 2 } },
  { id: 3, name: 'Check-Ins', assignments: checkins, rules: { dropLowest: 2 } },
  { id: 4, name: 'Lab Notebook Uploads', assignments: labs, rules: { dropLowest: 2 } },
];

export const twoDropCourse = {
  id: 39, name: 'PHYS 009L', weighted: false, grade: 89.89, letter: 'B+', groups,
  assignments: groups.flatMap(group => group.assignments),
};
