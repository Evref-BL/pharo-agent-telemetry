// A study of the tools a project of its own adds to MCP: the filter keeps
// their names once the study's allowlist publishes them (catalog-run.test.js
// reads them into the catalog).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withCatalog } from "../src/catalog.js";
import { createTransform } from "../src/rules.js";
import { comparable, testKey } from "./support.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

test("the names of another package's tool are kept once the study publishes its tools and words, as MCP's are", () => {
  const fixture = readJson(path.join(root, "example", "rules", "origin.json"));
  const request = structuredClone(fixture.request);
  const scope = request.resourceSpans[0].scopeSpans[0];
  const [template] = scope.spans;
  const call = (tool, spanId) => ({
    ...template,
    spanId,
    name: `tools/call ${tool}`,
    attributes: [
      ...template.attributes.filter(({ key }) => !["gen_ai.tool.name", "pharo.mcp.tool.origin", "pharo.mcp.argument.names", "pharo.mcp.argument.unknown_names", "pharo.mcp.argument.coerced", "pharo.mcp.argument.options"].includes(key)),
      { key: "gen_ai.tool.name", value: { stringValue: tool } },
      { key: "pharo.mcp.tool.origin", value: { stringValue: "other" } },
      { key: "pharo.mcp.argument.names", value: { arrayValue: { values: [{ stringValue: "prefix" }] } } },
    ],
  });
  // One request a call: the filter's hashed ids leave no order between spans.
  const requestOf = (tool) => {
    scope.spans = [call(tool, "dddddddddddd0001")];
    return structuredClone(request);
  };

  const allowlist = readJson(path.join(root, "example", "allowlist.json"));
  const catalog = readJson(path.join(root, "example", "catalog.json"));
  catalog.sets["Widgets tools"] = ["widget_list"];
  catalog.sets["Widgets words"] = ["widget", "widgets", "list", "prefix"];
  allowlist.published = [...allowlist.published, "Widgets tools"];
  allowlist.vocabulary = [...allowlist.vocabulary, "Widgets words"];
  allowlist.grows = { ...allowlist.grows, "Widgets tools": "tool", "Widgets words": "word" };

  const kept = (list, tool) => comparable([createTransform(list, testKey)("traces", requestOf(tool))])[0].attributes;
  const study = withCatalog(allowlist, catalog);
  const published = kept(study, "widget_list");
  assert.equal(published["gen_ai.tool.name"], "widget_list");
  assert.deepEqual(published["pharo.mcp.argument.names"], ["prefix"]);
  const unpublished = kept(study, "gadget_list");
  assert.equal(unpublished["gen_ai.tool.name"], "_OTHER");
  assert.equal(unpublished["pharo.mcp.argument.names"], undefined);

  // The same call through the example study, which publishes no such tool: its names go.
  const example = kept(withCatalog(readJson(path.join(root, "example", "allowlist.json")), readJson(path.join(root, "example", "catalog.json"))), "widget_list");
  assert.equal(example["gen_ai.tool.name"], "_OTHER");
  assert.equal(example["pharo.mcp.argument.names"], undefined);
});
