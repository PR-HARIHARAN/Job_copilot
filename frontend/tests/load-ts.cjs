const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

// Exercise the TS/TSX used by the app, with explicit substitutes for router and API dependencies.
module.exports = function load(file, dependencies = {}, globals = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(require.resolve(file), "utf8"), {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Error, URLSearchParams, ...globals, require: id => dependencies[id] ?? require(id),
  }, { filename: file });
  return exports;
};
