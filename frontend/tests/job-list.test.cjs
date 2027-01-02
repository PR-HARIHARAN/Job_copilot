const assert = require("node:assert/strict");
const test = require("node:test");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const load = require("./load-ts.cjs");

const policy = load("../lib/job-list.ts");
const deps = {
  "@/lib/api": {}, "@/lib/job-list": policy, "@/components/JobList.module.css": { default: {} },
  "@/components/JobSourceCard": { JobSourceCard: () => null }, "next/link": { default: "a" },
};
const { JobListFeedback } = load("../components/JobList.tsx", { ...deps, "./JobList.module.css": { default: {} } });

function render(file, state) {
  const page = load(file, { ...deps, "@/components/JobList": {
    JobListFeedback,
    useJobList: () => ({ jobs: [], search: "", filter: "all", view: "list", jobLink: () => ({}), ...state }),
  } });
  return renderToStaticMarkup(createElement(page.default));
}

const jobsPage = "../app/scraped/page.tsx";
const tracker = "../app/applications/page.tsx";
const jobs = Object.keys(policy.stageLabel).map(status => ({
  id: status, status, company: "Example", title: "Role-" + status, match_score: 80,
}));

test("only New and Saved jobs expose a bookmark and each change specifies the stage it saw", () => {
  const html = render(jobsPage, { jobs });
  assert.equal((html.match(/aria-label="Bookmark /g) || []).length, 2);
  for (const { status } of jobs) {
    const change = policy.bookmarkChange(status);
    if (["new", "saved"].includes(status)) {
      assert.equal(change.status, status === "new" ? "saved" : "new");
      assert.equal(change.expected_status, status);
      assert.ok(html.includes('aria-label="Bookmark Role-' + status + ' at Example"'));
    } else {
      assert.equal(change, null);
      assert.ok(!policy.nextStages(status).includes("saved"));
      assert.ok(html.includes('class="status-pill">' + policy.stageLabel[status] + '</span>'));
    }
  }
});

test("both Tracker layouts keep New out of Saved, with exact stages and attention counts", () => {
  for (const view of ["board", "list"]) {
    const html = render(tracker, { jobs, view });
    assert.doesNotMatch(html, /Role-new/);
    assert.match(html, /Needs you · 2/);
    for (const { status } of jobs.slice(1)) {
      assert.ok(html.includes('<strong>Example</strong><small>Role-' + status + '</small>'));
      assert.ok(html.includes('value="' + status + '" selected=""'));
    }
    const attention = render(tracker, { jobs, view, needsOnly: true });
    assert.match(attention, /Role-ready_to_apply/);
    assert.match(attention, /Role-saved/);
    assert.doesNotMatch(attention, /Role-new|Role-applied|Role-interview/);
  }
});

test("every stage remains reachable when the first application is saved", () => {
  const saved = jobs.find(job => job.status === "saved");
  for (const view of ["board", "list"]) {
    const html = render(tracker, { jobs: [saved], view });
    assert.doesNotMatch(html, /<option value="new"/);
    for (const key of ["saved", "ready_to_apply", "applied", "shortlisted", "interview", "offer", "closed", "rejected"]) {
      assert.ok(html.includes('<option value="' + key + '"'), key + " should be reachable");
    }
    if (view === "board") {
      assert.doesNotMatch(html, /aria-label="(Shortlisted|Rejected) jobs"/);
      const moved = render(tracker, { jobs: [{ ...saved, status: "shortlisted" }], view });
      assert.match(moved, /aria-label="Shortlisted jobs"/);
      assert.match(moved, /<option value="shortlisted" selected="">Shortlisted/);
    }
  }
});

test("loading, retry, first use and zero filter results are mutually exclusive", () => {
  for (const page of [jobsPage, tracker]) {
    const loading = render(page, { loading: true });
    assert.match(loading, /Loading jobs/);
    assert.doesNotMatch(loading, /No jobs yet|Your tracker is ready|Retry|Needs you · 0/);
    const failed = render(page, { loadError: "Unavailable" });
    assert.match(failed, /Unavailable.*Retry/);
    assert.doesNotMatch(failed, /No jobs yet|Your tracker is ready/);
    const empty = render(page, { jobs, search: "absent" });
    assert.match(empty, /No matching jobs|No jobs match/);
    assert.match(empty, /Clear filters/);
    assert.match(render(page, { jobs, search: "  example  " }), /Role-saved/);
  }
  assert.match(render(tracker, { jobs: [jobs[0]] }), /Your tracker is ready/);
  assert.match(render(jobsPage, {}), /No jobs yet/);
});

test("Tracker defaults to list on phones and respects an explicit view on any device", () => {
  assert.equal(policy.trackerView(null, true), "list");
  assert.equal(policy.trackerView(null, false), "board");
  assert.equal(policy.trackerView("board", true), "board");
  assert.equal(policy.trackerView("list", false), "list");
});

test("closing a role returns to its origin and never follows an arbitrary redirect", () => {
  const back = params => policy.jobReturnTarget("role", new URLSearchParams(params)).href;
  assert.equal(back("from=tracker"), "/applications?returnJob=role");
  assert.equal(back("from=jobs"), "/scraped?returnJob=role");
  assert.equal(back("from=chat&conversation=id%26x&resume=v"), "/copilot?conversation=id%26x&returnJob=role");
  assert.equal(back("from=https://example.org"), "/scraped");
  assert.equal(back(""), "/scraped");
});
