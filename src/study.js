// A study: who collects, what they keep, and what they tell participants, as
// data in a directory of its own. This package runs any study and names
// none; a study's package hands its directory to src/cli.js.
//
// A study's directory holds:
//
// - package.json: its name, the package participants run with npx, and its
//   version, which the filter generated from it carries;
// - study.json: its id, its collector, who answers for it, and what the
//   participants page says of its purpose and retention (below);
// - allowlist.json and catalog.json: what is kept, and the names that grow
//   with the Pharo tools' releases;
// - rules/: a fixture per rule, a request and the spans the rules keep of it;
// - what `pharo-agent-telemetry generate` makes of them: the filter
//   (telemetry-transform.mjs), the collector (collector/) and the
//   participants page (docs/participants.md).
//
// study.json's collector facts stay null until the collector is deployed and
// whoever runs the study named: `join` refuses the study's collector until
// those it needs are set, the participants page says what is missing rather
// than inventing it, and `check-release` refuses to publish while it says so.
// A study under a law that asks for more, such as the GDPR's data protection
// officer and supervisory authority, sets `dpo` and `text.authority` too.
import fs from "node:fs";
import path from "node:path";
import { weakPublicKey } from "./agent.js";
import { withCatalog } from "./catalog.js";

/**
 * @typedef {object} Study
 * @property {string} directory where it is
 * @property {string} id one word that names it in the agent's settings: `join` of another study refuses until `leave`
 * @property {string} name its package's name, which participants run with npx
 * @property {string} version its package's version
 * @property {string | undefined} page where participants read its participants page
 * @property {Collector} collector
 * @property {{ purpose: string, why: string, retention: string, authority?: string, publication?: string, eligibility?: string }} text what the participants page says of it alone; authority, when set, is where participants can complain, such as a data protection authority; publication, when set, says who else may receive the data, in place of "Nobody else receives it."; eligibility, when set, who may join, said before how to
 *
 * @typedef {object} Collector
 * @property {string} [endpoint] the collector's public URL
 * @property {string} [token] the shared token. Public: it keeps scanners out, not people
 * @property {{ name: string, contact: string }} [controller] who runs the study and decides why and how the data is processed (under the GDPR, its controller), and how a participant reaches them
 * @property {string} [dpo] how a participant reaches a data protection officer, for a study that has one; `join` does not wait for it
 * @property {{ provider: string, region: string, importer: string, archive: string } | { provider: string, region: string, keeps: true, copies?: { by: string, into: string }[] }} [host] where the data is: who hosts the collector's machine (under the GDPR, a processor when not the controller), and its region; then either what runs the scheduled job that copies the archive every day and deletes it, and where it keeps it, or `keeps: true` for a machine that keeps its archive, with the jobs that copy it and where each puts its copy
 * @property {string} [catalogUrl] where the agents ask for a newer catalog: a URL on the collector's own host, which serves it as /pharo-agent-telemetry/catalog.json
 * @property {string} [catalogPublicKey] the Ed25519 public key the agents check a catalog's signature with, as `sign-catalog --new-key` prints it; the private key is the operators' alone
 */

/** The files of a study's directory, by what they are. */
export const studyFiles = {
  study: "study.json",
  allowlist: "allowlist.json",
  catalog: "catalog.json",
  filter: "telemetry-transform.mjs",
  collector: "collector",
  page: path.join("docs", "participants.md"),
  rules: "rules",
};

/** The facts of a collector, in the order `join` names what is missing. */
const collectorFacts = ["endpoint", "token", "controller", "dpo", "host", "catalogUrl", "catalogPublicKey"];

/** The facts a study's law may ask for, which `join` does not wait for. */
const optionalFacts = ["dpo"];

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** The values of an object without its nulls, which study.json writes for what is not set yet. */
const set = (object) => Object.fromEntries(Object.entries(object ?? {}).filter(([, value]) => value !== null && value !== undefined));

