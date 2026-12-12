import { resetCanvasSync, startCanvasAutoRefresh } from "./utils/canvasSync";
import { observeAuthSession } from "./utils/authSession";
import { numericScore } from "../supabase/functions/_shared/gradeData.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readNavigation, useHistoryState, useNavigationScroll, writeNavigation } from "./utils/navigation";
import {
  connectCanvasAccount,
  deleteMoofieAccount,
  disconnectCanvasAccount,
  loadCanvasDashboard,
} from "./canvasApi";
import { PublicNav, SignedInNav, SiteFooter } from "./components/SiteChrome";
import { CanvasLink } from "./components/CanvasLink";
import { isSupabaseConfigured, supabase } from "./supabase";
import {
  clearDashboardCache,
  readDashboardCache,
  sanitizeDashboard,
  writeDashboardCache,
} from "./utils/dashboardCache";
import {
  calculateCourseGrade,
  calculateGroupGrade,
  courseAssignmentCounts,
  courseGradeDisplay,
  formatCourseUpdatedAt,
  formatDueDate,
  formatPercent,
  formatPoints,
  getAssignmentList,
  gradeTone,
  groupPointTotals,
  mergeWhatIfValues,
} from "./utils/gradebook";

// Canvas wraps the useful course name in term and section metadata, such as
// "F26-CSE 030 01". Keep that metadata out of the visible course label.
function formatCourseDisplayName(name) {
  return String(name ?? "")
    .trim()
    .replace(/^[A-Z]\d{2}-/i, "")
    .replace(/\s+\d{2}$/, "");
}

function getCourseTermLabel(name) {
  const match = String(name ?? "").trim().match(/^([FSUW])(\d{2})-/i);
  if (!match) return null;

  const terms = { F: "Fall", S: "Spring", U: "Summer", W: "Winter" };
  return `${terms[match[1].toUpperCase()]} 20${match[2]}`;
}

function completedAssignmentsStorageKey(userId) {
  return `moofie-completed-assignments:${userId}`;
}

function assignmentKey(courseId, assignmentId) {
  return `${courseId}:${assignmentId}`;
}

function readCompletedAssignments(userId) {
  if (!userId) return new Set();

  try {
    const saved = JSON.parse(
      window.localStorage.getItem(completedAssignmentsStorageKey(userId)) ||
        "[]",
    );
    return new Set(Array.isArray(saved) ? saved.map(String) : []);
  } catch {
    return new Set();
  }
}

function writeCompletedAssignments(userId, completed) {
  if (!userId) return;
  try {
    window.localStorage.setItem(
      completedAssignmentsStorageKey(userId),
      JSON.stringify([...completed]),
    );
  } catch {
    // The checkbox still works for this session if browser storage is blocked.
  }
}

function RefreshFeedback({ feedback }) {
  if (feedback.phase === "idle") return null;

  const label = {
    pulling: "Pull to refresh",
    ready: "Release to refresh",
    refreshing: "Refreshing grades",
    done: "Grades refreshed",
    error: "Refresh failed",
  }[feedback.phase];

  return (
    <div
      className={`refresh-feedback ${feedback.phase}`}
      role="status"
      aria-label={label}
      style={{ "--pull-progress": Math.min(feedback.distance / 64, 1) }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {feedback.phase === "done" ? (
          <path d="m6.5 12.5 3.5 3.5 7.5-8" />
        ) : feedback.phase === "error" ? (
          <path d="m8 8 8 8m0-8-8 8" />
        ) : (
          <>
            <path d="M19 7v5h-5" />
            <path d="M18.2 12a7 7 0 1 0-1.5 5" />
          </>
        )}
      </svg>
    </div>
  );
}

// Authentication screen: starts Google OAuth and explains required consent.
function AuthScreen() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function signIn() {
    if (!isSupabaseConfigured) {
      setError("Add your Supabase URL and publishable key to .env.local first.");
      return;
    }

    setLoading(true);
    setError("");

    const { error: authError } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: window.location.origin,
      },
    });

    if (authError) {
      setError(authError.message);
      setLoading(false);
    }
  }

  return (
    <main className="access-page landing-page" id="top">
      <PublicNav label="Landing page navigation" />

      <section className="access-layout access-hero">
        <div className="access-copy">
          <h1>
            Connect to <span>CatCourses</span>
          </h1>

          <p>
            Sign in to Moofie, then connect your CatCourses account to access
            your courses on multiple devices.
          </p>
        </div>

        <div className="access-form auth-form">
          <div className="form-heading">
            <span>Moofie account</span>
            <span>Required</span>
          </div>

          {error && <div className="error">{error}</div>}

          <button
            className="submit-button"
            type="button"
            onClick={signIn}
            disabled={loading}
          >
            {loading ? (
              "Opening Google…"
            ) : (
              <span className="google-button-content">
                <svg viewBox="0 0 18 18" aria-hidden="true">
                  <path fill="#4285F4" d="M17.64 9.205c0-.638-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.797 2.715v2.258h2.909c1.702-1.567 2.684-3.875 2.684-6.613Z" />
                  <path fill="#34A853" d="M9 18c2.43 0 4.468-.806 5.956-2.182l-2.909-2.258c-.806.54-1.835.859-3.047.859-2.344 0-4.328-1.585-5.037-3.714H.956v2.332A9 9 0 0 0 9 18Z" />
                  <path fill="#FBBC05" d="M3.963 10.705A5.41 5.41 0 0 1 3.682 9c0-.592.102-1.167.281-1.705V4.963H.956A9 9 0 0 0 0 9c0 1.452.347 2.827.956 4.037l3.007-2.332Z" />
                  <path fill="#EA4335" d="M9 3.58c1.322 0 2.508.455 3.441 1.346l2.582-2.582C13.464.891 11.426 0 9 0A9 9 0 0 0 .956 4.963l3.007 2.332C4.672 5.165 6.656 3.58 9 3.58Z" />
                </svg>
                <span>Sign in with Google</span>
              </span>
            )}
          </button>

          <div className="auth-form-notes">
            <p className="auth-consent">
              By continuing, you agree to Moofie&apos;s{" "}
              <a href="/terms">Terms of Service</a> and{" "}
              <a href="/privacy">Privacy Policy</a>.
            </p>
          </div>
        </div>
      </section>

      <section className="about-section" id="about">
        <a className="homepage-learn-more" href="/about">
          Learn more about Moofie →
        </a>
      </section>
    </main>
  );
}

