#!/usr/bin/env node
// A PLexus for the catalog's tests: the `plexus` commands the catalog runs,
// with JSON answers and refusals, and `plexus mcp`, which lists its own tools
// and those of the images that run, and evaluates the catalog's two scripts
// by writing what the test's configuration says an image would. The
// configuration is the JSON file STUB_PLEXUS names; each command is logged.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const config = JSON.parse(fs.readFileSync(process.env.STUB_PLEXUS, "utf8"));
const state = config.state;
fs.mkdirSync(state, { recursive: true });
const imageFile = (name) => path.join(state, `${name}.image.json`);
const readImage = (name) => (fs.existsSync(imageFile(name)) ? JSON.parse(fs.readFileSync(imageFile(name), "utf8")) : undefined);
const writeImage = (name, image) => fs.writeFileSync(imageFile(name), JSON.stringify(image));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(state, "log.jsonl"), `${JSON.stringify({ args, scope: process.env.PLEXUS_SCOPE, telemetry: process.env.PLEXUS_TELEMETRY, tools: readTools() })}\n`);

/** The tools.json of the configuration folder the command was given. */
function readTools() {
  const file = path.join(process.env.XDG_CONFIG_HOME ?? "", "pharo-mcp", "tools.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

function refuse(code, error) {
  console.log(JSON.stringify({ ok: false, code, error }));
  process.exit(1);
}

const ownTools = [
  { name: "image_list", inputSchema: { type: "object", properties: {} } },
  { name: "image_create", inputSchema: { type: "object", properties: { image: { type: "string" }, template: { type: "string" }, display: { type: "string", enum: ["headless", "interactiveMode"] } } } },
];

if (args[0] === "image") {
  const [, command, name] = args;
  if (command === "create") {
    const version = args[args.indexOf("--template") + 1];
    if (!(version in config.templates)) refuse("unknown-template", `No template is named ${version}.`);
    if ((config.failing ?? []).includes(version)) refuse("create-failed", `Pharo ${version} did not take MCP.`);
    writeImage(name, { version, running: false, projects: [] });
    console.log(JSON.stringify({ name, pharoVersion: config.templates[version], mcp: { source: args.includes("--script") ? "script" : "pin", version: config.mcp.version }, disposable: args.includes("--disposable") }));
  } else if (command === "start") {
    writeImage(name, { ...readImage(name), running: true });
    console.log(JSON.stringify({ name }));
  } else if (command === "stop") {
    if (readImage(name) === undefined) refuse("no-such-image", `No image ${name}.`);
    fs.rmSync(imageFile(name));
    console.log(JSON.stringify({ name, deleted: true }));
  } else if (command === "delete") {
    if (readImage(name) === undefined) refuse("no-such-image", `No image ${name}.`);
    fs.rmSync(imageFile(name));
    console.log(JSON.stringify({ name }));
  }
} else if (args[0] === "mcp") {
  const answer = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  const running = () => fs.readdirSync(state).filter((each) => each.endsWith(".image.json")).map((each) => ({ name: each.replace(/\.image\.json$/, ""), ...JSON.parse(fs.readFileSync(path.join(state, each), "utf8")) })).filter((each) => each.running);
  const withImage = (tool) => ({ ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, image: { type: "string" } } } });
  const lines = readline.createInterface({ input: process.stdin });
  lines.on("close", () => process.exit(0));
  lines.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") answer(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "plexus", version: config.version } });
    else if (method === "tools/list") {
      const forwarded = running().flatMap((image) => [...config.mcp.tools, ...image.projects.flatMap((checkout) => config.projects[checkout].tools)]);
      answer(id, { tools: [...ownTools, ...forwarded.map(withImage)] });
    } else if (method === "tools/call") {
      const { image: name, code } = params.arguments;
      const image = readImage(name);
      const strings = [...code.matchAll(/value: '((?:[^']|'')*)'/g)].map((match) => match[1].replaceAll("''", "'"));
      if (code.includes("MCPToolChoice")) {
        fs.writeFileSync(strings.at(-1), JSON.stringify({
          mcp: config.mcp.version,
          image: `Pharo-${config.templates[image.version]}.0+stub (64 Bit)`,
          everyTool: config.mcp.everyTool ?? true,
          exceptionTypes: config.mcp.exceptionTypes?.[image.version] ?? null,
          literals: config.mcp.literals,
        }));
        answer(id, { content: [{ type: "text", text: String(config.mcp.literals.length) }] });
      } else {
        const [checkout, file] = strings.slice(-2);
        const project = config.projects?.[checkout];
        if (project === undefined || (project.failing ?? []).includes(image.version)) {
          answer(id, { isError: true, content: [{ type: "text", text: "Evaluation failed during execution (Error): no baseline." }] });
          return;
        }
        writeImage(name, { ...image, projects: [...image.projects, checkout] });
        fs.writeFileSync(file, JSON.stringify({ packages: project.packages, literals: project.literals }));
        answer(id, { content: [{ type: "text", text: String(project.packages.length) }] });
      }
    }
  });
}
