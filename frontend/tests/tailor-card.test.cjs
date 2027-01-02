const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const {renderToStaticMarkup} = require("react-dom/server");

// Load the same history mapper and view used by the page without mounting a router.
const source = fs.readFileSync(require.resolve("../app/copilot/page.tsx"), "utf8");
const compiled = ts.transpileModule(source + "\nexport { TailorCard, JobImportCard, restoreMessage };", {
  fileName: "page.tsx",
  compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX},
}).outputText;
const page = {};
vm.runInNewContext(compiled, {
  exports: page,
  require: id => id === "react/jsx-runtime" ? require(id) : id === "next/link" ? {default: "a"} : {},
});
const render = run => renderToStaticMarkup(page.TailorCard({run}));

test("restored tailoring runs link to their own saved version", () => {
  const message = page.restoreMessage({
    artifact_refs: [{type:"run.linked", workflow_type:"tailor_resume", run_id:"r"}],
  });
  assert.equal(message.tailorRunId, "r");
  const result = {saved_resume:{id:"version", job_match_id:"job", name:"Engineering"}};
  assert.match(render({status:"succeeded", events:[], result}), /href="\/jobs\/job\?resume=version"/);
  assert.doesNotMatch(render({status:"failed", events:[], result}), /href=/);
  assert.match(render({status:"succeeded", events:[]}), /No resume was saved/);
});

test("active tailoring shows progress only from the current attempt", () => {
  const events = [{event_type:"compile", payload:{attempt:1, message:"Old step"}}];
  const run = {status:"running", attempt_count:2, events};
  assert.doesNotMatch(render(run), /Old step/);
  events.push({event_type:"store", payload:{attempt:2, message:"Saving PDF"}});
  assert.match(render(run), /Saving PDF/);
  assert.match(render({...run,status:"cancelled"}), /cancelled/);
});

test("workspace links keep both the conversation and the selected resume version", () => {
  const run = {status:"succeeded", events:[], result:{job_id:"job", saved_resume:{id:"v1", job_match_id:"job"}}};
  const props = {run, conversationId:"a&b"};
  assert.match(renderToStaticMarkup(page.TailorCard(props)), /href="\/jobs\/job\?resume=v1&amp;from=chat&amp;conversation=a%26b"/);
  assert.match(renderToStaticMarkup(page.JobImportCard(props)), /href="\/jobs\/job\?from=chat&amp;conversation=a%26b"/);
});
