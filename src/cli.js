// The participants' commands: preview, join, status, leave and agent, for a
// study whose package hands its directory to main(), or for the one
// `pharo-agent-telemetry --study <directory>` names.
//
// Every command acts on the agent of the home it runs for, as HOME and
// XDG_CONFIG_HOME say, and on that agent's own service: see src/service.js.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { keptCatalog, participantFile, readParticipant, readSessions, runAgent, sessionsFile, stopAgent, whoListens } from "../src/agent.js";
import { agentPorts, agentStatus, freePort, installAgent, packagedFiles, readAgentConfig, readKey, removeAgent } from "./install.js";
import { recoverPreview, startPreview } from "./preview.js";
import { RefusedCommand, definedAgentDirectories, dryRun, installService, realServices, removeService, runCommand, serviceState, stableNode, startService } from "./service.js";
import {
  agentSettings, agentTool, backUp, backupSuffix, clearReachability, configDirectory, everyAgentDirectory, everySettingsFile, joinBackupSuffix, ownSettingNames,
  readSettings, removeSettings, restoreBackup, settingsBlock, settingsFiles, settingsTools, unwritable, writeSettings,
} from "./settings.js";
import { keptBy, shippedFilterProblem } from "./generate.js";
import { endpointProblem, isStudyCollector, missingForJoin, readAllowlist, readStudy, studyCommand, studyPath } from "./study.js";

/** The participants' commands, as a study's package or `--study` runs them. */
export const participantCommands = ["preview", "join", "status", "leave", "agent"];

const usage = (command, study) => `Usage: ${command} <command>

  preview   Show what the tools would send, sending nothing, until Ctrl-C.
  join      Install the agent, and point the tools at it.
  status    Say whether you joined, and how the agent is.
  leave     Stop and remove the agent, and the tools' settings.
  agent     Run the installed agent in the foreground, as its service does.
${study?.page ? `\nWhat is sent: ${study.page}\n` : ""}
Options for join:
  --endpoint <url>   Another collector than the study's, which then updates no catalog.
  --token <token>    That collector's token.
  --force            Replace OpenTelemetry settings you wrote yourself; leave puts them back.
  --no-service       Install no service: the agent sends only while the agent command runs.
  --copy <directory> Also keep there, on this machine, all the tools send, before the filter.
                     Joining again keeps it; --copy= ends it.
  --yes              Agree to what a newer release keeps that the installed one did not, unasked.
Options for leave:
  --force            Remove each settings file whole, settings of your own in it included.`;

/** @type {any} */
let values;
/** @type {import("./study.js").Study | undefined} */
let study;
/** @type {string[]} */
let files;
/** @type {string} */
let agentDirectory;
function fail(message) {
  console.error(message);
  process.exit(1);
}

/** The study a command needs, or a refusal that says how to name one. */
function needStudy() {
  if (study === undefined) fail("Name the study: run its package (npx <its package> <command>), or give --study <its directory>.");
  return study;
}

/**
 * Refuses a study whose shipped filter is not what its data makes, and,
 * since the tools read one block of settings, a study other than the one
 * an agent of this home was joined to, wherever that agent is.
 */
function refuseOtherStudy(/** @type {"join" | "preview"} */ doing) {
  const { id } = needStudy();
  const problem = shippedFilterProblem(needStudy());
  if (problem) fail(`${problem}.`);
  for (const directory of allAgentDirectories()) {
    const joinedTo = readAgentConfig(directory)?.study;
    if (joinedTo !== undefined && joinedTo !== id) fail(`You joined the study ${joinedTo} (${directory}): run leave first${doing === "preview" ? ", or preview with its package" : ", then join this one"}.`);
  }
}