/**
 * Refuses text the participants page would render as anything but text: a
 * tag, a comment or a code fence could hide what follows it.
 */
function unmarked(name, text) {
  if (/[<>]|```|~~~/.test(text)) throw new Error(`${studyFiles.study}: ${name} holds <, > or a code fence, which the participants page would not show as written.`);
}

/**
 * Refuses a host that is neither of the two the participants page describes:
 * a provider's machine emptied by an import that copies the archive into a
 * store (`importer`, `archive`), or a machine that keeps its archive
 * (`keeps: true`), with the copies made of it (`copies`, each `by` a job,
 * `into` a store).
 */
function hostFacts(host, line) {
  if (typeof host !== "object" || Array.isArray(host)) throw new Error(`${studyFiles.study}: collector.host is an object.`);
  const keeps = host.keeps === true;
  const facts = keeps ? ["provider", "region", "keeps", "copies"] : ["provider", "region", "importer", "archive"];
  for (const name of Object.keys(host)) {
    if (!facts.includes(name)) throw new Error(`${studyFiles.study}: collector.host.${name} is no fact of a host that ${keeps ? "keeps its archive" : "an import empties"} (${facts.join(", ")}).`);
  }
  for (const name of facts.filter((name) => name !== "keeps" && name !== "copies")) line(`collector.host.${name}`, host[name]);
  if (!keeps) return;
  const copies = host.copies ?? [];
  if (!Array.isArray(copies)) throw new Error(`${studyFiles.study}: collector.host.copies is a list.`);
  copies.forEach((copy, index) => {
    if (typeof copy !== "object" || copy === null || Object.keys(copy).some((name) => name !== "by" && name !== "into")) throw new Error(`${studyFiles.study}: collector.host.copies[${index}] holds by and into alone.`);
    line(`collector.host.copies[${index}].by`, copy.by);
    line(`collector.host.copies[${index}].into`, copy.into);
  });
}

/**
 * A study, read from its directory.
 *
 * @param {string} directory
 * @returns {Study}
 */
export function readStudy(directory) {
  const absolute = path.resolve(directory);
  let study;
  let pkg;
  try {
    study = readJson(path.join(absolute, studyFiles.study));
    pkg = readJson(path.join(absolute, "package.json"));
  } catch (error) {
    throw new Error(`${absolute} is not a study: it needs a package.json and a ${studyFiles.study} (${error instanceof Error ? error.message : error}).`);
  }
  if (typeof study.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(study.id)) throw new Error(`${studyFiles.study} needs an id of lowercase letters, digits and dashes.`);
  // The name goes into the tools' settings files and the commands the page gives, the version into the filter: npm's own shapes only.
  if (typeof pkg.name !== "string" || !/^(?:@[a-z0-9][a-z0-9._~-]{0,63}\/)?[a-z0-9][a-z0-9._~-]{0,127}$/.test(pkg.name)) throw new Error("package.json needs a name npm takes, lowercase and on one line.");
  if (typeof pkg.version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) throw new Error("package.json needs a version of the form 1.2.3.");
  if (study.page !== null && study.page !== undefined && !/^https:\/\/[^\s<>()[\]`]+$/.test(study.page)) throw new Error(`${studyFiles.study}: page is an https:// URL.`);
  const text = study.text ?? {};
  for (const name of ["purpose", "why", "retention"]) {
    if (typeof text[name] !== "string" || text[name].trim() === "") throw new Error(`${studyFiles.study} needs text.${name}, which the participants page says.`);
    unmarked(`text.${name}`, text[name]);
  }
  for (const name of ["authority", "publication", "eligibility"]) {
    if (text[name] === undefined || text[name] === null) continue;
    if (typeof text[name] !== "string" || text[name].trim() === "") throw new Error(`${studyFiles.study}: text.${name}, when set, is text.`);
    unmarked(`text.${name}`, text[name]);
  }
  const collector = set(study.collector);
  for (const name of Object.keys(collector)) {
    if (!collectorFacts.includes(name)) throw new Error(`${studyFiles.study}: collector.${name} is no collector fact (${collectorFacts.join(", ")}).`);
  }
  const line = (name, each) => {
    if (typeof each !== "string" || each.trim() === "" || /[\r\n]/.test(each)) throw new Error(`${studyFiles.study}: ${name} is text on one line.`);
    unmarked(name, each);
  };
  for (const [name, value] of Object.entries(collector)) {
    if (name === "host") hostFacts(value, line);
    else for (const [part, each] of typeof value === "object" ? Object.entries(value) : [["", value]]) line(`collector.${name}${part ? `.${part}` : ""}`, each);
  }
  return { directory: absolute, id: study.id, name: pkg.name, version: pkg.version, page: study.page ?? undefined, collector, text };
}

