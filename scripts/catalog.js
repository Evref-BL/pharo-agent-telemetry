#!/usr/bin/env node
// Writes a study's catalog.json from what the Pharo tools say of themselves,
// for each release of MCP, PLexus or another project the study covers:
//
//   pharo-agent-telemetry catalog [--study <directory>] [--plexus <version | dist/cli.js>] [--pharo <versions>] [--mcp <checkout>] [--project <name>=<checkout>]...
//
// - PLexus (the latest release unless --plexus names another, or a build's
//   dist/cli.js) lists its own tools through `plexus mcp`, and its library
//   the codes it refuses with (refusalCodes).
// - In an image PLexus makes of each Pharo version, with the MCP release it
//   pins (or --mcp, an MCP checkout not released yet) and its Telemetry
//   group, MCP lists every tool (a tools.json of "*"), and
//   scripts/catalog-image.st has it name the exception types it reports and
//   read the literals of its packages, whose words are the study's
//   vocabulary with those of the tools' names and arguments.
// - --project loads another project into each image from its checkout
//   (scripts/catalog-project.st): the tools the image then adds go in sets of
//   its own, `<name> tools` and `<name> words`, which the study's allowlist
//   lists under `published`, `vocabulary` and `grows` for them to be kept.
//
// The Pharo versions are --pharo's (10-15, or 10,12,14), else those the
// catalog it replaces was read in, then each newer one PLexus has a template
// of. Everything runs isolated: a configuration folder of its own, a PLexus
// scope of its own, disposable images, and nothing recorded. It says what
// changed, then `pharo-agent-telemetry generate` writes the study's files.
// Until then, a name a new release adds is dropped, or kept as _OTHER.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { catalogChanges, changeLines, literalWords, pharoVersionsGiven, pharoVersionsRead, toolWords } from "../src/catalog.js";
import { McpSession, PlexusRefusal, plexusCommand, plexusLibrary, plexusRelease, smalltalkString } from "../src/plexus.js";
import { addable, catalogAdditionCap } from "../src/rules.js";
import { readStudy, studyFiles, studyPath } from "../src/study.js";

const { values } = parseArgs({
  options: {
    study: { type: "string", default: "." },
    plexus: { type: "string" },
    pharo: { type: "string" },
    mcp: { type: "string" },
    project: { type: "string", multiple: true, default: [] },
  },
});