// A test sets PHARO_AGENT_TELEMETRY_DRY_RUN to a file: the service commands
// are written there instead of run, and nothing is installed; or
// PHARO_AGENT_TELEMETRY_SERVICE_COMMANDS to a directory of fake commands,
// run instead of the real ones. Either way no agent starts, and either only
// under node --test. Otherwise this command, and nothing else, opts in to
// the real service manager, which runCommand may still refuse: why is kept
// for what the command says.
/** @type {string[]} */
const refusals = [];
const run = process.env.PHARO_AGENT_TELEMETRY_DRY_RUN
  ? dryRun(process.env.PHARO_AGENT_TELEMETRY_DRY_RUN)
  : (command, args) => {
    try {
      return runCommand(command, args, { ...process.env, ...realServices });
    } catch (error) {
      if (error instanceof RefusedCommand) refusals.push(error.message);
      throw error;
    }
  };

/** A service's state, or why the service manager was not asked. */
function stateOf(each) {
  try {
    return serviceState(each);
  } catch (error) {
    if (error instanceof RefusedCommand) return `not asked (${error.message})`;
    throw error;
  }
}
const faked = Boolean(process.env.PHARO_AGENT_TELEMETRY_DRY_RUN || process.env.PHARO_AGENT_TELEMETRY_SERVICE_COMMANDS);
const serviceOf = (directory) => ({ agent: path.join(directory, "agent.mjs"), run });
/** @type {ReturnType<typeof serviceOf>} */
let service;

/** Every agent directory of this home: where this environment puts one, and where this home's service definitions run one. */
const allAgentDirectories = () => [...new Set([...everyAgentDirectory(), ...definedAgentDirectories()])];

/** Every settings file of this home: where this environment finds them, and beside every agent directory found. */
const allSettingsFiles = () => [...new Set([
  ...everySettingsFile(),
  ...allAgentDirectories().flatMap((directory) => [...settingsTools, "pharo-agent"].map((tool) => path.join(path.dirname(directory), tool, "otel.env"))),
])];

/** Where a joined preview says it runs in the agent's place, in the agent's directory. */
const previewMark = (directory) => path.join(directory, "preview.json");

/**
 * Whether a preview still runs for a settings file it wrote: something
 * answers on the port its block names. A preview that was killed answers
 * nothing there.
 */
async function previewRuns(current, key) {
  const port = Number(/^OTEL_EXPORTER_OTLP_ENDPOINT=http:\/\/127\.0\.0\.1:([0-9]+)$/m.exec(current.block ?? "")?.[1]);
  return Number.isInteger(port) && port > 0 && (await whoListens(port, key)) !== "none";
}
/**
 * What a release keeps that the installed filter does not (`added`), and
 * what it no longer keeps (`removed`), in the participants page's words:
 * each service's spans, and the attributes. `unknown` when the installed
 * filter is from before filters said what they keep.
 *
 * @param {any} installed the installed filter's `kept`
 * @param {any} coming the release's (keptBy)
 */
export function keptChanges(installed, coming) {
  if (installed === undefined || installed === null || typeof installed !== "object") return { unknown: true, added: [], removed: [] };
  const beyond = (from, to) => [
    ...Object.entries(to.services ?? {}).flatMap(([service, spans]) => {
      const had = from.services?.[service];
      return Array.isArray(had) ? spans.filter((span) => !had.includes(span)).map((span) => `${service}'s ${span} spans`) : [`${service}'s spans: ${spans.join(", ")}`];
    }),
    ...["resource", "span"].flatMap((kind) => Object.entries(to[kind] ?? {}).filter(([key]) => !Object.hasOwn(from[kind] ?? {}, key)).map(([key, about]) => (about ? `${key}: ${about}` : key))),
  ];
  return { unknown: false, added: beyond(installed, coming), removed: beyond(coming, installed) };
}

/**
 * Joining again, what the release changes in what is kept, and the
 * participant's agreement before it keeps more: asked on a terminal, given
 * by --yes, and otherwise refused before anything changes. A first join
 * asks nothing: running it after reading the page is the agreement.
 */