/**
 * A study's allowlist with its catalog's sets, as the rules read it.
 *
 * @param {Study | string} study a study, or its directory
 */
export function readAllowlist(study) {
  const directory = typeof study === "string" ? study : study.directory;
  return withCatalog(readJson(path.join(directory, studyFiles.allowlist)), readJson(path.join(directory, studyFiles.catalog)));
}

/** Where a file of a study is. */
export const studyPath = (study, file) => path.join(study.directory, studyFiles[file]);

/** How participants run a study's package. */
export const studyCommand = (study) => `npx ${study.name}`;

/** Whether a URL is on the same host as the collector's endpoint, over HTTPS as it is. */
function onHostOf(url, endpoint) {
  try {
    const target = new URL(url);
    const base = new URL(endpoint);
    return target.host === base.host && target.protocol === base.protocol;
  } catch {
    return false;
  }
}

/**
 * Whether `join --endpoint` names the study's collector, however its URL is
 * written (a trailing slash, the host's case): then it is joined as the
 * study's, with its token, its catalog and its readiness checks.
 *
 * @param {string | undefined} endpoint what --endpoint gave, undefined for none
 * @param {string | undefined} ours the study's collector
 */
export function isStudyCollector(endpoint, ours) {
  if (endpoint === undefined) return true;
  if (ours === undefined) return false;
  try {
    const given = new URL(endpoint);
    const theirs = new URL(ours);
    return given.origin === theirs.origin && given.pathname.replace(/\/+$/, "") === theirs.pathname.replace(/\/+$/, "") && given.search === theirs.search;
  } catch {
    return false;
  }
}

/**
 * Why an endpoint is no collector's, or undefined when it is one: a URL,
 * over HTTPS (or HTTP when `https` is not required), without credentials,
 * naming the collector's base rather than its /v1/traces.
 *
 * @param {string} endpoint
 * @param {{ https?: boolean }} [options]
 */
export function endpointProblem(endpoint, { https = false } = {}) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return `${endpoint} is not a URL`;
  }
  if (url.protocol !== "https:" && (https || url.protocol !== "http:")) return `${endpoint} is not ${https ? "an https" : "an http or https"} URL`;
  if (url.username || url.password) return `${endpoint} holds credentials: give the token with --token`;
  if (/\/v1\/traces\/?$/.test(url.pathname)) return `${endpoint} names /v1/traces: give the collector's base URL, to which the agent adds it`;
  return undefined;
}

/**
 * What `join` lacks before it may send to the study's collector, by name: an
 * endpoint that is no HTTPS collector's is lacking too, and so is a catalog
 * URL on another host than the collector's, and a public key anyone could
 * sign for.
 *
 * @param {Collector} collector
 */
export function missingForJoin(collector) {
  return collectorFacts.filter((name) => {
    const value = collector[name];
    if (value === undefined) return !optionalFacts.includes(name);
    // The agent sends over verified TLS, to a collector reached by name.
    if (name === "endpoint") return endpointProblem(value, { https: true }) !== undefined;
    if (name === "catalogUrl") return collector.endpoint !== undefined && !onHostOf(value, collector.endpoint);
    if (name === "catalogPublicKey") return weakPublicKey(value);
    return false;
  });
}
