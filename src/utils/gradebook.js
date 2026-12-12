import { numericScore } from '../../supabase/functions/_shared/gradeData.js';

// Store this conversion once so relative-date calculations stay readable.
const DAY_MS = 86_400_000;
const UPCOMING_WINDOW_MS = 7 * DAY_MS;

function endOfLocalDay(value) {
  const end = new Date(value);
  end.setHours(23, 59, 59, 999);
  return end;
}

// Turn an ISO timestamp from Canvas into a short date students can scan quickly.
export function formatDueDate(value) {
  if (!value) return "No due date";

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

// Omitted assignments should not affect counts, previews, or grade calculations.
export function activeAssignments(course) {
  return (course.assignments || []).filter((assignment) => !assignment.omitted);
}

// Keep the dashboard focused on actionable work due within the next seven days.
export function isUpcoming(assignment, now = new Date()) {
  const dueAt = assignment.dueAt ? new Date(assignment.dueAt) : null;
  const windowEnd = new Date(now.getTime() + UPCOMING_WINDOW_MS);

  return Boolean(
    dueAt &&
      endOfLocalDay(dueAt) >= now &&
      dueAt <= windowEnd &&
      !assignment.missing,
  );
}

// Past work begins after the assignment's local calendar day has ended.
export function isPast(assignment, now = new Date()) {
  return Boolean(
    assignment.dueAt && endOfLocalDay(assignment.dueAt) < now,
  );
}

// Produce the small totals displayed on each course card.
export function courseAssignmentCounts(course) {
  const assignments = activeAssignments(course);

  return {
    total: assignments.length,
    upcoming: assignments.filter((assignment) => isUpcoming(assignment)).length,
  };
}

// Combine assignments across courses for the upcoming and missing dashboards.
export function getAssignmentList(courses, type) {
  const now = new Date();

  return courses
    .flatMap((course) =>
      activeAssignments(course)
        .filter((assignment) =>
          type === "upcoming"
            ? isUpcoming(assignment, now)
            : type === "past"
              ? isPast(assignment, now)
              : assignment.missing,
        )
        .map((assignment) => ({ course, assignment })),
    )
    .sort((first, second) => {
      if (type === "missing") return 0;
      const difference =
        new Date(first.assignment.dueAt) - new Date(second.assignment.dueAt);
      return type === "past" ? -difference : difference;
    });
}

// Map a letter grade to the semantic color name used by CSS.
export function gradeTone(letter) {
  const value = String(letter || "").toUpperCase();

  if (value.startsWith("A") || value.startsWith("B")) return "positive";
  if (value.startsWith("C")) return "warning";
  if (value.startsWith("D") || value.startsWith("F")) return "negative";
  return "neutral";
}

// Find the newest course or assignment update and describe it in plain language.
export function formatCourseUpdatedAt(course) {
  const timestamps = [
    course.updatedAt,
    ...(course.assignments || []).map((assignment) => assignment.updatedAt),
  ]
    .map((value) => new Date(value).getTime())
    .filter(Number.isFinite);

  if (!timestamps.length) return "No recent updates";

  const daysAgo = Math.floor((Date.now() - Math.max(...timestamps)) / DAY_MS);

  if (daysAgo <= 0) return "Updated today";
  if (daysAgo === 1) return "Updated yesterday";
  if (daysAgo > 30) return "No recent updates";
  return `Updated ${daysAgo} days ago`;
}

// Optimize the group's retained points, rather than sorting assignment
// percentages. With different point values, dropping a 23/100 can improve the
// group more than dropping a 0/50. For several drops, choose the whole retained
// set together; repeatedly choosing one drop can also give the wrong result.
function keepForGroupGrade(eligible, fixed, keepCount, maximize, originalMaxPoints = 0) {
  if (keepCount >= eligible.length) return eligible;
  const totals = entries => entries.reduce((sum, entry) => ({
    earned: sum.earned + entry.earned,
    possible: sum.possible + entry.possible,
  }), { earned: 0, possible: 0 });
  const fixedTotals = totals(fixed);
  const all = [...fixed, ...eligible];
  const pointed = all.filter(entry => entry.possible > 0);
  const ordered = [...eligible].sort((a, b) => String(a.assignment.id).localeCompare(String(b.assignment.id), 'en', { numeric: true }));
  if (!pointed.length) {
    const byEarned = ordered.sort((a, b) => a.earned - b.earned);
    // Canvas's highest-drop pass has a special fallback when the preceding
    // lowest-drop pass removed all pointed work: retain the largest bonuses.
    return maximize || originalMaxPoints > 0 ? byEarned.slice(-keepCount) : byEarned.slice(0, keepCount);
  }
  const ratios = pointed.map(entry => entry.earned / entry.possible);
  let lower = Math.min(...ratios);
  let upper = Math.max(...ratios);
  const unpointed = all.filter(entry => entry.possible === 0);
  if (unpointed.length) {
    const pointedTotals = totals(pointed);
    const bonus = totals(unpointed).earned;
    upper = (Math.max(pointedTotals.possible, pointedTotals.earned) + bonus) / pointedTotals.possible;
  }
  const direction = maximize ? 1 : -1;
  const choose = ratio => [...ordered].sort((a, b) => direction * (
    (b.earned - ratio * b.possible) - (a.earned - ratio * a.possible)
  )).slice(0, keepCount);

  // Match Canvas's bounded ratio search, including assignment-ID tie order.
  // Re-sorting at an exact 100% optimum makes every perfect assignment tie,
  // potentially discarding a 40/40 instead of a 10/10 and changing an unweighted
  // course total even though the group's displayed percentage stays 100%.
  const maxPoints = originalMaxPoints || Math.max(...pointed.map(entry => entry.possible));
  const tolerance = 1 / (2 * keepCount * maxPoints ** 2);
  let ratio = (lower + upper) / 2;
  let retained = choose(ratio);
  while (upper - lower >= tolerance) {
    const current = totals(retained);
    const residual = fixedTotals.earned + current.earned - ratio * (fixedTotals.possible + current.possible);
    if (residual < 0) upper = ratio;
    else lower = ratio;
    const midpoint = (lower + upper) / 2;
    if (midpoint === lower || midpoint === upper) break;
    ratio = midpoint;
    retained = choose(ratio);
  }
  return retained;
}

// Calculate one assignment group's score using the user's current what-if values.
function scoredAssignments(assignments, values, rules = {}) {
  const scored = assignments
    .filter((assignment) => !assignment.omitted && !assignment.excused)
    .flatMap((assignment) => {
      const value = numericScore(values[assignment.id]);
      if (value === null) return [];

      const possible = Math.max(numericScore(assignment.points) ?? 0, 0);
      return [{
        assignment,
        possible,
        // Canvas can award extra credit above the maximum, or negative
        // adjustments. Neither the official score nor a what-if should clamp it.
        earned: value,
      }];
    });

  const neverDrop = new Set((rules.neverDrop || []).map(String));
  const eligible = scored.filter(entry => !neverDrop.has(String(entry.assignment.id)));
  const fixed = scored.filter(entry => neverDrop.has(String(entry.assignment.id)));
  const lowestDropCount = Math.min(
    Math.max(Math.floor(Number(rules.dropLowest) || 0), 0),
    Math.max(eligible.length - 1, 0),
  );
  const requestedHighest = Math.max(Math.floor(Number(rules.dropHighest) || 0), 0);
  // Canvas ignores highest-drop rules that would consume all remaining work.
  const highestDropCount = lowestDropCount + requestedHighest >= eligible.length ? 0 : requestedHighest;
  const maxPoints = Math.max(0, ...scored.map(entry => entry.possible));
  const afterLowest = keepForGroupGrade(eligible, fixed, eligible.length - lowestDropCount, true, maxPoints);
  const keptAfterLowest = new Set(afterLowest);
  const kept = new Set(keepForGroupGrade(afterLowest, fixed, afterLowest.length - highestDropCount, false, maxPoints));
  const dropped = new Set([
    ...eligible.filter(entry => !keptAfterLowest.has(entry)),
    ...afterLowest.filter(entry => !kept.has(entry)),
  ].map(entry => entry.assignment.id));

  return {
    counted: scored.filter((entry) => !dropped.has(entry.assignment.id)),
    droppedAssignmentIds: [...dropped],
  };
}

export function calculateGroupGrade(assignments, values, rules = {}) {
  const { counted: scored, droppedAssignmentIds } = scoredAssignments(assignments, values, rules);
  const earned = scored.reduce((total, entry) => total + entry.earned, 0);
  const possible = scored.reduce((total, entry) => total + entry.possible, 0);

  return {
    earned,
    possible,
    percent: possible ? (earned / possible) * 100 : null,
    droppedAssignmentIds,
  };
}

// Return raw earned/possible totals for the group summary table.
export function groupPointTotals(assignments, values, rules = {}) {
  return scoredAssignments(assignments, values, rules).counted.reduce(
    (totals, entry) => ({
      earned: totals.earned + entry.earned,
      possible: totals.possible + entry.possible,
    }),
    { earned: 0, possible: 0 },
  );
}

// Avoid trailing decimals for whole point values.
export function formatPoints(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

// Format a numeric percentage while retaining at most two useful decimal places.
export function formatPercent(value) {
  const number = numericScore(value);
  if (number === null) return "—";
  const rounded = Number(number.toFixed(2));
  return `${Number.isInteger(rounded) ? Math.round(number) : number.toFixed(2)}%`;
}

// Apply the project's conventional plus/minus grading thresholds.
export function gradeLetterForPercent(percent) {
  if (percent >= 93) return "A";
  if (percent >= 90) return "A−";
  if (percent >= 87) return "B+";
  if (percent >= 83) return "B";
  if (percent >= 80) return "B−";
  if (percent >= 77) return "C+";
  if (percent >= 73) return "C";
  if (percent >= 70) return "C−";
  if (percent >= 67) return "D+";
  if (percent >= 65) return "D";
  return "F";
}

// Calculate the overall projected grade from all groups containing scored work.
export function calculateCourseGrade(course, values) {
  const results = course.groups
    .map((group) => ({
      ...calculateGroupGrade(group.assignments, values, group.rules),
      weight: Math.max(numericScore(group.weight) ?? 0, 0),
    }));

  if (course.weighted) {
    const weighted = results.filter(group => group.possible > 0);
    const weightTotal = weighted.reduce((total, group) => total + group.weight, 0);
    if (!weightTotal) return null;
    const earnedWeight = weighted.reduce((total, group) => total + Number(group.percent.toFixed(2)) * group.weight, 0);
    return Number((earnedWeight / (weightTotal < 100 ? weightTotal : 100)).toFixed(2));
  }

  const earned = results.reduce((total, group) => total + group.earned, 0);
  const possible = results.reduce((total, group) => total + group.possible, 0);
  return possible > 0 ? Number(((earned / possible) * 100).toFixed(2)) : null;
}

// Canvas is authoritative for the unedited grade, including custom letter
// scales, grading periods and overrides that assignment data alone cannot infer.
export function courseGradeDisplay(course, calculatedPercent, hasWhatIfChanges) {
  const reported = Object.hasOwn(course, 'grade');
  const percent = hasWhatIfChanges || !reported ? calculatedPercent : numericScore(course.grade);
  // The assignment payload does not contain every course's letter thresholds.
  // Keep Canvas's current letter; percentage-only what-ifs avoid inventing one.
  const letter = percent === null || hasWhatIfChanges ? null
    : !hasWhatIfChanges && reported && course.letter ? course.letter : gradeLetterForPercent(percent);
  return { percent, letter, label: hasWhatIfChanges ? 'Projected grade' : reported ? 'Canvas grade' : 'Calculated grade' };
}

// Refresh real scores without discarding deliberate what-if edits or manually
// added assignments. Removed Canvas assignments must not linger in the values.
export function mergeWhatIfValues(previous, next, current, readOnlyIds = []) {
  const merged = {};
  const readOnly = new Set(readOnlyIds.map(String));
  for (const [id, value] of Object.entries(next)) {
    const edited = !readOnly.has(id) && Object.hasOwn(previous, id) && String(current[id] ?? '') !== String(previous[id] ?? '');
    merged[id] = edited ? current[id] : value;
  }
  for (const [id, value] of Object.entries(current)) {
    if (!Object.hasOwn(previous, id) && !Object.hasOwn(next, id)) merged[id] = value;
  }
  return merged;
}