async function agreeToChanges() {
  const installedFile = path.join(agentDirectory, "telemetry-transform.mjs");
  if (!fs.existsSync(installedFile)) return;
  let installed;
  try {
    installed = (await import(`${pathToFileURL(installedFile).href}?read=${Date.now()}`)).kept;
  } catch {
    installed = undefined;
  }
  const { unknown, added, removed } = keptChanges(installed, keptBy(readAllowlist(needStudy())));
  const list = (lines) => lines.map((line) => `  - ${line}`).join("\n");
  if (removed.length > 0) console.log(`This release no longer keeps:\n${list(removed)}`);
  if (!unknown && added.length === 0) return;
  const page = study?.page ? ` (${study.page})` : "";
  console.log(unknown
    ? `The agent installed here is from before agents said what they keep: the participants page${page} lists all that this release keeps.`
    : `This release also keeps, as the participants page${page} says:\n${list(added)}`);
  if (values.yes) return;
  if (!process.stdin.isTTY) fail("Nothing was changed: run join --yes to agree to it.");
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question("Agree to it? [y/N] ");
  prompt.close();
  if (!/^y(es)?$/i.test(answer.trim())) fail("Nothing was changed: the agent keeps what it kept.");
}

const hostRestart = "Restart your agent host (Claude Code, Codex, OpenCode...) now: PLexus reads these settings when it starts, and images made before that restart send nothing until they are made again.";
const samePort = "The tools already send to this agent's port: nothing to restart.";
const mcpAlone = "Using MCP in an image of your own, without PLexus? Load MCP's Telemetry group from the repository MCP came from, evaluate `MCP useOpenTelemetryObservabilityByDefault` and save the image: the participants page says how.";

