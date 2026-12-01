// What `pharo-agent-telemetry catalog` asks the Pharo tools, against a PLexus
// of the tests' own (stub-plexus): PLexus's tools and refusal codes, and,
// in a disposable image of each Pharo version, MCP's tools, the names it gives
// exception types and the words of its literals; and what it says and
// refuses.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const binary = path.join(root, "bin", "pharo-agent-telemetry.js");
const stub = path.join(root, "test", "stub-plexus", "cli.js");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

const mcpTools = [
  { name: "class_get", inputSchema: { type: "object", properties: { class: { type: "string" }, side: { type: "string", enum: ["instance", "classSide"] } } } },
  { name: "evaluate", inputSchema: { type: "object", properties: { code: { type: "string" }, timeoutSeconds: { type: "integer" } } } },
];

/** A copy of the example study, a stub configuration, and a way to run catalog on them. */
function scratch(configure, run) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pat-catalog-run-")));
  try {
    const studyDirectory = path.join(work, "study");
    fs.cpSync(path.join(root, "example"), studyDirectory, { recursive: true });
    const config = configure({
      version: "9.8.7",
      state: path.join(work, "state"),
      templates: { 10: "10.0", 11: "11.0", 12: "12.0", 13: "13.1", 14: "14.0", 15: "15.0" },
      mcp: {
        version: "9.9.9",
        tools: mcpTools,
        literals: ["CompileUndeclaredVariable", "dispatchedTool", "a sentence, not a name", "src/MCP"],
        exceptionTypes: Object.fromEntries(["10", "11", "12", "13", "14", "15"].map((each) => [each, ["Error", `OnlyIn${each}`, "not a class name"]])),
      },
    }, work);
    fs.writeFileSync(path.join(work, "stub.json"), JSON.stringify(config));
    const catalog = (...args) => spawnSync(process.execPath, [binary, "catalog", "--study", studyDirectory, "--plexus", stub, ...args], {
      encoding: "utf8",
      env: { ...process.env, STUB_PLEXUS: path.join(work, "stub.json"), OTEL_EXPORTER_OTLP_ENDPOINT: "http://operator.example", PLEXUS_SCOPE: "operators" },
    });
    const log = () => (fs.existsSync(path.join(work, "state", "log.jsonl")) ? fs.readFileSync(path.join(work, "state", "log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
    const images = () => (fs.existsSync(path.join(work, "state")) ? fs.readdirSync(path.join(work, "state")).filter((each) => each.endsWith(".image.json")) : []);
    return run({ work, studyDirectory, catalog, log, images, catalogFile: path.join(studyDirectory, "catalog.json") });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

test("catalog asks PLexus, then an image of each Pharo version the catalog was read in and each newer one, isolated, and says what changed", () => scratch((config) => ({ ...config, failing: ["12"] }), ({ catalog, log, images, catalogFile }) => {
  const before = readJson(catalogFile);
  const run = catalog();
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const written = readJson(catalogFile);
  assert.deepEqual(written.sets["MCP tools"], ["class_get", "evaluate"]);
  assert.deepEqual(written.sets["PLexus tools"], ["image_create", "image_list"]);
  // Words of the tools' names, arguments and enum values, and of the literals that have a name's shape.
  for (const word of ["class", "side", "instance", "timeout", "seconds", "image", "template", "interactive", "mode", "compile", "undeclared", "dispatched"]) assert.ok(written.sets["project words"].includes(word), word);
  for (const word of ["sentence", "src"]) assert.ok(!written.sets["project words"].includes(word), word);
  // The example was read in Pharo 10, 11, 12, 14 and 15: 12 fails, 13 was never read, 16 has no template.
  assert.deepEqual(written.images, ["MCP 9.9.9 in Pharo-10.0.0+stub (64 Bit)", "MCP 9.9.9 in Pharo-11.0.0+stub (64 Bit)", "MCP 9.9.9 in Pharo-14.0.0+stub (64 Bit)", "MCP 9.9.9 in Pharo-15.0.0+stub (64 Bit)"]);
  assert.deepEqual(written.sets["MCP exception classes"], ["Error", "OnlyIn10", "OnlyIn11", "OnlyIn14", "OnlyIn15"]);
  assert.match(run.stdout, /Left out of MCP exception classes, not of a class's shape: not a class name/);
  assert.deepEqual(written.sets["PLexus error codes"], ["invalid-name", "no-image-running", "no-such-image", "unknown-template"]);
  assert.deepEqual(written.releases, { MCP: "v9.9.9", PLexus: "v9.8.7" });
  assert.match(run.stdout, /Pharo 12: left out, plexus image create pharo12 .*did not take MCP/);
  assert.match(run.stdout, /What changed:\n {2}MCP: v4\.3\.1 -> v9\.9\.9\n {2}PLexus: v0\.21\.1 -> v9\.8\.7/);
  assert.match(run.stdout, new RegExp(`MCP tools: -${before.sets["MCP tools"].filter((each) => !["class_get", "evaluate"].includes(each)).length} \\(`));
  assert.match(run.stdout, /Next: `pharo-agent-telemetry generate`/);
  // Isolated: its own scope, nothing recorded, every tool asked for, nothing the operator set; and no image left.
  const calls = log();
  assert.ok(calls.every((each) => each.scope === "telemetrycatalog" && each.telemetry === "0"), JSON.stringify(calls[0]));
  assert.ok(calls.every((each) => JSON.stringify(each.tools) === JSON.stringify({ advertise: "*" })));
  const creates = calls.filter((each) => each.args[1] === "create");
  assert.deepEqual(creates.map((each) => each.args[2]), ["pharo10", "pharo11", "pharo12", "pharo14", "pharo15", "pharo16"]);
  assert.ok(creates.every((each) => each.args.includes("--disposable") && each.args.includes("--telemetry")));
  assert.deepEqual(images(), []);
}));

test("--pharo names the versions read, and one PLexus has no template of is said and left out", () => scratch((config) => ({ ...config, templates: { 14: "14.0", 15: "15.0" } }), ({ catalog, log, catalogFile }) => {
  const run = catalog("--pharo", "13-14");
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /Pharo 13: PLexus has no template of it; left out\./);
  assert.deepEqual(readJson(catalogFile).images, ["MCP 9.9.9 in Pharo-14.0.0+stub (64 Bit)"]);
  assert.deepEqual(log().filter((each) => each.args[1] === "create").map((each) => each.args[2]), ["pharo13", "pharo14"]);
  assert.match(catalog("--pharo", "fourteen").stderr, /give Pharo versions by their major, such as 10-15 or 10,12,14/);
}));

test("an MCP that does not list every tool, or name its exception types, is refused, and the catalog left as it was", () => {
  for (const [change, refusal] of [[{ everyTool: false }, /lists only the tools it advertises/], [{ exceptionTypes: undefined }, /does not name its exception types/]]) {
    scratch((config) => ({ ...config, mcp: { ...config.mcp, ...change } }), ({ catalog, images, catalogFile }) => {
      const before = fs.readFileSync(catalogFile, "utf8");
      const run = catalog("--pharo", "14");
      assert.equal(run.status, 1);
      assert.match(run.stdout, refusal);
      assert.match(run.stderr, /No image was read: the catalog is left as it was\./);
      assert.equal(fs.readFileSync(catalogFile, "utf8"), before);
      assert.deepEqual(images(), []);
    });
  }
});

test("a project's tools and words go in sets of its own, and the allowlist is told which it does not list", () => scratch((config, work) => {
  const checkout = path.join(work, "Widgets");
  fs.mkdirSync(checkout);
  return {
    ...config,
    projects: { [checkout]: { tools: [{ name: "widget_list", inputSchema: { type: "object", properties: { prefix: { type: "string" } } } }], packages: ["Widgets-MCP"], literals: ["WidgetNotFound"], failing: ["15"] } },
  };
}, ({ work, catalog, catalogFile }) => {
  const run = catalog("--pharo", "14,15", "--project", `Widgets=${path.join(work, "Widgets")}`);
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const written = readJson(catalogFile);
  assert.deepEqual(written.sets["Widgets tools"], ["widget_list"]);
  // PLexus adds the image argument to every tool it forwards.
  assert.deepEqual(written.sets["Widgets words"], ["found", "image", "list", "not", "prefix", "widget"]);
  assert.ok(!written.sets["MCP tools"].includes("widget_list"));
  assert.ok("Widgets" in written.releases);
  assert.match(run.stdout, /Pharo 15: Widgets did not load, and is not read there/);
  assert.match(run.stdout, /Widgets tools is not in the allowlist's published or grows/);
  assert.match(run.stdout, /Widgets words is not in the allowlist's vocabulary or grows/);
  assert.notEqual(catalog("--pharo", "14", "--project", `MCP=${work}`).status, 0, "MCP is read from --mcp");
}));

test("an allowlist that still holds PLexus error codes, or a PLexus that does not list them, is refused before any image is made", () => {
  scratch((config) => config, ({ studyDirectory, catalog, log }) => {
    const file = path.join(studyDirectory, "allowlist.json");
    const allowlist = readJson(file);
    fs.writeFileSync(file, JSON.stringify({ ...allowlist, sets: { ...allowlist.sets, "PLexus error codes": ["invalid-name"] } }));
    const run = catalog("--pharo", "14");
    assert.equal(run.status, 1);
    assert.match(run.stderr, /allowlist\.json holds PLexus error codes, which the catalog now reads from PLexus/);
    assert.deepEqual(log(), []);
  });
  scratch((config) => config, ({ studyDirectory, log }) => {
    const run = spawnSync(process.execPath, [binary, "catalog", "--study", studyDirectory, "--plexus", stub, "--pharo", "14"], { encoding: "utf8", env: { ...process.env, STUB_PLEXUS_NO_CODES: "1" } });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /does not list the codes it refuses with \(refusalCodes\)/);
    assert.deepEqual(log(), []);
  });
});
