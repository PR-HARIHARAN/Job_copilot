const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(require.resolve("../lib/api.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function client(packet, status = "running", fetchOverride) {
  const api = {};
  vm.runInNewContext(compiled, {
    exports: api, Headers, TextDecoder, process: { env: {} },
    require: () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }),
    setTimeout: fn => fn(),
    fetch: fetchOverride ?? (async url => url.endsWith("/api/runs/fixture")
      ? Response.json({ run: { id: "fixture", status, result: { jobs_found: 0 } } })
      : new Response(packet ? "id: 1\ndata: " + JSON.stringify(packet) + "\n\n" : "",
          { headers: { "X-Run-Id": "fixture" } })),
  });
  return api;
}

for (const [method, field] of [["listResumes", "resumes"], ["listJobSummaries", "jobs"]]) {
  test(method + " consumes all compact pages and deduplicates overlapping rows", async () => {
    const offsets = [];
    const api = client(null, undefined, async url => {
      const {searchParams, pathname} = new URL(url);
      assert.equal(pathname, "/api/" + field);
      if (field === "jobs") assert.equal(searchParams.get("compact"), "true");
      const offset = Number(searchParams.get("offset"));
      offsets.push(offset);
      const rows = offset === 0
        ? Array.from({length:100}, (_,i)=>({id:String(i)}))
        : [{id:"99"},{id:"100"}];
      return Response.json({[field]:rows,has_more:offset===0});
    });
    const rows = await api[method]();
    assert.equal(rows.length, 101);
    assert.equal(rows.at(-1).id, "100");
    assert.deepEqual(offsets, [0,100]);
  });
}

test("answers refresh follows the cursor without reloading the entire job", async () => {
  const paths = [];
  const api = client(null, undefined, async url => {
    const {pathname, search} = new URL(url);
    paths.push(pathname+search);
    return Response.json(search ? {answers:[{id:"b",updated_at:"2026-01-01"}]} :
      {answers:[{id:"a",updated_at:"2026-02-01"}],next_answer_id:"a"});
  });
  const answers = await api.listJobAnswers("job");
  assert.equal(answers[0].id, "b");
  assert.equal(answers.length, 2);
  assert.deepEqual(paths, ["/api/jobs/job/answers","/api/jobs/job/answers?after_id=a"]);
});

const done = { step: "complete", status: "done" };
for (const step of ["error", "cancelled"]) {
  test(step + " never reports success", async () => {
    await assert.rejects(client({ step, message: "Stopped" }).streamPipelineRun(assert.fail), /Stopped/);
  });
}

test("a dropped stream requires confirmation from the saved run", async () => {
  await assert.rejects(client(null).streamPipelineRun(assert.fail), /confirm completion/);
  const events = [];
  await client(null, "succeeded").streamPipelineRun(event => events.push(event));
  assert.equal(events.length, 1);
  assert.equal(events[0].jobs_found, 0);
});

test("completion requires the requested saved records", async () => {
  const api = client(done);
  await assert.rejects(api.streamManualJobSubmission({}, assert.fail), /No job was saved/);
  await assert.rejects(api.streamTailorResume("id", [], [], assert.fail), /No resume was saved/);
  await assert.rejects(client({ ...done, saved_items: [{}] }).streamGitHubImport(
    { repos: [{}, {}] }, assert.fail), /not imported/);
});

test("successful manual import delivers the saved job once", async () => {
  const ids = [];
  await client({ ...done, job: { id: "job" } }).streamManualJobSubmission({}, e => ids.push(e.job.id));
  assert.deepEqual(ids, ["job"]);
});

test("an interrupted chat cannot finish on a partial token", async () => {
  await assert.rejects(client({ type: "token", token: "Hi" }).streamJobChat({}, () => {}), /interrupted/);
});