/** Whether the agent answers on its port, within `wait` milliseconds. */
async function answers(port, key, wait) {
  const deadline = Date.now() + wait;
  while (Date.now() < deadline) {
    if ((await whoListens(port, key, 500)) === "agent") return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

/**
 * Where the participant keeps a copy of what the tools send: the directory
 * given, made when it is not there, the one of the earlier join when none is
 * given, or none when it is given empty.
 */
function copyDirectory(/** @type {string | undefined} */ given, /** @type {string | undefined} */ earlier) {
  if (given === undefined) return earlier;
  if (given === "") return undefined;
  // No shell expands the ~ of --copy=~/there.
  const directory = path.resolve(given.replace(/^~(?=$|[\\/])/, () => os.homedir()));
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.accessSync(directory, fs.constants.W_OK);
  } catch (error) {
    fail(`--copy: ${directory} cannot be written (${/** @type {any} */ (error).code}).`);
  }
  return directory;
}

async function join() {
  const { collector, id } = needStudy();
  // The study's collector, even when --endpoint names it, is joined as the study's.
  const ours = isStudyCollector(values.endpoint, collector.endpoint);
  const endpoint = ours ? collector.endpoint : values.endpoint;
  const token = values.token ?? (ours ? collector.token : undefined);
  const withService = !values["no-service"];
  const missing = ours ? missingForJoin(collector) : [];
  if (missing.length > 0) fail(`The study's collector is not ready: its ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not set yet. Give --endpoint to send to another one.`);
  const wrong = ours ? undefined : endpointProblem(/** @type {string} */ (endpoint));
  if (wrong) fail(`--endpoint: ${wrong}.`);
  refuseOtherStudy("join");
  // What a preview that was killed left in a settings file is put back first.
  for (const file of files) {
    const current = readSettings(file);
    if (current?.writer === "preview" && !(await previewRuns(current, readKey(agentDirectory)))) recoverPreview(file);
  }
  // Everything that could stop the join is checked before anything is written.
  for (const file of files) {
    if (fs.existsSync(file) && readSettings(file) === undefined) fail(`${file} cannot be read: join would replace it without keeping it. Make it readable, or move it away, then run join again.`);
    const current = readSettings(file);
    if (current?.writer === "preview") fail("A preview is running. Stop it first.");
    if (current?.others && !values.force) fail(`${file} holds OpenTelemetry settings this command did not write. Run join --force to replace them; leave puts them back.`);
    const backup = `${file}${joinBackupSuffix}`;
    // A backup leave would put back over what the file holds now is never taken as it is.
    if (fs.existsSync(backup) && current?.writer !== "joined" && current?.text !== fs.readFileSync(backup, "utf8")) {
      fail(`${backup} holds what ${file} held before an earlier join, and ${file} ${current === undefined ? "is gone" : "has changed"} since. Keep the one you want, remove the other, and run join again.`);
    }
    const problem = unwritable(file);
    if (problem) fail(problem);
  }
  await agreeToChanges();
  const earlier = readAgentConfig(agentDirectory);
  const copy = copyDirectory(values.copy, earlier?.copy);
  const earlierKey = readKey(agentDirectory);
  if (earlier && earlierKey && (await whoListens(earlier.port, earlierKey)) === "preview") fail("A preview runs in the agent's place. Stop it first.");
  // What is yours in each file is kept for leave to put back: a file of your own whole, or your settings beside an earlier block of ours.
  const backups = [];
  for (const file of files) {
    const current = readSettings(file);
    const backup = `${file}${joinBackupSuffix}`;
    if (current === undefined || fs.existsSync(backup)) continue;
    if (current.writer === "other" && current.text.trim() !== "") backUp(file, backup);
    else if (current.writer !== "other" && current.others) backUp(file, backup, `${current.outside}\n`);
    else continue;
    backups.push(backup);
  }
  // The agent of an earlier join stops first: on Windows, ending its task leaves its node running on the port.
  if (earlier && earlierKey) await stopAgent(earlier.port, earlierKey);
  fs.rmSync(previewMark(agentDirectory), { force: true });
  // A port from before the agent's ports were below the systems' ephemeral ranges moves.
  const port = earlier && earlier.port <= agentPorts.last ? earlier.port : await freePort();
  // Only the study's collector's host serves the catalog the study signs.
  const catalog = ours ? { catalog: { url: collector.catalogUrl, publicKey: collector.catalogPublicKey } } : {};
  installAgent(agentDirectory, { study: id, port, endpoint, token, ...catalog, ...(withService ? {} : { service: false }), ...(copy ? { copy } : {}) }, packagedFiles(needStudy()));
  if (withService) {
    try {
      installService(service);
    } catch (error) {
      // Nothing of a first join stays behind, least of all a service that would start at the next login.
      if (earlier === undefined) {
        removeService(service);
        removeAgent(agentDirectory);
        for (const backup of backups) fs.rmSync(backup, { force: true });
      }
      const why = error instanceof RefusedCommand
        ? `${error.message}.`
        : `${error instanceof Error ? error.message : error}. This account's service manager refused it, as it may in a session without a desktop (over SSH on macOS, or on Linux without a systemd user session).`;
      fail(`Could not start the agent as a service: ${why} ${earlier === undefined ? "Nothing was installed, and nothing is sent." : "Nothing is sent until it starts."} To join without a service, run join --no-service, then keep \`${studyCommand(needStudy())} agent\` running in a terminal while you work.`);
    }
  } else {
    removeService(service);
  }
  for (const file of files) writeSettings(file, settingsBlock("joined", agentSettings({ port }), studyCommand(needStudy())));
  // PLexus stops sending for hours to an endpoint it could not reach, as the agent's while it was down.
  clearReachability([port, ...(earlier && earlier.port !== port ? [earlier.port] : [])]);
  console.log(`Joined: the Pharo tools send their traces to the agent on 127.0.0.1:${port}, which keeps only what the participants page lists and sends it to ${endpoint}.`);
  if (token === undefined) console.log("No --token given: a collector that requires one, as this package's does, refuses every send, and status says the sends failed.");
  if (!withService) {
    console.log(`No service runs the agent: it sends only while \`${studyCommand(needStudy())} agent\` runs. Keep it running in a terminal while you work.`);
  } else if (!faked && !(await answers(port, readKey(agentDirectory), 5_000))) {
    console.log("The agent does not answer yet: run status in a moment.");
  }
  console.log(earlier?.port === port ? samePort : hostRestart);
  console.log(mcpAlone);
  console.log(`Agent: ${agentDirectory}`);
  if (copy) console.log(`Your copy: ${copy}`);
  const { node, lasts } = stableNode();
  if (withService && !lasts) console.log(`The agent runs ${node}, which goes away when that Node is upgraded or removed: run join again then.`);
  for (const file of files) console.log(`Settings: ${file}`);
  for (const backup of backups) console.log(`What was yours: ${backup}, which leave puts back.`);
}

async function leave() {
  let found = false;
  for (const file of allSettingsFiles()) {
    recoverPreview(file);
    fs.rmSync(`${file}${backupSuffix}`, { force: true });
    const current = readSettings(file);
    const before = `${file}${joinBackupSuffix}`;
    const kept = fs.existsSync(before);
    if (current === undefined) {
      if (kept && !fs.existsSync(file)) {
        restoreBackup(file, before);
        console.log(`Put back ${file} as it was before join.`);
      } else if (kept) {
        console.log(`${file} cannot be read: left as it is. What it held before join is in ${before}.`);
      }
      continue;
    }
    // A file without a block of ours is someone else's: left as it is.
    if (current.writer === "other") {
      if (kept) console.log(`${file} holds no block of ours: left as it is. What it held before join is in ${before}.`);
      continue;
    }
    found = true;
    if (kept && !current.others) {
      restoreBackup(file, before);
      console.log(`Put back ${file} as it was before join.`);
      continue;
    }
    const where = kept ? ` What it held before join is in ${before}.` : "";
    if (removeSettings(file, { force: values.force }) === "kept others") {
      console.log(`Removed the block from ${file}; the settings of your own in it stay.${where}`);
    } else {
      console.log(`Removed ${file}.${where}`);
    }
  }
  let stopped = false;
  const copies = [];
  for (const directory of allAgentDirectories()) {
    const config = readAgentConfig(directory);
    const key = readKey(directory);
    // Only an agent that proves this directory's key stops: another home's never does.
    if (config && key) await stopAgent(config.port, key);
    const hadService = removeService(serviceOf(directory));
    const removed = removeAgent(directory);
    if (config?.copy) copies.push(config.copy);
    stopped ||= hadService || removed.length > 0;
  }
  if (stopped) console.log("Stopped and removed the agent, its files and its key.");
  for (const copy of copies) console.log(`Your copy of what the tools sent stays in ${copy}.`);
  if (refusals.length > 0) console.log(`The service manager was not asked to stop the agent's service (${refusals[0]}): its definition is removed, so it does not start again at the next login.`);
  if (!found && !stopped) {
    console.log("Not joined: no agent and no block of settings of ours were found, so nothing was removed.");
    return;
  }
  console.log("Left: sending stops at once. PLexus and the images now find the agent's port closed, and nothing else leaves this machine. Images keep running.");
}

/** How long ago an ISO time was, in words. */
function ago(iso) {
  const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds)) return "at an unknown time";
  if (seconds < 90) return `${Math.max(seconds, 0)} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86_400)} days ago`;
}

