const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const { renderToStaticMarkup } = require("react-dom/server");

function load(file, dependencies = {}) {
  const source = fs.readFileSync(require.resolve(file), "utf8");
  const compiled = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  vm.runInNewContext(compiled.outputText, {
    exports, URL, require: id => dependencies[id] ?? require(id),
  });
  return exports;
}

const { ScreenedPostings } = load("../components/ScreenedPostings.tsx", {
  "./JobSourceCard": load("../components/JobSourceCard.tsx"),
});
const render = postings => renderToStaticMarkup(ScreenedPostings({ postings }));

test("other postings start collapsed and preserve reasons and both destinations", () => {
  assert.equal(render([]), "");
  const html = render([{
    company: "Example", verdict: "location", reason: "On-site only",
    url: "https://example.org/jobs/42", discovery_source_url: "https://linkedin.com/posts/42",
  }]);
  assert.match(html, /^<details[^>]*><summary[^>]*>.*Other postings.*<span>1<\/span>/);
  assert.doesNotMatch(html, /<details[^>]* open/);
  assert.match(html, /Location mismatch.*On-site only/);
  for (const url of ["https://example.org/jobs/42", "https://linkedin.com/posts/42"]) {
    assert.ok(html.includes('href="' + url + '" target="_blank" rel="noopener noreferrer"'));
  }
});

test("missing posting links use the source first, then an explicit search for named listings", () => {
  const html = render([{ company: "Example", verdict: "closed", discovery_source_url: "https://x.com/jobs/42" }]);
  assert.match(html, /href="https:\/\/x.com\/jobs\/42"/);
  assert.doesNotMatch(html, /Apply on site|Search Google/);
  const legacy = render([{ company: "A & B", verdict: "role" }]);
  assert.ok(legacy.includes("https://www.google.com/search?q=A%20%26%20B%20careers"));
  assert.match(legacy, /Original link unavailable.*Search Google/);
  assert.doesNotMatch(render([{ company: "", verdict: "listing" }]), /href=/);
});

test("unsafe URLs and embedded credentials never become posting links", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,test", "https://user:pass@example.org"]) {
    assert.doesNotMatch(render([{ company: "Example", verdict: "unsafe", url }]), /href=/);
  }
});