// Connection screen: collects the Canvas instance URL and a temporary token.
function ConnectScreen({ onConnect, onSignOut, onDeleteAccount, replacing = false, onCancel }) {
  const [canvasUrl, setCanvasUrl] = useState(
    "https://catcourses.ucmerced.edu",
  );
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function connect(event) {
    event.preventDefault();
    setLoading(true);
    setError("");

    try {
      const dashboard = await connectCanvasAccount(canvasUrl, token);
      setToken("");
      onConnect(dashboard);
    } catch (requestError) {
      setError(requestError.message || "Moofie could not connect.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="access-page connect-page">
      <PublicNav label="Connection page navigation" />

      <section className="access-layout">
        <div className="access-copy">
          <h1>
            {replacing ? "Update your " : "Connect to "}<span>CatCourses</span>{replacing ? " token" : ""}
          </h1>
          <p>
            {replacing
              ? "Canvas rejected the saved credential. Your existing connection stays stored until an active CatCourses token is validated successfully."
              : "Use the same Moofie account to access your connected gradebook on multiple devices."}
          </p>
        </div>

        <form className="access-form" onSubmit={connect}>
          <label>
            Canvas URL
            <input
              type="url"
              value={canvasUrl}
              onChange={(event) => setCanvasUrl(event.target.value)}
              required
            />
          </label>

          <label>
            Personal access token
            <div className="token-field">
              <input
                type={showToken ? "text" : "password"}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                required
              />
              <button
                type="button"
                onClick={() => setShowToken((current) => !current)}
              >
                {showToken ? "Hide" : "Show"}
              </button>
            </div>
          </label>

          {error && <div className="error">{error}</div>}

          <button className="submit-button" disabled={loading}>
            {loading ? (replacing ? "Checking Canvas" : "Connecting") : replacing ? "Validate and update token" : "Open gradebook"}
          </button>
          {replacing && <button className="text-button" type="button" onClick={onCancel} disabled={loading}>Cancel token update</button>}

          <details>
            <summary>How do I create a token?</summary>
            <ol>
              <li>Open CatCourses and go to Account → Settings.</li>
              <li>Find Approved Integrations.</li>
              <li>
                Select New Access Token and choose the maximum expiration period
                (90 days).
              </li>
            </ol>
          </details>

          <button className="text-button" type="button" onClick={onSignOut}>
            Sign out of Moofie
          </button>

          <button
            className="text-button danger-action"
            type="button"
            onClick={onDeleteAccount}
          >
            Delete Moofie account
          </button>
        </form>
      </section>
    </main>
  );
}

// Dashboard summary: calculate global upcoming/missing counts and expose filters.
function GradeSummary({ courses, activeFilter, completed, onToggle }) {
  const isCompleted = ({ course, assignment }) =>
    completed.has(assignmentKey(course.id, assignment.id));
  const upcoming = getAssignmentList(courses, "upcoming").filter(
    (item) => !isCompleted(item),
  );
  const missing = getAssignmentList(courses, "missing").filter(
    (item) => !isCompleted(item),
  );
  const past = getAssignmentList(courses, "past");

  return (
    <div className="grade-summary" aria-label="Assignment summary">
      <button
        className={
          activeFilter === "upcoming"
            ? "summary-card is-active"
            : "summary-card"
        }
        type="button"
        onClick={() => onToggle("upcoming")}
        aria-pressed={activeFilter === "upcoming"}
        title="Show upcoming assignments"
      >
        <span className="summary-icon" aria-hidden="true">
          ↗
        </span>

        <span className="summary-copy">
          <span>Upcoming</span>
          <small>assignments</small>
        </span>

        <strong>{upcoming.length}</strong>
      </button>

      <button
        className={
          activeFilter === "missing"
            ? "summary-card missing is-active"
            : "summary-card missing"
        }
        type="button"
        onClick={() => onToggle("missing")}
        aria-pressed={activeFilter === "missing"}
        title="Show missing assignments"
      >
        <span className="summary-icon" aria-hidden="true">
          !
        </span>

        <span className="summary-copy">
          <span>Missing</span>
          <small>assignments</small>
        </span>

        <strong>{missing.length}</strong>
      </button>

      <button
        className={
          activeFilter === "past"
            ? "summary-card past is-active"
            : "summary-card past"
        }
        type="button"
        onClick={() => onToggle("past")}
        aria-pressed={activeFilter === "past"}
        title="Show past assignments"
      >
        <span className="summary-icon" aria-hidden="true">
          ✓
        </span>

        <span className="summary-copy">
          <span>Past</span>
          <small>assignments</small>
        </span>

        <strong>{past.length}</strong>
      </button>
    </div>
  );
}

function AssignmentLink({ assignment, className, children }) {
  return <CanvasLink url={assignment.manual ? null : assignment.htmlUrl} className={className}>{children}</CanvasLink>;
}

function AssignmentPreview({
  type,
  items,
  completed,
  onToggleCompleted,
}) {
  if (!type) return null;

  const title = {
    upcoming: "Upcoming this week",
    missing: "Missing assignments",
    past: "Past assignments",
  }[type];

  return (
    <section className="assignment-preview" aria-label={title}>
      <div className="assignment-preview-heading">
        <h2>{title}</h2>
      </div>

      {items.length === 0 ? (
        <div className="assignment-preview-empty">
          <div>
            <strong>
              {type === "upcoming"
                ? "Your schedule is clear"
                : type === "past"
                  ? "No past assignments"
                  : "All caught up"}
            </strong>
            <p>
              {type === "upcoming"
                ? "You have no assignments due in the next seven days."
                : type === "past"
                  ? "Past assignments will appear here after their due day."
                  : "You have no missing assignments. Nice work."}
            </p>
          </div>
        </div>
      ) : (
        <div className="assignment-preview-list">
          {items.map(({ course, assignment }) => {
            const key = assignmentKey(course.id, assignment.id);
            const isManuallyDone = completed.has(key);
            const isSubmitted = Boolean(assignment.submitted);
            const isChecked = isManuallyDone || isSubmitted;
            const isCrossed = isManuallyDone || (type === "past" && isSubmitted);
            const status = isSubmitted
              ? "Submitted"
              : assignment.missing
                ? "Missing"
                : isManuallyDone
                  ? "Done"
                  : null;
            const details = (
              <>
                <span>{formatCourseDisplayName(course.name)}</span>
                <strong>{assignment.title}</strong>
                <div className="assignment-preview-meta">
                  <small>Due {formatDueDate(assignment.dueAt)}</small>
                  {status && (
                    <span
                      className={`assignment-status-pill ${status.toLowerCase()}`}
                    >
                      {status}
                    </span>
                  )}
                </div>
              </>
            );

            return (
              <div
                className={
                  isCrossed
                    ? "assignment-preview-item is-completed"
                    : "assignment-preview-item"
                }
                key={key}
              >
                <button
                  className="assignment-complete-toggle"
                  type="button"
                  role="checkbox"
                  aria-checked={isChecked}
                  aria-label={
                    isSubmitted
                      ? `${assignment.title} was submitted`
                      : `Mark ${assignment.title} ${
                          isManuallyDone ? "not finished" : "finished"
                        }`
                  }
                  disabled={isSubmitted}
                  onClick={() => onToggleCompleted(course.id, assignment)}
                >
                  <span className="assignment-complete-mark" aria-hidden="true">
                  {isChecked && (
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="m3.5 8 3 3 6-6" />
                    </svg>
                  )}
                  </span>
                </button>

                <AssignmentLink assignment={assignment} className="assignment-preview-copy">
                  {details}
                </AssignmentLink>

                <b aria-hidden="true">›</b>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function GradesHome({
  data,
  user,
  openCourse,
  onNavigate,
  refreshFeedback,
  disconnect,
  signOut,
  deleteAccount,
}) {
  const [activeFilter, setActiveFilter] = useHistoryState("moofieGradeFilter", null);
  const [completedAssignments, setCompletedAssignments] = useState(() =>
    readCompletedAssignments(user?.id),
  );
  const [calendarDayVersion, setCalendarDayVersion] = useState(0);
  const termLabel = data.courses
    .map((course) => getCourseTermLabel(course.name))
    .find(Boolean);

  const previewItems = activeFilter
    ? getAssignmentList(data.courses, activeFilter).filter(
        ({ course, assignment }) =>
          activeFilter !== "missing" ||
          !completedAssignments.has(assignmentKey(course.id, assignment.id)),
      )
    : [];

  useEffect(() => {
    setCompletedAssignments(readCompletedAssignments(user?.id));
  }, [user?.id]);

  useEffect(() => {
    const nextDay = new Date();
    nextDay.setHours(24, 0, 0, 50);
    const timeoutId = window.setTimeout(
      () => setCalendarDayVersion((current) => current + 1),
      nextDay.getTime() - Date.now(),
    );
    return () => window.clearTimeout(timeoutId);
  }, [calendarDayVersion]);

  useEffect(() => {
    const assignmentKeys = new Set(
      data.courses.flatMap((course) =>
        (course.assignments || []).map((assignment) =>
          assignmentKey(course.id, assignment.id),
        ),
      ),
    );
    setCompletedAssignments((current) => {
      const next = new Set(
        [...current].filter((key) => assignmentKeys.has(key)),
      );
      if (next.size === current.size) return current;
      writeCompletedAssignments(user?.id, next);
      return next;
    });
  }, [data.courses, user?.id]);

  function toggleCompleted(courseId, assignment) {
    const key = assignmentKey(courseId, assignment.id);
    setCompletedAssignments((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCompletedAssignments(user?.id, next);
      return next;
    });
  }

  function toggleFilter(nextFilter) {
    setActiveFilter((current) => (current === nextFilter ? null : nextFilter));
  }

  return (
    <main
      className={`grades-shell pull-${refreshFeedback.phase}`}
      style={{ "--page-pull": `${refreshFeedback.distance}px` }}
    >
      <RefreshFeedback feedback={refreshFeedback} />
      <SignedInNav
        activeView="grades"
        data={data}
        user={user}
        onNavigate={onNavigate}
        disconnect={disconnect}
        signOut={signOut}
        deleteAccount={deleteAccount}
      />

      <section className="grades-content">
        <div className="grades-heading">
          <div>
            <p className="eyeline">
              {data.profile.short_name || data.profile.name}
            </p>
            <h1>My grades</h1>
          </div>

          <GradeSummary
            activeFilter={activeFilter}
            completed={completedAssignments}
            courses={data.courses}
            onToggle={toggleFilter}
          />
        </div>

        <AssignmentPreview
          completed={completedAssignments}
          items={previewItems}
          type={activeFilter}
          onToggleCompleted={toggleCompleted}
        />

        {data.courses.length === 0 ? (
          <div className="empty-card">
            <div>
              <h2>No active courses</h2>
              <p>Your active Canvas courses will appear here when available.</p>
            </div>
          </div>
        ) : (
          <section className="courses-section">
            <div className="courses-heading">
              <div className="courses-heading-label">
                <span>Courses</span>
                {termLabel && <span>· {termLabel}</span>}
              </div>
              <span className="courses-count">{data.courses.length} courses</span>
            </div>

            <div className="grade-list">
              {data.courses.map((course) => {
                const counts = courseAssignmentCounts(course);
                const visibleUpcoming = getAssignmentList([course], "upcoming")
                  .filter(
                    ({ assignment }) =>
                      !completedAssignments.has(
                        assignmentKey(course.id, assignment.id),
                      ),
                  ).length;

                return (
                  <button
                    className="grade-card"
                    key={course.id}
                    onClick={() => openCourse(course.id)}
                    aria-label={`Open ${formatCourseDisplayName(course.name)}`}
                    title={`Open ${formatCourseDisplayName(course.name)}`}
                  >
                    <div className="course-copy">
                      <span className="course-update">
                        {formatCourseUpdatedAt(course)}
                      </span>

                      <h2>{formatCourseDisplayName(course.name)}</h2>

                      <p className="course-meta">
                        {counts.total}{" "}
                        {counts.total === 1 ? "assignment" : "assignments"}
                        {" · "}
                        {visibleUpcoming} upcoming
                      </p>
                    </div>
                    <div className="course-grade">
                      <strong
                        className={`grade-letter ${gradeTone(course.letter)}`}
                      >
                        {course.letter || "—"}
                      </strong>

                      {course.grade !== null &&
                        course.grade !== undefined &&
                        Number.isFinite(Number(course.grade)) && (
                          <span className="grade-percent">
                            ({formatPercent(Number(course.grade))})
                          </span>
                        )}
                    </div>

                    <span className="chevron" aria-hidden="true">
                      ›
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </section>
    </main>
  );
}

// Public project pages are static React content wrapped in the shared site chrome.
function AboutPage() {
  const [openPreview, setOpenPreview] = useState(false);

  return (
    <main className="legal-page about-index-page">
      <PublicNav label="About page navigation" />
      <section className="writing-index">
        <header className="writing-index-header">
          <h1>About</h1>
        </header>

        <a className="writing-entry-card" href="/about/why-i-built-moofie">
          <div className="writing-entry-image">
            <img src="/pic.png" alt="Pixel-art city landscape used by Moofie" />
          </div>
          <div className="writing-entry-copy">
            <div className="writing-entry-meta">
              <time dateTime="2026-08-12">August 12, 2026</time>
            </div>
            <h2>Why I Built Moofie?</h2>
            <p>
              A rant about the ideas, frustrations, and decisions behind the
              project.
            </p>
          </div>
          <span className="writing-entry-number">Entry 01</span>
        </a>

        <section className="about-page-overview">
          <div className="about-intro">
            <h2>What is Moofie?</h2>
            <p>
              Moofie turns your CatCourses data into a focused gradebook that
              makes your grades, deadlines, missing work, and course progress
              easier to understand at a glance.
            </p>
          </div>
          <div className="about-grid about-page-features about-index-features">
            <article className="about-card">
              <h3>See what matters</h3>
              <p>
                Review current grades, upcoming work, and missing assignments
                from one dashboard.
              </p>
            </article>
            <article className="about-card">
              <h3>Plan ahead</h3>
              <p>
                Test future scores and add what-if assignments before making
                decisions about your coursework.
              </p>
            </article>
          </div>
          <div className="product-preview-grid">
            <figure className="product-preview">
              <div className="product-preview-bar" aria-hidden="true">
                <span /><span /><span />
                <small>Moofie gradebook preview</small>
              </div>
              <button
                className="product-preview-image"
                type="button"
                onClick={() => setOpenPreview(true)}
                aria-label="Enlarge Moofie gradebook preview"
              >
                <img
                  src="/moofie-dashboard-preview.png"
                  alt="Moofie dashboard preview showing four sample courses and grades"
                />
              </button>
            </figure>
          </div>
        </section>
      </section>

      {openPreview && (
        <div
          className="preview-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Enlarged Moofie preview"
          onClick={() => setOpenPreview(false)}
        >
          <img
            src="/moofie-dashboard-preview.png"
            alt="Enlarged Moofie dashboard preview"
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}
    </main>
  );
}

function AboutEntryPage() {
  return (
    <main className="legal-page about-page">
      <PublicNav label="About page navigation" />

      <section className="about-story">
        <article className="journal-entry">
          <time className="journal-date" dateTime="2026-08-12">August 12, 2026</time>
          <h1>Why I Built Moofie?</h1>
          <p><strong>I feel like most of my time has gone into calculating my grades than actually earning them.</strong></p>
          <p>I had a certain routine I created in my first year at the university. Open up CatCourses. Click on a course. Scroll through the gradebook. Forget what I was looking for. Scroll back up. Locate the assignment I am looking for. Open a different course. Repeat the whole process all over again.</p>
          <p>Finding one specific assignment in the gradebook felt like digging through a junk yard and hoping I recognized what I came for.</p>
          <p>At some point, I would remember about the calendar.</p>
          <p>Then I'd open that too.</p>

          <p>CatCourses was never particularly bad at any of these things. <strong>The only problem was that the information I cared about existed everywhere except where I wanted it.</strong> My grades lived in one place, upcoming assignments in another, missing work somewhere in a list I'd inevitably scroll past, and the syllabus held the secret formula explaining what any of those numbers actually meant.</p>
          <p>Most of the time it was irritating. During the finals week it turned into a scientific experiment.</p>

          <p>I'd search "grade calculator" on Google, select the first page I believed to be trustworthy, and keep it open next to the syllabus for the course I was taking. Exams: 40%. Homework: 20%. Projects: 25%. Final: 15%. Then I'd go back to CatCourses, and look for my scores in each of those categories, transfer those numbers over, and finally add a hypothetical final exam score.</p>
          <div className="journal-questions">
            <p>What do I need for an A?</p>
            <p>Change it to another number.</p>
            <p>What if I got an 87?</p>
            <p>Change it again.</p>
            <p>How about getting an 82?</p>
          </div>
          <p>Then I would realize that I was taking more than one class and would have to repeat the process several times more.</p>
          <p>There was something profoundly absurd about spending twenty minutes calculating how much one needed to earn in class when I could be studying during this period. Nevertheless, I repeated this process because for me, knowing where I stand makes everything else easier.</p>
          <p>It gives me an idea on how my grade looks like before I input another assignment or exam. It gives me an idea on how much I have to score on a future assignment to keep my grade or to achieve another.</p>
          <p><strong>I didn't want more information but wanted the information I already had to make sense.</strong></p>

          <p>I started asking friends how they kept track of everything. Their systems weren't much better. Some bounced between CatCourses and the calendar. Some checked individual classes every day. Some used Coursicle to catch assignments they'd missed elsewhere. Others had spreadsheets, calculators, or some combination of all of them.</p>
          <p>Apparently we'd all independently invented different solutions to the same inconvenience. My friends started recognizing the same problems, and the project stopped feeling quite as personal. I tried out various extensions as well.</p>
          <p>Some came very close but they still weren't good enough and didn't solve the problems we had. One made grades nicer to see but didn't have the ability to add assignments. Another would have a nice dashboard for assignments, but made the grades dashboard horrendous. I still ended up switching between my tabs, syllabi, and calculators.</p>
          <p><strong>At some point, maintaining my system for keeping track of school started feeling like another class.</strong></p>

          <p>I've always had a habit of noticing little problems like this. A button that should take only one click but needs three. Information that is available but hard to find. A recurring process that everyone has accepted as normal. After I see something similar, I start wondering what I could do differently and whether I could fix it with code.</p>
          <p><strong>So I opened VS Code.</strong></p>
          <p>I wanted to create a page that would allow me to open my laptop and answer several embarrassing simple questions instantly:</p>
          <div className="journal-questions">
            <p>What grade do I gave?</p>
            <p>What else do I have to do?</p>
            <p>What have I already done?</p>
            <p>What will happen if I get 73 for the final exam?</p>
          </div>
          <p>These questions became the foundation of everything else.</p>

          <p>Courses didn't need to hide behind separate pages. Assignments didn't need to become a scavenger hunt. Upcoming and missing work should look obviously different. A what-if grade shouldn't require reconstructing an entire syllabus inside some calculator every time curiosity gets the better of me.</p>
          <p>CatCourses has to be everything. It has to handle announcements, modules, discussions, files, instructor tools, submissions, and a hundred other things that make a learning management system function.</p>
          <p>Moofie doesn't have that responsibility. It can be selfish. It can care disproportionately about the few things I open CatCourses for every day: what I have, what I owe, and where I'm headed.</p>
          <p>That's the distinction I've come to like most.</p>
          <p>CatCourses is the default.</p>
          <p><strong>Moofie is the custom skin.</strong></p>
          <p>The process of making this web app took me several weeks. It took a lot of learning, tutorials, understanding, and debugging to create Moofie. However, even if it ends up being useless, at least I can be proud of myself for taking a shot and trying to fix an issue that is not just mine alone but also belonged to many other people.</p>

          <p>Moofie focuses on viewing grades and trying what-if scores. I use CatCourses for course content and submitting work.</p>
          <p>I suppose that problems like these help me expand my creativity through building.</p>
          <p>Not the kind born from sitting down and asking what should I build?</p>

          <p>The kind that starts when something ordinary bothers you just enough that you start becoming aware and noticing it. You notice the extra clicks. You observe the repeated searches. You become aware of the small inconveniences that nobody seems to think about that has become normal.</p>
          <p>Instead of placing that in the list of usual things, you start to use your editor.</p>
          <p><strong>Sometimes, people don’t realize certain problems they face until someone points them out.</strong></p>
          <a className="journal-try-link" href="/">Try Moofie</a>
        </article>
      </section>
    </main>
  );
}

function LegalPage({ type }) {
  const privacy = type === "privacy";

  return (
    <main className="legal-page">
      <PublicNav label={`${privacy ? "Privacy" : "Terms"} page navigation`} />

      <article className="legal-content">
        <p className="legal-kicker">Last updated {privacy ? 'September 12, 2026' : 'August 13, 2026'}</p>
        <h1>{privacy ? "Privacy Policy" : "Terms of Service"}</h1>

        {privacy ? (
          <>
            <p>
              Moofie is a student-built tool for UC Merced students. It is not
              an official UC Merced or Instructure service.
            </p>

            <h2>Information Moofie uses</h2>
            <p>
              Moofie uses your name, email, Google account ID, and profile
              information to sign you in. If you connect Canvas, it also uses
              your CatCourses URL, encrypted Canvas token, and the course,
              assignment, submission, due-date, score, grade, announcement,
              module, page, and file metadata needed to show your courses.
              Course files are linked from Canvas rather than copied into
              Moofie. Basic request and error details may be processed for
              security and reliability.
            </p>

            <h2>How it is used</h2>
            <p>
              This information is used only to provide, secure, and improve
              Moofie. Moofie does not sell your information, use it for ads, or
              use Google or Canvas data to train AI models. What-if changes are
              temporary and are never saved to Canvas.
            </p>

            <h2>Storage</h2>
            <p>
              Supabase stores your account and encrypted Canvas connection.
              Recent gradebook data may remain in your browser for up to 15
              minutes and is cleared when you sign out. Your Google password is
              never shared with or stored by Moofie.
            </p>

            <h2>Reliability reports</h2>
            <p>
              While you are signed in, Moofie automatically reports technical failure
              categories to help identify broken page loads and previews. Reports
              contain the app area, error category, preview type, and mobile or
              desktop layout. They exclude names, grades, course content, file names,
              URLs, error text, and Canvas tokens. Reports are aggregated without a
              user identifier. A separate private account counter limits report
              volume. Old counts and reports are cleaned up when new reports arrive,
              after one day and 30 days respectively. Ordinary hosting logs may
              separately contain network request metadata.
            </p>

            <h2>Sharing</h2>
            <p>
              Moofie shares information only with Supabase, Google, and Canvas
              as needed to run the service, or when required for security or by
              law. Its use of information from Google APIs follows the{" "}
              <a
                href="https://developers.google.com/terms/api-services-user-data-policy"
                rel="noreferrer"
                target="_blank"
              >
                Google API Services User Data Policy
              </a>
              , including its Limited Use requirements.
            </p>

            <h2>Your choices and deletion</h2>
            <p>
              You can disconnect Canvas, delete your account, revoke Google
              access, or clear browser storage at any time. Disconnecting Canvas permanently deletes the connection from the active database. Deleting your account permanently deletes your account and Canvas connection from the active database.
            </p>
            <p>
              Deleted information may remain temporarily in backups or security
              logs until removed under the applicable retention schedules.
            </p>

            <h2>Age</h2>
            <p>
              Moofie is for college students and is not directed to children
              under 13. Do not share your account or Canvas token.
            </p>

            <h2>Contact</h2>
            <p>
              For questions, privacy requests, or deletion requests, email{" "}
              <a href="mailto:moofieapp@gmail.com">moofieapp@gmail.com</a>.
            </p>
          </>
        ) : (
          <>
            <p>By using Moofie, you agree to these terms.</p>

            <h2>Using Moofie</h2>
            <p>
              Moofie is an unofficial student-built gradebook and what-if tool.
              Connect only accounts and records you are allowed to access. Keep
              your account and Canvas token private, and follow applicable laws
              and university rules.
            </p>

            <h2>Acceptable use</h2>
            <p>
              Do not misuse, scrape, reverse engineer, disrupt, overload, or
              attempt unauthorized access to Moofie or another person&apos;s data.
            </p>

            <h2>Grades</h2>
            <p>
              Moofie is not an official academic record. Grades and what-if
              results may be delayed, incomplete, or calculated differently.
              Check Canvas, your syllabus, and your instructor before making
              academic decisions.
            </p>

            <h2>Service</h2>
            <p>
              Moofie depends on Google, Supabase, UC Merced, and Instructure.
              It may change, stop working, or become unavailable. Moofie is
              provided &quot;as is&quot; without guarantees. To the extent allowed by
              law, Moofie and its developer are not responsible for academic
              decisions, lost data, interruptions, or reliance on its results.
            </p>

            <h2>Your account</h2>
            <p>
              You may disconnect Canvas or delete your account at any time.
              Moofie may restrict accounts that misuse the service.
            </p>

            <h2>Contact</h2>
            <p>
              These terms may change as Moofie changes. For questions, email{" "}
              <a href="mailto:moofieapp@gmail.com">moofieapp@gmail.com</a>.
            </p>
          </>
        )}

      </article>
    </main>
  );
}

// Course detail screen: render Canvas assignments and calculate temporary what-if grades.
export function CourseDetails({
  course,
  data,
  user,
  onNavigate,
  refreshFeedback,
  disconnect,
  signOut,
  deleteAccount,
}) {
  const initialValues = useMemo(
    () =>
      Object.fromEntries(
        course.groups
          .flatMap((group) => group.assignments)
          .map((assignment) => [assignment.id, assignment.excused || assignment.graded === false ? "" : numericScore(assignment.earned) ?? ""]),
      ),
    [course],
  );

  const [values, setValues] = useState(initialValues);
  const [manualAssignments, setManualAssignments] = useState({});
  const [collapsedGroups, setCollapsedGroups] = useState({});
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [addingGroupId, setAddingGroupId] = useState(null);
  const [newAssignment, setNewAssignment] = useState({
    title: "",
    points: "",
  });
  const previousBaseline = useRef({ courseId: course.id, values: initialValues });
  useEffect(() => {
    const previous = previousBaseline.current;
    previousBaseline.current = { courseId: course.id, values: initialValues };
    if (previous.courseId !== course.id) {
      setValues(initialValues);
      setManualAssignments({});
      setAddingGroupId(null);
    } else {
      const excusedIds = course.groups.flatMap(group => group.assignments).filter(assignment => assignment.excused).map(assignment => assignment.id);
      setValues(current => mergeWhatIfValues(previous.values, initialValues, current, excusedIds));
    }
  }, [initialValues, course.id]);

  const groups = useMemo(
    () =>
      course.groups.map((group) => ({
        ...group,
        assignments: [
          ...group.assignments,
          ...(manualAssignments[group.id] || []),
        ],
      })),
    [course.groups, manualAssignments],
  );

  const projected = calculateCourseGrade({ ...course, groups }, values);
  const groupSummaries = groups.map((group) => {
    const assignments = group.assignments.filter(
      (assignment) => !assignment.omitted,
    );

    return {
      group,
      assignments,
      grade: calculateGroupGrade(assignments, values, group.rules),
      totals: groupPointTotals(assignments, values, group.rules),
    };
  });
  const coursePointTotals = groupSummaries.reduce(
    (total, summary) => ({
      earned: total.earned + summary.totals.earned,
      possible: total.possible + summary.totals.possible,
    }),
    { earned: 0, possible: 0 },
  );
  const hasManualAssignments = Object.values(manualAssignments).some(
    (assignments) => assignments.length > 0,
  );
  const hasEditedScores = Object.entries(initialValues).some(
    ([assignmentId, initialValue]) =>
      String(values[assignmentId] ?? "") !== String(initialValue ?? ""),
  );
  const hasWhatIfChanges = hasManualAssignments || hasEditedScores;
  const displayedGrade = courseGradeDisplay(course, projected, hasWhatIfChanges);
  const baselineCalculatedGrade = useMemo(() => calculateCourseGrade(course, initialValues), [course, initialValues]);
  const hasGradeDifference = Object.hasOwn(course, 'grade') && numericScore(course.grade) !== baselineCalculatedGrade;

  function startAdding(groupId) {
    setAddingGroupId(groupId);
    setNewAssignment({ title: "", points: "" });
  }

  function addAssignment(event, groupId) {
    event.preventDefault();

    const title = newAssignment.title.trim();
    const points = Number(newAssignment.points);

    if (!title || !Number.isFinite(points) || points <= 0) return;

    const id = `manual-${groupId}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;

    const assignment = {
      id,
      title,
      points,
      earned: null,
      dueAt: null,
      htmlUrl: null,
      omitted: false,
      excused: false,
      manual: true,
    };

    setManualAssignments((current) => ({
      ...current,
      [groupId]: [...(current[groupId] || []), assignment],
    }));

    setValues((current) => ({ ...current, [id]: "" }));
    setAddingGroupId(null);
    setNewAssignment({ title: "", points: "" });
  }

  function resetWhatIf() {
    setValues(initialValues);
    setManualAssignments({});
    setAddingGroupId(null);
    setNewAssignment({ title: "", points: "" });
  }

  function removeAssignment(groupId, assignmentId) {
    setManualAssignments((current) => ({
      ...current,
      [groupId]: (current[groupId] || []).filter(
        (assignment) => assignment.id !== assignmentId,
      ),
    }));

    setValues((current) => {
      const next = { ...current };
      delete next[assignmentId];
      return next;
    });
  }

  function toggleGroup(groupId) {
    setCollapsedGroups((current) => ({
      ...current,
      [groupId]: !current[groupId],
    }));
  }

  return (
    <main
      className={`grades-shell pull-${refreshFeedback.phase}`}
      style={{ "--page-pull": `${refreshFeedback.distance}px` }}
    >
      <RefreshFeedback feedback={refreshFeedback} />
      <SignedInNav
        activeView="grades"
        data={data}
        user={user}
        onNavigate={onNavigate}
        disconnect={disconnect}
        signOut={signOut}
        deleteAccount={deleteAccount}
      />

      <section className="details-content">
        <header className="course-header">
          <div>
            {getCourseTermLabel(course.name) && (
              <p>{getCourseTermLabel(course.name)}</p>
            )}
            <h1>{formatCourseDisplayName(course.name)}</h1>
          </div>

          <div className="large-grade">
            <strong>
              {displayedGrade.percent === null
                ? "—"
                : (
                    <>
                      {displayedGrade.letter && <span>{displayedGrade.letter}</span>}
                      <span>{formatPercent(displayedGrade.percent)}</span>
                    </>
                  )}
            </strong>
            <span className="projected-label">{displayedGrade.label}</span>
          </div>
        </header>

        <section className="assignments-section">
          <div className="section-title">
            <div>
              <h2>Grades</h2>
              <p>
                Edit a score or add a future assignment to test your grade.
              </p>
            </div>

            <button onClick={resetWhatIf}>Reset what-if grades</button>
          </div>

          {hasWhatIfChanges && (
            <div className="what-if-notice">
              <span>What-if changes are active.</span>
            </div>
          )}

          <section className="grade-overview" aria-labelledby="grade-summary-title">
            <div className="grade-overview-heading">
              <h3 id="grade-summary-title">Grade summary</h3>
              <button type="button" className="grade-summary-toggle" aria-expanded={summaryExpanded} aria-controls="grade-category-breakdown" onClick={() => setSummaryExpanded(open => !open)}>
                {summaryExpanded ? "Hide categories" : `Show ${groupSummaries.length} ${groupSummaries.length === 1 ? "category" : "categories"}`}
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d={summaryExpanded ? "m5 12 5-5 5 5" : "m5 8 5 5 5-5"} /></svg>
              </button>
            </div>
            <div className="grade-overview-table">
              <div id="grade-category-breakdown" hidden={!summaryExpanded}>
              <div className="grade-overview-row headings" aria-hidden="true">
                <span>Category</span>
                <span>Grade</span>
                <span>Total points</span>
              </div>
              {groupSummaries.map(({ group, grade, totals }) => (
                <div className="grade-overview-row" key={group.id}>
                  <strong>{group.name}</strong>
                  <span>
                    {grade.percent === null
                      ? "—"
                      : formatPercent(grade.percent)}
                  </span>
                  <span>
                    {formatPoints(totals.earned)} /{" "}
                    {formatPoints(totals.possible)} pts
                  </span>
                </div>
              ))}
              </div>

              <div className="grade-overview-row overall">
                <strong>Overall</strong>
                <span>
                  {displayedGrade.percent === null
                    ? "—"
                    : `${displayedGrade.letter ? `${displayedGrade.letter}  ` : ""}${formatPercent(displayedGrade.percent)}`}
                </span>
                <span>
                  {hasGradeDifference && "Calculated: "}
                  {formatPoints(coursePointTotals.earned)} /{" "}
                  {formatPoints(coursePointTotals.possible)} pts
                </span>
              </div>
            </div>
            {hasGradeDifference && <p className="grade-source-note">Canvas reports the current grade. Its grade differs from the available assignment calculation, so what-if grades are estimates.</p>}
          </section>

          <h3 className="assignment-groups-title">Assignment groups</h3>
          <div className="assignment-groups-grid">
          {groupSummaries.map(({ group, assignments, totals, grade: groupGrade }) => {
            const isCollapsed = Boolean(collapsedGroups[group.id]);
            const droppedIds = new Set(groupGrade.droppedAssignmentIds);

            return (
              <div className="assignment-group" key={group.id}>
                <div className="group-label">
                  <div>
                    <h3>{group.name}</h3>
                    {course.weighted && (
                      <span>{group.weight}% of grade</span>
                    )}
                    {(group.rules?.dropLowest > 0 ||
                      group.rules?.dropHighest > 0) && (
                      <p className="group-drop-rule">
                        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="M6 10h8" /></svg>
                        <strong>
                        {group.rules.dropLowest > 0 &&
                          (group.rules.dropLowest === 1 ? "Drops the lowest score" : `Drops the ${group.rules.dropLowest} lowest scores`)}
                        {group.rules.dropLowest > 0 &&
                          group.rules.dropHighest > 0 &&
                          " · "}
                        {group.rules.dropHighest > 0 &&
                          (group.rules.dropHighest === 1 ? "Drops the highest score" : `Drops the ${group.rules.dropHighest} highest scores`)}
                        </strong>
                      </p>
                    )}
                  </div>
                  <button
                    className="collapse-group"
                    type="button"
                    onClick={() => toggleGroup(group.id)}
                    aria-expanded={!isCollapsed}
                    aria-controls={`group-${group.id}`}
                  >
                    {isCollapsed ? "Show" : "Hide"}
                  </button>
                </div>

                {!isCollapsed && (
                  <div id={`group-${group.id}`}>
                <div className="assignment-table">
                  {assignments.length === 0 ? (
                    <p className="no-assignments">
                      No assignments in this group yet.
                    </p>
                  ) : (
                    assignments.map((assignment) => (
                      <div className={`assignment-row${droppedIds.has(assignment.id) ? " is-dropped" : ""}`} key={assignment.id}>
                        <div>
                          <AssignmentLink assignment={assignment} className="assignment-name assignment-name-button">
                            {assignment.title}
                          </AssignmentLink>
                          {droppedIds.has(assignment.id) && (
                            <span className="assignment-drop-note" id={`drop-${group.id}-${assignment.id}`}>
                              <strong>Dropped</strong> · Not counted in projected grade
                            </span>
                          )}

                          <span className="assignment-details">
                            {assignment.excused && <span className="status-pill">Excused</span>}
                            <span>
                              {assignment.manual
                                ? "What-if assignment"
                                : formatDueDate(assignment.dueAt)}
                            </span>

                            {!assignment.manual && !assignment.excused && initialValues[assignment.id] === "" && values[assignment.id] === "" && (
                              <span className="status-pill ungraded">Ungraded</span>
                            )}

                            {assignment.missing ? (
                              <span className="status-pill missing">Missing</span>
                            ) : assignment.late ? (
                              <span className="status-pill late">Late</span>
                            ) : assignment.submitted ? (
                              <span className="status-pill submitted">
                                Submitted
                              </span>
                            ) : null}

                            {!assignment.manual &&
                              String(values[assignment.id] ?? "") !==
                                String(initialValues[assignment.id] ?? "") && (
                                <span className="edited-pill">Edited</span>
                              )}
                          </span>
                        </div>

                        <div className="score-input">
                          <input
                            type="number"
                            aria-label={`Score for ${assignment.title}`}
                            aria-describedby={droppedIds.has(assignment.id) ? `drop-${group.id}-${assignment.id}` : undefined}
                            step="any"
                            disabled={assignment.excused}
                            value={values[assignment.id]}
                            placeholder={assignment.excused ? "EX" : "—"}
                            onChange={(event) =>
                              setValues((current) => ({
                                ...current,
                                [assignment.id]: event.target.value,
                              }))
                            }
                          />

                          <span>
                            / {formatPoints(Number(assignment.points) || 0)}
                          </span>

                          {assignment.manual && (
                            <button
                              className="remove-assignment"
                              type="button"
                              onClick={() =>
                                removeAssignment(group.id, assignment.id)
                              }
                              aria-label={`Remove ${assignment.title}`}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="group-total-row">
                  <strong>{droppedIds.size ? `Total after ${droppedIds.size} ${droppedIds.size === 1 ? "drop" : "drops"}` : "Total"}</strong>
                  <span className="group-grade">
                    {groupGrade.percent === null
                      ? "—"
                      : formatPercent(groupGrade.percent)}
                  </span>
                  <span className="group-points">
                    {formatPoints(totals.earned)} /{" "}
                    {formatPoints(totals.possible)} pts
                  </span>
                </div>

                {addingGroupId === group.id ? (
                  <form
                    className="add-assignment-form"
                    onSubmit={(event) => addAssignment(event, group.id)}
                  >
                    <input
                      type="text"
                      value={newAssignment.title}
                      onChange={(event) =>
                        setNewAssignment((current) => ({
                          ...current,
                          title: event.target.value,
                        }))
                      }
                      placeholder="Assignment name"
                      required
                    />

                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={newAssignment.points}
                      onChange={(event) =>
                        setNewAssignment((current) => ({
                          ...current,
                          points: event.target.value,
                        }))
                      }
                      placeholder="Total pts"
                      required
                    />

                    <button type="submit">Add assignment</button>

                    <button
                      className="cancel-add"
                      type="button"
                      onClick={() => setAddingGroupId(null)}
                    >
                      Cancel
                    </button>

                    <small>
                      This only affects your Moofie what-if grade.
                    </small>
                  </form>
                ) : (
                  <button
                    className="add-assignment-button"
                    type="button"
                    onClick={() => startAdding(group.id)}
                  >
                    + Add assignment
                  </button>
                )}
                  </div>
                )}
              </div>
            );
          })}
          </div>
        </section>
      </section>
    </main>
  );
}

// Shared loading and confirmation overlays.
function AppLoading() {
  return (
    <main className="grades-shell app-loading" aria-label="Loading gradebook">
      <header className="topbar">
        <div className="skeleton skeleton-wordmark" />
        <div className="skeleton skeleton-action" />
      </header>

      <section className="grades-content">
        <div className="skeleton-heading-row" aria-hidden="true">
          <div>
            <div className="skeleton skeleton-eyeline" />
            <div className="skeleton skeleton-title" />
          </div>
          <div className="skeleton-summary-list">
            <div className="skeleton skeleton-summary" />
            <div className="skeleton skeleton-summary" />
          </div>
        </div>

        <div className="skeleton skeleton-section-label" aria-hidden="true" />

        <div className="skeleton-card-list" aria-hidden="true">
          {[0, 1, 2].map((item) => (
            <div className="skeleton-card" key={item}>
              <div>
                <div className="skeleton skeleton-line-short" />
                <div className="skeleton skeleton-line-wide" />
                <div className="skeleton skeleton-line-medium" />
              </div>
              <div className="skeleton skeleton-grade" />
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}

function AccountActionDialog({ action, busy, error, onCancel, onConfirm }) {
  if (!action) return null;

  const content = {
    disconnect: {
      eyebrow: "Canvas connection",
      title: "Disconnect Canvas?",
      description:
        "Your saved Canvas connection and token will be removed. You can reconnect later to view your gradebook again.",
      confirm: "Disconnect Canvas",
    },
    signout: {
      eyebrow: "Moofie account",
      title: "Sign out?",
      description:
        "You’ll be signed out of Moofie on this device. Your Canvas connection will stay saved to your account.",
      confirm: "Sign out",
    },
    delete: {
      eyebrow: "Permanent action",
      title: "Delete your account?",
      description:
        "This permanently deletes your Moofie account, Canvas connection, and stored token. This cannot be undone.",
      confirm: "Delete account",
    },
  }[action];

  return (
    <div
      className="action-dialog-backdrop"
      role="presentation"
      onMouseDown={busy ? undefined : onCancel}
    >
      <section
        className="action-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="action-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <p className="action-dialog-eyebrow">{content.eyebrow}</p>
        <h2 id="action-dialog-title">{content.title}</h2>
        <p>{content.description}</p>
        {error && <div className="action-dialog-error">{error}</div>}
        <div className="action-dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            className="action-dialog-confirm"
            type="button"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "Working…" : content.confirm}
          </button>
        </div>
      </section>
    </div>
  );
}

// Authenticated application controller: restore sessions, load data, and choose a screen.
function GradebookApp() {
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [data, setData] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [dashboardError, setDashboardError] = useState("");
  const [credentialRejected, setCredentialRejected] = useState(false);
  const [updatingToken, setUpdatingToken] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useHistoryState("moofieCourse", null);
  const [, setActiveView] = useHistoryState("moofieView", "grades");
  useNavigationScroll();
  const [accountAction, setAccountAction] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [refreshFeedback, setRefreshFeedback] = useState({
    phase: "idle",
    distance: 0,
  });
  const refreshRequestRef = useRef(null);
  const [accountRevision, setAccountRevision] = useState(0);
  const accountRevisionRef = useRef(0);
  const refreshFeedbackActiveRef = useRef(false);
  const refreshFeedbackTimeoutRef = useRef(null);
  const pullStartRef = useRef(null);
  const pullDistanceRef = useRef(0);

  function openCourse(courseId) {
    writeNavigation({ moofieView: "grades", moofieCourse: courseId });
  }

  function navigate() {
    const nextView = "grades";
    const current = readNavigation();
    if (current.moofieView === nextView && !current.moofieCourse) return;
    writeNavigation({
      moofieView: nextView,
      moofieCourse: null,
    });
  }

  const refreshDashboard = useCallback(async (showFeedback = false) => {
    const userId = session?.user?.id;
    if (!userId) return false;
    const revision = accountRevisionRef.current;

    if (showFeedback) {
      window.clearTimeout(refreshFeedbackTimeoutRef.current);
      refreshFeedbackActiveRef.current = true;
      setRefreshFeedback({ phase: "refreshing", distance: 88 });
    }

    if (!refreshRequestRef.current) {
      const operation = (async () => {
        try {
          const dashboard = await loadCanvasDashboard();
          if (revision !== accountRevisionRef.current) return false;
          const nextData = sanitizeDashboard(
            dashboard?.connected === false ? null : dashboard,
          );
          setData(nextData);
          setDashboardError("");
          setCredentialRejected(false);
          writeDashboardCache(userId, nextData);
          return true;
        } catch (error) {
          if (revision !== accountRevisionRef.current) return false;
          setDashboardError(error.message || "Canvas could not be reached. Moofie will retry automatically.");
          setCredentialRejected(error.code === "CANVAS_CREDENTIAL_REJECTED");
          return false;
        } finally {
          if (revision === accountRevisionRef.current) refreshRequestRef.current = null;
        }
      })();
      refreshRequestRef.current = operation;
    }

    const success = await refreshRequestRef.current;
    if (revision !== accountRevisionRef.current) return false;
    pullDistanceRef.current = 0;

    if (showFeedback) {
      setRefreshFeedback({
        phase: success ? "done" : "error",
        distance: 88,
      });
      refreshFeedbackTimeoutRef.current = window.setTimeout(() => {
        refreshFeedbackActiveRef.current = false;
        setRefreshFeedback({ phase: "idle", distance: 0 });
      }, 700);
    }

    return success;
  }, [session?.user?.id, accountRevision]);

  useEffect(() => {
    if (!session?.user?.id) return;
    const stop = credentialRejected ? () => {} : startCanvasAutoRefresh(() => refreshDashboard());
    const manual = () => refreshDashboard(true);
    window.addEventListener("moofie:refresh", manual);
    return () => { stop(); window.removeEventListener("moofie:refresh", manual); };
  }, [session?.user?.id, refreshDashboard, credentialRejected]);

  useEffect(
    () => () => window.clearTimeout(refreshFeedbackTimeoutRef.current),
    [],
  );

  useEffect(() => {
    if (!session || !data) return;

    function atTop() {
      return window.scrollY <= 0 && document.documentElement.scrollTop <= 0;
    }

    function startPull(event) {
      if (
        event.touches.length !== 1 ||
        !atTop() ||
        refreshFeedbackActiveRef.current ||
        event.target instanceof Element && event.target.closest('button, a, input, select, textarea, summary, [role="checkbox"], [contenteditable="true"]')
      ) return;
      pullDistanceRef.current = 0;
      pullStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }

    function movePull(event) {
      if (pullStartRef.current === null || event.touches.length !== 1) return;
      const movement = event.touches[0].clientY - pullStartRef.current.y;
      const horizontal = Math.abs(event.touches[0].clientX - pullStartRef.current.x);
      if (movement < -12 || horizontal > Math.max(12, Math.abs(movement)) || !atTop()) {
        pullStartRef.current = null;
        pullDistanceRef.current = 0;
        refreshFeedbackActiveRef.current = false;
        setRefreshFeedback({ phase: "idle", distance: 0 });
        return;
      }
      if (movement < 12) return;
      refreshFeedbackActiveRef.current = true;
      event.preventDefault();
      const distance = Math.min(movement * 0.45, 120);
      pullDistanceRef.current = distance;
      setRefreshFeedback({
        phase: distance >= 64 ? "ready" : "pulling",
        distance,
      });
    }

    function finishPull(event) {
      if (pullStartRef.current === null) return;
      const shouldRefresh = event.type !== "touchcancel" && pullDistanceRef.current >= 64;
      pullStartRef.current = null;
      if (shouldRefresh) refreshDashboard(true);
      else {
        pullDistanceRef.current = 0;
        refreshFeedbackActiveRef.current = false;
        setRefreshFeedback({ phase: "idle", distance: 0 });
      }
    }

    window.addEventListener("touchstart", startPull, { passive: true });
    window.addEventListener("touchmove", movePull, { passive: false });
    window.addEventListener("touchend", finishPull, { passive: true });
    window.addEventListener("touchcancel", finishPull, { passive: true });
    return () => {
      window.removeEventListener("touchstart", startPull);
      window.removeEventListener("touchmove", movePull);
      window.removeEventListener("touchend", finishPull);
      window.removeEventListener("touchcancel", finishPull);
    };
  }, [data, refreshDashboard, session]);

  useEffect(() => {
    if (!supabase) {
      setAuthReady(true);
      return;
    }

    return observeAuthSession(supabase.auth,
      (nextSession, accountChanged, previousUserId) => {
        setSession(nextSession);
        if (accountChanged) {
          resetCanvasSync();
          accountRevisionRef.current++;
          setAccountRevision(accountRevisionRef.current);
          refreshRequestRef.current = null;
          setDashboardError("");
          setCredentialRejected(false);
          setUpdatingToken(false);
          const cache = nextSession ? readDashboardCache(nextSession.user.id) : { found: false, data: null };
          setData(cache.data);
          setRestoring(Boolean(nextSession && !cache.found));
          if (!nextSession || previousUserId !== undefined) {
            setSelectedCourseId(null);
            setActiveView("grades");
          }
          if (!nextSession) clearDashboardCache();
        }

        setAuthReady(true);
      },
    );
  }, []);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;

    const cache = readDashboardCache(session.user.id);
    if (cache.found) setData(cache.data);
    else setRestoring(true);

    refreshDashboard()
      .then((success) => {
        if (!cancelled && !success && !cache.found) setData(null);
      })
      .finally(() => { if (!cancelled) setRestoring(false); });
    return () => { cancelled = true; };
  }, [refreshDashboard, session?.user?.id]);

  function disconnect() {
    setActionError("");
    setAccountAction("disconnect");
  }

  function signOut() {
    setActionError("");
    setAccountAction("signout");
  }

  function deleteAccount() {
    setActionError("");
    setAccountAction("delete");
  }

  async function confirmAccountAction() {
    setActionBusy(true);
    setActionError("");
    try {
      if (accountAction === "disconnect") {
        await disconnectCanvasAccount();
        writeDashboardCache(session.user.id, null);
        setData(null);
        setSelectedCourseId(null);
        setActiveView("grades");
      } else if (accountAction === "signout") {
        clearDashboardCache();
        await supabase?.auth.signOut();
      } else if (accountAction === "delete") {
        await deleteMoofieAccount();
        clearDashboardCache();
        setData(null);
        setSelectedCourseId(null);
        setActiveView("grades");
        await supabase?.auth.signOut({ scope: "local" });
      }
      setAccountAction(null);
    } catch (requestError) {
      setActionError(
        requestError.message || "Moofie could not complete this action.",
      );
    } finally {
      setActionBusy(false);
    }
  }

  function withAccountDialog(content) {
    return (
      <>
        {content}
        <AccountActionDialog
          action={accountAction}
          busy={actionBusy}
          error={actionError}
          onCancel={() => setAccountAction(null)}
          onConfirm={confirmAccountAction}
        />
      </>
    );
  }

  if (!authReady || (restoring && !data)) return <AppLoading />;
  if (!session) return <AuthScreen />;
  if (credentialRejected && !updatingToken) return <main className="grade-load-error" role="alert"><h1>Canvas access needs attention</h1><p>{dashboardError}</p><p>Your saved connection has not been removed. Automatic checks are paused until Canvas access is restored.</p><button type="button" onClick={() => setUpdatingToken(true)}>Update Canvas token</button><button type="button" onClick={() => refreshDashboard()}>Check Canvas now</button></main>;
  if (!data && dashboardError && !updatingToken) return <main className="grade-load-error" role="alert"><h1>Canvas could not load yet</h1><p>{dashboardError}</p><p>Your connection has not been removed. Moofie will retry automatically.</p><button type="button" onClick={() => refreshDashboard()}>Check Canvas now</button></main>;

  if (!data || updatingToken) {
    return withAccountDialog(
      <ConnectScreen
        key={session.user.id}
        onConnect={(dashboard) => {
          if (accountRevision !== accountRevisionRef.current) return;
          setData(sanitizeDashboard(dashboard));
          writeDashboardCache(session.user.id, dashboard);
          setDashboardError("");
          setCredentialRejected(false);
          setUpdatingToken(false);
          setActiveView("grades");
        }}
        replacing={updatingToken}
        onCancel={() => setUpdatingToken(false)}
        onSignOut={signOut}
        onDeleteAccount={deleteAccount}
      />,
    );
  }

  const selectedCourse = data.courses.find(
    (course) => course.id === selectedCourseId,
  );
  const accountHandlers = { disconnect, signOut, deleteAccount };

  if (selectedCourse) {
    return withAccountDialog(
      <CourseDetails
        course={selectedCourse}
        data={data}
        user={session.user}
        refreshFeedback={refreshFeedback}
        onNavigate={navigate}
        {...accountHandlers}
      />
    );
  }

  return withAccountDialog(
    <GradesHome
      data={data}
      user={session.user}
      refreshFeedback={refreshFeedback}
      openCourse={openCourse}
      onNavigate={navigate}
      {...accountHandlers}
    />,
  );
}

// Resolve the small set of public routes without adding a router dependency.
function App() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  let page;

  if (path === "/privacy") page = <LegalPage type="privacy" />;
  else if (path === "/terms") page = <LegalPage type="terms" />;
  else if (path === "/about") page = <AboutPage />;
  else if (path === "/about/why-i-built-moofie") page = <AboutEntryPage />;
  else page = <GradebookApp />;

  return (
    <div className="app-frame">
      {page}
      <SiteFooter />
    </div>
  );
}

export default App;