/** What the agent's state file says, as lines. */
function stateLines(state, port) {
  if (state === undefined) return [];
  const received = Object.entries(state.received ?? {});
  const lines = [received.length === 0
    ? `Received: nothing since the agent started, ${ago(state.started)}: no tool sends to 127.0.0.1:${port} yet.`
    : `Received since the agent started (${ago(state.started)}): ${received.map(([name, each]) => `${name} ${each.requests} request(s)${typeof each.spans === "number" ? `, ${each.keptSpans} of ${each.spans} span(s) kept` : ""}, the last ${ago(each.last)}`).join("; ")}.`];
  const clients = Object.entries(state.unknownClients?.spans ?? {});
  if (clients.length > 0) {
    const others = state.unknownClients.otherNames > 0 ? `, other names in ${state.unknownClients.otherNames} span(s)` : "";
    lines.push(`Clients the allowlist does not know, sent as _OTHER: ${clients.map(([name, spans]) => `${JSON.stringify(name)} in ${spans} span(s)`).join(", ")}${others}. A script among them joins too: run it with XDG_CONFIG_HOME set to an empty directory to keep it out.`);
  }
  const forwarded = state.forwarded ?? {};
  if (forwarded.last) {
    lines.push(`Sent to the collector: ${forwarded.sent ?? 0} request(s), ${forwarded.failed ?? 0} failed, ${forwarded.refused ?? 0} refused, ${forwarded.dropped ?? 0} dropped; the last send ${ago(forwarded.last.at)}: ${forwarded.last.outcome}.`);
  }
  if (state.copy) {
    const { directory, written, failed, failure } = state.copy;
    lines.push(`Your copy: ${directory}, ${written} request(s) written since the agent started${failed > 0 ? `, ${failed} not written${failure ? `, the last too: ${failure}` : ""}` : ""}.`);
  }
  if (state.pausedUntil && Date.parse(state.pausedUntil) > Date.now()) lines.push(`Sending is paused after a failure until ${state.pausedUntil}.`);
  return lines;
}