/** The commit a checkout is at, as git describes it, so the catalog says which it read. */
function described(directory) {
  try {
    return execFileSync("git", ["-C", directory, "describe", "--tags", "--always"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

/**
 * The other projects named, `<name>=<checkout>`: MCP and PLexus have
 * options of their own, since the rules read their spans.
 */
function otherProjects(given) {
  return given.map((each) => {
    const at = each.indexOf("=");
    const name = each.slice(0, at);
    const checkout = path.resolve(each.slice(at + 1));
    if (at < 1 || !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(name)) throw new Error(`--project ${each}: give <name>=<checkout>, the name a letter then letters, digits, ".", "_" or "-".`);
    if (/^(mcp|plexus)$/i.test(name)) throw new Error(`--project ${each}: ${name} is read from --${name.toLowerCase()}.`);
    if (!fs.existsSync(checkout)) throw new Error(`--project ${each}: no ${checkout}.`);
    return { name, checkout, release: described(checkout) };
  });
}

/** A set the catalog adds to whole, or refused when an agent would trim it. */
function fits(name, members) {
  if (members.length > catalogAdditionCap) throw new Error(`${members.length} names in ${name}: a catalog adds at most ${catalogAdditionCap} to a set.`);
  return members;
}

/** The members of a set a catalog may add, sorted; those it may not are said. */
function addableOnly(allowlist, set, kind, members) {
  const unique = [...new Set(members)];
  const kept = unique.filter((each) => addable(allowlist, kind, each)).sort();
  const leftOut = unique.filter((each) => !kept.includes(each));
  if (leftOut.length > 0) console.log(`Left out of ${set}, not of a ${kind}'s shape: ${leftOut.join(", ")}`);
  return kept;
}

const study = readStudy(values.study);
const allowlist = JSON.parse(fs.readFileSync(studyPath(study, "allowlist"), "utf8"));
const catalogFile = studyPath(study, "catalog");
const previous = fs.existsSync(catalogFile) ? JSON.parse(fs.readFileSync(catalogFile, "utf8")) : undefined;
const projects = otherProjects(values.project);
const mcpCheckout = values.mcp === undefined ? undefined : path.resolve(values.mcp);
if (mcpCheckout !== undefined && !fs.existsSync(mcpCheckout)) throw new Error(`--mcp ${values.mcp}: no such checkout.`);
// The catalog reads this set from PLexus now: an allowlist that still holds it would hold it twice.
if ("PLexus error codes" in (allowlist.sets ?? {})) throw new Error(`${studyFiles.allowlist} holds PLexus error codes, which the catalog now reads from PLexus: remove it from the allowlist's sets, then run catalog again.`);
const requested = values.pharo === undefined ? pharoVersionsRead(previous) : pharoVersionsGiven(values.pharo);
if (requested.length === 0) throw new Error(`${studyFiles.catalog} names no Pharo version it was read in: name them with --pharo, such as --pharo 10-15.`);

const release = plexusRelease(values.plexus);
const { refusalCodes } = await plexusLibrary(release);
if (!Array.isArray(refusalCodes)) throw new Error(`${release.label} does not list the codes it refuses with (refusalCodes): read the catalog with a PLexus release that does.`);

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pharo-agent-telemetry-catalog-")));
// Its own configuration: no settings file, OTEL_* or PLEXUS_* of the operator's reaches PLexus or the images, and MCP lists every tool.
const config = path.join(work, "config");
fs.mkdirSync(path.join(config, "pharo-mcp"), { recursive: true });
fs.writeFileSync(path.join(config, "pharo-mcp", "tools.json"), `${JSON.stringify({ advertise: "*" })}\n`);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("OTEL_") && !name.startsWith("PLEXUS_")));
Object.assign(env, { XDG_CONFIG_HOME: config, PLEXUS_TELEMETRY: "0", PLEXUS_SCOPE: "telemetrycatalog" });
const plexus = plexusCommand(release.cli, env);
const imageScript = fs.readFileSync(new URL("catalog-image.st", import.meta.url), "utf8");
const projectScript = fs.readFileSync(new URL("catalog-project.st", import.meta.url), "utf8");
let mcpScript;
if (mcpCheckout !== undefined) {
  mcpScript = path.join(work, "mcp.st");
  fs.writeFileSync(mcpScript, [
    `"Loads MCP from a checkout, with its Telemetry group."`,
    `| checkout source |`,
    `checkout := ${smalltalkString(mcpCheckout)} asFileReference.`,
    `source := (checkout / '.project') exists`,
    `  ifTrue: [ (STON fromString: (checkout / '.project') contents) at: 'srcDirectory' ifAbsent: [ 'src' ] ]`,
    `  ifFalse: [ 'src' ].`,
    `Metacello new`,
    `  baseline: 'MCP';`,
    `  repository: 'tonel://' , (source isEmpty ifTrue: [ checkout ] ifFalse: [ checkout resolveString: source ]) fullName;`,
    `  load: #( 'default' 'Telemetry' ).`,
    "",
  ].join("\n"));
}

/**
 * What an image of a Pharo version says: undefined when PLexus has no
 * template of it, else what MCP and each project read there; a failure
 * throws. The image is disposable, and gone after, whatever happens.
 */
async function readImage(session, version, own) {
  const name = `pharo${version}`;
  let created;
  try {
    created = plexus("image", "create", name, "--template", String(version), "--telemetry", "--disposable", ...(mcpScript ? ["--script", mcpScript] : []));
  } catch (error) {
    if (error instanceof PlexusRefusal && error.code === "unknown-template") return undefined;
    throw error;
  }
  try {
    // A version PLexus finds no Pharo of may name another distribution's template.
    if (Number.parseInt(created.pharoVersion ?? "", 10) !== version) return undefined;
    plexus("image", "start", name);
    const mcpTools = (await session.listTools()).filter((tool) => !own.has(tool.name));
    const file = path.join(work, `${name}.json`);
    await session.evaluate(name, `(${imageScript}) value: ${smalltalkString(file)}`);
    const said = JSON.parse(fs.readFileSync(file, "utf8"));
    if (said.everyTool !== true) throw new Error(`MCP ${said.mcp} lists only the tools it advertises: read the catalog with an MCP that takes "*" in tools.json.`);
    if (!Array.isArray(said.exceptionTypes)) throw new Error(`MCP ${said.mcp} does not name its exception types: read the catalog with an MCP whose OpenTelemetry backend answers exceptionTypeNames.`);
    const listed = new Set([...own, ...mcpTools.map((tool) => tool.name)]);
    const read = [];
    for (const project of projects) {
      const out = path.join(work, `${name}-${project.name}.json`);
      try {
        await session.evaluate(name, `(${projectScript}) value: ${smalltalkString(project.checkout)} value: ${smalltalkString(out)}`);
      } catch (error) {
        console.log(`Pharo ${version}: ${project.name} did not load, and is not read there: ${error instanceof Error ? error.message : error}`);
        continue;
      }
      const loaded = JSON.parse(fs.readFileSync(out, "utf8"));
      const tools = (await session.listTools()).filter((tool) => !listed.has(tool.name));
      for (const tool of tools) listed.add(tool.name);
      read.push({ project, tools, literals: loaded.literals });
    }
    return { image: `MCP ${said.mcp} in ${said.image}`, mcp: said.mcp, tools: mcpTools, exceptionTypes: said.exceptionTypes, literals: said.literals, projects: read };
  } finally {
    // A disposable image is deleted by its stop; one that did not start is deleted here.
    for (const command of ["stop", "delete"]) {
      try {
        plexus("image", command, name);
      } catch {
        // Stopped already, or deleted by its stop.
      }
    }
  }
}

let plexusTools = [];
let plexusVersion;
const images = [];
const session = await McpSession.open(release.cli, env);
try {
  plexusVersion = session.serverInfo.version;
  plexusTools = await session.listTools();
  const own = new Set(plexusTools.map((tool) => tool.name));
  console.log(`PLexus ${plexusVersion}: ${own.size} tools of its own, ${refusalCodes.length} refusal codes.`);
  const versions = [...requested];
  for (let index = 0; index < versions.length; index += 1) {
    const version = versions[index];
    const newer = index >= requested.length;
    let read;
    try {
      read = await readImage(session, version, own);
    } catch (error) {
      console.log(`Pharo ${version}: left out, ${error instanceof Error ? error.message : error}`);
      continue;
    }
    if (read === undefined) {
      if (!newer) console.log(`Pharo ${version}: PLexus has no template of it; left out.`);
      continue;
    }
    images.push(read);
    console.log(`Pharo ${version}: ${read.image}, ${read.tools.length} MCP tools, ${read.exceptionTypes.length} exception types${read.projects.map(({ project, tools }) => `, ${tools.length} ${project.name} tools`).join("")}.`);
    // Without --pharo, each newer Pharo PLexus has a template of is read too.
    if (values.pharo === undefined && index === versions.length - 1) versions.push(version + 1);
  }
} finally {
  await session.close();
  fs.rmSync(work, { recursive: true, force: true });
}
if (images.length === 0) throw new Error("No image was read: the catalog is left as it was.");

const projectSets = Object.fromEntries(projects.flatMap(({ name }) => {
  const read = images.flatMap((each) => each.projects.filter(({ project }) => project.name === name));
  const tools = [...new Set(read.flatMap((each) => each.tools.map((tool) => tool.name)))].sort();
  const words = new Set(read.flatMap((each) => [...literalWords(each.literals), ...each.tools.flatMap((tool) => [...toolWords(tool)])]));
  return [[`${name} tools`, fits(`${name} tools`, tools)], [`${name} words`, fits(`${name} words`, [...words].sort())]];
}));
const words = new Set([
  ...plexusTools.flatMap((tool) => [...toolWords(tool)]),
  ...images.flatMap((each) => [...literalWords(each.literals), ...each.tools.flatMap((tool) => [...toolWords(tool)])]),
]);
const catalog = {
  $comment: "Generated by `pharo-agent-telemetry catalog` from what the releases named under `releases` say of themselves: PLexus's tools and refusal codes, and, in an image of each Pharo version named under `images`, MCP's tools, the names MCP gives exception types, and the words of the literals of its code. Do not edit: run it again for each release of MCP, PLexus or a project the study covers, then `pharo-agent-telemetry generate`.",
  published: new Date().toISOString(),
  releases: {
    MCP: mcpCheckout === undefined ? [...new Set(images.map((each) => `v${each.mcp}`))].join(" + ") : described(mcpCheckout),
    PLexus: `v${plexusVersion}`,
    ...Object.fromEntries(projects.map(({ name, release: commit }) => [name, commit])),
  },
  images: images.map((each) => each.image),
  sets: {
    "MCP tools": fits("MCP tools", [...new Set(images.flatMap((each) => each.tools.map((tool) => tool.name)))].sort()),
    "PLexus tools": fits("PLexus tools", plexusTools.map((tool) => tool.name).sort()),
    "project words": fits("project words", [...words].sort()),
    "MCP exception classes": fits("MCP exception classes", addableOnly(allowlist, "MCP exception classes", allowlist.grows?.["MCP exception classes"] ?? "class", images.flatMap((each) => each.exceptionTypes))),
    "PLexus error codes": fits("PLexus error codes", addableOnly(allowlist, "PLexus error codes", allowlist.grows?.["PLexus error codes"] ?? "code", refusalCodes)),
    ...projectSets,
  },
};
fs.writeFileSync(catalogFile, `${JSON.stringify(catalog, null, 2)}\n`);
console.log(`\nWrote ${studyFiles.catalog}, from ${images.length} images: ${Object.entries(catalog.sets).map(([name, members]) => `${members.length} ${name}`).join(", ")} (a catalog adds at most ${catalogAdditionCap} to a set).`);
console.log(`\nWhat changed:\n${changeLines(catalogChanges(previous, catalog)).map((line) => `  ${line}`).join("\n")}`);
// A set is kept only through the allowlist's lists: say which a project's sets are missing from.
const listed = (key, name) => [].concat(allowlist[key] ?? []).includes(name) || (key === "grows" && name in (allowlist.grows ?? {}));
for (const { name } of projects) {
  for (const [set, key] of [[`${name} tools`, "published"], [`${name} words`, "vocabulary"]]) {
    const missing = [key, "grows"].filter((each) => !listed(each, set));
    if (missing.length > 0) console.log(`${set} is not in the allowlist's ${missing.join(" or ")}: its names are not kept until allowlist.json lists it there.`);
  }
}
console.log("\nNext: `pharo-agent-telemetry generate` writes the study's filter, collector and page from it; then `pharo-agent-telemetry sign-catalog --key <the study's key>` signs it for the collector.");