/**
 * What status says of the catalog of names the agent filters with: as its
 * state says, or, before it ran, its filter's own.
 */
async function catalogLine(directory, state, config) {
  let catalog = state?.catalog;
  if (!catalog?.published) {
    try {
      const filter = await import(pathToFileURL(path.join(directory, "telemetry-transform.mjs")).href);
      catalog = filter.catalog && { ...filter.catalog, from: "package" };
    } catch {
      return undefined;
    }
  }
  if (!catalog?.published) return undefined;
  const releases = Object.entries(catalog.releases ?? {}).map(([name, release]) => `${name} ${release}`).join(", ");
  const from = catalog.from === "package" ? "the package's" : `from ${catalog.from}`;
  const asked = catalog.checked
    ? `; asked for a newer one ${ago(catalog.checked)}${catalog.outcome ? `: ${catalog.outcome}` : ""}`
    : config?.catalog ? "; no newer one asked for yet" : "; it asks for none, sending to another collector than its study's";
  const added = Object.entries(catalog.added ?? {}).filter(([, members]) => Array.isArray(members) && members.length > 0);
  const adds = added.length > 0 ? `\nIt adds to the package's lists: ${added.map(([name, members]) => `${name}: ${members.join(", ")}`).join("; ")}.` : "";
  const newer = typeof catalog.newer?.name === "string" && typeof catalog.newer?.version === "string"
    ? `\n${catalog.newer.name} ${catalog.newer.version} is out: run \`npx ${catalog.newer.name} join\` to see what it changes and agree to it. Until then, the agent keeps what it kept.`
    : "";
  return `Catalog of the names kept: ${from}, of ${catalog.published}, read from ${releases}${asked}.${adds}${newer}`;
}

/** What status says of an agent directory: its version, its port, who answers there, and how it has sent. */
async function agentLines(directory) {
  const config = readAgentConfig(directory);
  // Compared with this study's package when the agent is of this study, else with this package's agent alone.
  const same = study !== undefined && config?.study === study.id;
  const agent = agentStatus(directory, packagedFiles(same ? study : undefined));
  const state = stateOf(serviceOf(directory));
  const lines = [];
  const service = agent.config?.service === false ? "none: join --no-service, so it sends only while the agent command runs" : state;
  lines.push(state === "without its node" ? "Agent service: its Node is gone (upgraded or removed?), so nothing is sent. Run join again." : `Agent service: ${service}.`);
  const port = agent.config ? ` on 127.0.0.1:${agent.config.port}, sending to ${agent.config.endpoint}` : ", without its settings";
  const of = config?.study ? `, of the study ${config.study}` : "";
  const against = same ? `${study?.name} ${study?.version} and pharo-agent-telemetry ${ownVersion}` : `pharo-agent-telemetry ${ownVersion}`;
  const fresh = agent.current
    ? `up to date with ${against}`
    : `${agent.version === undefined ? "" : `its filter of version ${agent.version}, `}not up to date with ${against}: run join again${same || config?.study === undefined ? "" : ` with the package of ${config.study}`} to update it`;
  lines.push(`Agent: ${directory}${of}${port}; ${fresh}${agent.key ? "" : "; its key is missing, so it sends nothing"}.`);
  if (agent.config) {
    const key = readKey(directory);
    const listener = await whoListens(agent.config.port, key);
    // A joined preview removes its mark when it starts the agent again: one left behind with nothing on the port was killed.
    const stoppedPreview = listener === "none" && fs.existsSync(previewMark(directory));
    lines.push({
      agent: `The agent answers on 127.0.0.1:${agent.config.port}.`,
      preview: `A preview runs on 127.0.0.1:${agent.config.port}, in the agent's place: nothing is sent until it ends and starts the agent again.`,
      none: stoppedPreview
        ? `Nothing listens on 127.0.0.1:${agent.config.port}, so nothing is sent: a preview was stopped without starting the agent again. Run join again to start it.`
        : `Nothing listens on 127.0.0.1:${agent.config.port}, so nothing is sent.${agent.config.service === false ? " Run the agent command to send." : state === "not installed" ? "" : " Run join again to start it."}`,
      other: key
        ? `Another program listens on 127.0.0.1:${agent.config.port}, not the agent: the tools send to it, and the agent cannot start. Stop that program, or leave and join again for another port.`
        : `Something listens on 127.0.0.1:${agent.config.port}; without the agent's key, nothing tells whether it is the agent.`,
    }[listener]);
    lines.push(...stateLines(agent.state, agent.config.port));
    const catalog = await catalogLine(directory, agent.state, agent.config);
    if (catalog) lines.push(catalog);
  }
  return lines;
}

async function status() {
  const found = allSettingsFiles().map((file) => [file, readSettings(file)]).filter(([, current]) => current !== undefined && (current.writer !== "other" || current.others));
  const joined = found.some(([, current]) => current.writer === "joined");
  console.log(joined ? "Joined." : found.some(([, current]) => current.writer === "preview") ? "A preview is running, or was stopped without cleaning up." : "Not joined.");
  // This environment's agent, and any other this home's services run, as from a shell with another XDG_CONFIG_HOME.
  const directories = allAgentDirectories().filter((directory) => directory === agentDirectory || agentStatus(directory).present);
  for (const directory of directories) {
    if (directory === agentDirectory && !agentStatus(directory).present) {
      const state = stateOf(service);
      console.log(state === "without its node" ? "Agent service: its Node is gone (upgraded or removed?), so nothing is sent. Run join again." : `Agent service: ${state}.`);
      if (joined && directories.length === 1) console.log("Agent: missing, so nothing is sent. Run join again.");
      continue;
    }
    for (const line of await agentLines(directory)) console.log(line);
  }
  if (joined) {
    for (const file of files) {
      if (readSettings(file)?.writer !== "joined") console.log(`${file}: no block of ours, so the tool that reads it sends nothing. Run join again.`);
    }
  }
  for (const [file, current] of found) {
    const who = { joined: "joined", preview: "a preview", "by hand": "written by hand", other: "settings of your own" }[current.writer];
    const own = ownSettingNames(current.writer === "other" ? current.text : current.outside);
    const lines = [...(current.block ? [current.block.trimEnd()] : []), ...(own.length > 0 ? [`settings of your own, values not shown: ${own.join(", ")}`] : [])];
    console.log(`\n${file} (${who}):\n${lines.join("\n")}`);
  }
}

/** Starts this home's service again; false when it is gone, or the service manager was not asked. */
function restart() {
  try {
    return startService(service);
  } catch (error) {
    if (error instanceof RefusedCommand) return false;
    throw error;
  }
}

async function preview() {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(name, () => stop.abort());
  refuseOtherStudy("preview");
  // The study's filter, checked above to be what its data makes.
  const transform = await import(pathToFileURL(studyPath(needStudy(), "filter")).href);
  const config = readAgentConfig(agentDirectory);
  const key = readKey(agentDirectory);
  // With the catalog the agent took, if any, so that the preview keeps what the agent would.
  const catalog = config ? keptCatalog(agentDirectory, config, transform) : undefined;
  // Joined, the preview takes the agent's place on its port, so that what the tools already running send shows too, and nothing is sent meanwhile.
  const joined = config !== undefined && key !== undefined && (config.service === false || stateOf(service) !== "not installed");
  if (joined) {
    const listener = await whoListens(config.port, key);
    if (listener === "preview") fail(`A preview already runs on 127.0.0.1:${config.port}, in the agent's place.`);
    if (listener === "other") fail(`Another program listens on 127.0.0.1:${config.port}, the agent's port: stop it first.`);
    if (listener === "agent" && !(await stopAgent(config.port, key))) fail("The agent did not stop: nothing is previewed. Try again in a moment.");
  }
  // Joined, with what the agent remembers of its sessions and its participant, read once it has stopped and never written,
  // so that a span's place in its session and what is said of the participant are what the agent would send.
  const memory = joined ? { sessions: readSessions(path.join(agentDirectory, sessionsFile)), participant: readParticipant(path.join(agentDirectory, participantFile)) } : {};
  const filter = (other, options) => transform.filter(other, { ...options, ...memory, ...(catalog ? { catalog } : {}) });
  let started;
  try {
    started = await startPreview({ files: joined ? [] : files, filter, key, print: (line) => console.log(line), signal: stop.signal, port: joined ? config.port : undefined, command: studyCommand(needStudy()) });
  } catch (error) {
    if (joined) restart();
    throw error;
  }
  clearReachability([started.port]);
  // Killed before it starts the agent again, the preview leaves this behind for status and join to tell.
  if (joined) fs.writeFileSync(previewMark(agentDirectory), `${JSON.stringify({ port: started.port })}\n`, { mode: 0o600 });
  console.log(joined
    ? `Previewing on 127.0.0.1:${started.port}, the agent's port, sending nothing: the agent is stopped until the preview ends. Use the Pharo tools: what the agent would send is printed here. Ctrl-C ends the preview${config.service === false ? "" : " and starts the agent again"}.\n`
    : `Previewing on 127.0.0.1:${started.port}, sending nothing. Restart your agent host, and any image you started yourself, then use the Pharo tools: what the agent would send is printed here. Ctrl-C ends the preview and puts your settings back.\n`);
  await started.done;
  if (joined) {
    // Not when leave ran meanwhile: there is no service of this home's to start any more.
    if (config.service === false) console.log("The agent is not started again: no service runs it. Run the agent command to send.");
    else console.log(restart() ? "The agent runs again." : refusals.length > 0 ? `The agent is not started again: ${refusals.at(-1)}.` : "The agent is not started again: its service is gone.");
    fs.rmSync(previewMark(agentDirectory), { force: true });
  }
}

async function agent() {
  if (readAgentConfig(agentDirectory) === undefined) fail("No agent is installed: run join first.");
  await runAgent(agentDirectory);
}

/** This package's version, which its agent carries. */
const ownVersion = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const commands = { join, leave, status, preview, agent };

/**
 * Runs a participant's command.
 *
 * @param {string[]} args the command line after the program's name
 * @param {{ study?: string, program?: string }} [options] the study's directory, as its package gives it, and the program's name for the usage
 */
export async function main(args, options = {}) {
  // A test sets PHARO_AGENT_TELEMETRY_DRY_RUN; it is obeyed under node --test only.
  if (process.env.PHARO_AGENT_TELEMETRY_DRY_RUN && !process.env.NODE_TEST_CONTEXT) fail("PHARO_AGENT_TELEMETRY_DRY_RUN is for this package's tests only.");
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      endpoint: { type: "string" },
      token: { type: "string" },
      force: { type: "boolean" },
      "no-service": { type: "boolean" },
      copy: { type: "string" },
      yes: { type: "boolean" },
      study: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  values = parsed.values;
  const [command] = parsed.positionals;
  const directory = options.study ?? values.study;
  try {
    study = directory === undefined ? undefined : readStudy(directory);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  files = settingsFiles();
  agentDirectory = configDirectory(agentTool);
  service = serviceOf(agentDirectory);
  const program = options.program ?? (study ? studyCommand(study) : "pharo-agent-telemetry --study <directory>");
  if (values.help || command === undefined) {
    console.log(usage(program, study));
  } else if (Object.hasOwn(commands, command)) {
    try {
      await commands[command]();
    } catch (error) {
      // What went wrong in one line, never a stack.
      fail(`${command} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    fail(`Unknown command ${command}.\n\n${usage(program, study)}`);
  }
}
