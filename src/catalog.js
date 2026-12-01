// What scripts/catalog.js makes of what the Pharo tools say of themselves,
// and how the allowlist takes in the catalog it writes: a study's
// catalog.json, the tools the projects it covers publish (MCP's, PLexus's
// and any other's), the words of their own names, the classes MCP names
// exceptions by and the codes PLexus refuses with.
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { catalogSchema, nameWords } from "./rules.js";

/**
 * The words of a name, as the filter reads a name it checks: split on `_`,
 * `-` and camelCase, in lower case, those that start with a letter, one
 * letter long too (the `a` of `NotAClass`).
 *
 * @param {string} name
 */
export function wordsOf(name) {
  return nameWords(name).filter((word) => /^[a-z][a-z0-9]*$/.test(word));
}

/**
 * The words of the string and symbol literals of a project's code, as an
 * image read them from its methods: those of a literal with a name's shape,
 * which is how a name the project gives (an argument, a value, an error
 * code) is written; sentences and paths left out.
 *
 * @param {string[]} literals
 * @returns {Set<string>}
 */
export function literalWords(literals) {
  return new Set(literals.filter((each) => typeof each === "string" && /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(each)).flatMap(wordsOf));
}

/**
 * The words of a tool as `tools/list` gives it: of its name, and of the
 * names and enum values of its input schema's properties, nested ones too.
 * Descriptions are sentences, not names, and are left out.
 *
 * @param {{ name: string, inputSchema?: any }} tool
 * @returns {Set<string>}
 */
export function toolWords(tool) {
  const words = new Set(wordsOf(tool.name));
  const visit = (schema) => {
    if (schema === null || typeof schema !== "object") return;
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      for (const word of wordsOf(name)) words.add(word);
      for (const value of property?.enum ?? []) for (const word of wordsOf(String(value))) words.add(word);
      visit(property);
    }
    visit(schema.items);
    if (typeof schema.additionalProperties === "object") visit(schema.additionalProperties);
    for (const key of ["anyOf", "oneOf", "allOf"]) for (const each of schema[key] ?? []) visit(each);
  };
  visit(tool.inputSchema);
  return words;
}

/**
 * The Pharo versions a catalog was read in, by their major: those its
 * `images` name (`MCP 4.9.0 in Pharo-14.0.0+build...`).
 *
 * @param {{ images?: string[] } | undefined} catalog
 * @returns {number[]}
 */
export function pharoVersionsRead(catalog) {
  const versions = (catalog?.images ?? []).map((each) => /\bin Pharo-([0-9]+)\./.exec(each)?.[1]).filter((each) => each !== undefined).map(Number);
  return [...new Set(versions)].sort((a, b) => a - b);
}

/**
 * The Pharo versions `--pharo` names: majors, separated by commas, a range
 * written `10-15`.
 *
 * @param {string} text
 * @returns {number[]}
 */
export function pharoVersionsGiven(text) {
  const versions = [];
  for (const part of text.split(",").map((each) => each.trim()).filter((each) => each.length > 0)) {
    const range = /^([0-9]{1,3})(?:-([0-9]{1,3}))?$/.exec(part);
    if (range === null) throw new Error(`--pharo ${text}: give Pharo versions by their major, such as 10-15 or 10,12,14.`);
    const [from, to] = [Number(range[1]), Number(range[2] ?? range[1])];
    if (to < from) throw new Error(`--pharo ${text}: ${part} ends before it starts.`);
    for (let version = from; version <= to; version += 1) versions.push(version);
  }
  if (versions.length === 0) throw new Error(`--pharo ${text}: give Pharo versions by their major, such as 10-15 or 10,12,14.`);
  return [...new Set(versions)].sort((a, b) => a - b);
}

/**
 * What a catalog changes of the one it replaces: the releases it was read
 * from, and the names each set gains and loses.
 *
 * @param {any} before the catalog replaced, or undefined for none
 * @param {any} after
 */
export function catalogChanges(before, after) {
  const releases = Object.keys({ ...before?.releases, ...after.releases })
    .filter((name) => before?.releases?.[name] !== after.releases[name])
    .map((name) => ({ name, from: before?.releases?.[name], to: after.releases[name] }));
  const sets = Object.keys({ ...before?.sets, ...after.sets }).sort().map((name) => {
    const old = new Set(before?.sets?.[name] ?? []);
    const now = new Set(after.sets[name] ?? []);
    return { name, added: [...now].filter((each) => !old.has(each)).sort(), removed: [...old].filter((each) => !now.has(each)).sort() };
  }).filter(({ added, removed }) => added.length + removed.length > 0);
  return { releases, sets };
}

/**
 * catalogChanges in lines for a person: each release that moved, then each
 * set that changed, at most `shown` names of each side.
 *
 * @param {ReturnType<typeof catalogChanges>} changes
 * @param {number} [shown]
 * @returns {string[]}
 */
export function changeLines({ releases, sets }, shown = 12) {
  const names = (list) => (list.length <= shown ? list.join(", ") : `${list.slice(0, shown).join(", ")} and ${list.length - shown} more`);
  if (releases.length === 0 && sets.length === 0) return ["Nothing changed but the date."];
  return [
    ...releases.map(({ name, from, to }) => `${name}: ${from ?? "none"} -> ${to ?? "none"}`),
    ...(sets.length === 0 ? ["No set changed."] : sets.flatMap(({ name, added, removed }) => [
      ...(added.length > 0 ? [`${name}: +${added.length} (${names(added)})`] : []),
      ...(removed.length > 0 ? [`${name}: -${removed.length} (${names(removed)})`] : []),
    ])),
  ];
}

/**
 * The allowlist with the catalog's sets among its own.
 *
 * @param {any} allowlist a study's allowlist.json
 * @param {any} catalog a study's catalog.json
 */
export function withCatalog(allowlist, catalog) {
  for (const name of Object.keys(catalog.sets)) {
    if (name in allowlist.sets) throw new Error(`${name} is both in the allowlist and in the catalog.`);
  }
  return { ...allowlist, catalogPublished: catalog.published, releases: catalog.releases, sets: { ...allowlist.sets, ...catalog.sets } };
}

/**
 * The catalog the agents may add to their filter's sets from, as it is
 * signed and served: the form of catalog the rules read, a date, the
 * releases it was read from, and the sets that grow with them (the
 * allowlist's `grows`), as the collector's configuration is generated with;
 * and the study's release it is signed from, which tells an agent of an
 * older one that a newer one is out.
 *
 * @param {any} allowlist the allowlist with the catalog's sets (readAllowlist)
 * @param {string} published when it was signed, as an ISO date
 * @param {{ name: string, version: string }} [study] the study's package
 */
export function catalogPayload(allowlist, published, study) {
  return {
    schema: catalogSchema,
    published,
    releases: allowlist.releases,
    sets: Object.fromEntries(Object.keys(allowlist.grows).map((name) => [name, allowlist.sets[name]])),
    ...(study ? { study: { name: study.name, version: study.version } } : {}),
  };
}

/**
 * A catalog signed as the collector serves it: its JSON text, and the
 * Ed25519 signature of that text by the administrators' private key, which
 * the agents check with the public key the package ships.
 *
 * @param {any} payload catalogPayload's
 * @param {string} privateKey PEM
 */
export function signCatalog(payload, privateKey) {
  const text = JSON.stringify(payload);
  return `${JSON.stringify({ payload: text, signature: sign(null, Buffer.from(text, "utf8"), createPrivateKey(privateKey)).toString("base64") })}\n`;
}

/** The public key of a private one, as the agents take it: the `x` of its JWK. */
export function publicKeyOf(privateKey) {
  return /** @type {string} */ (createPublicKey(createPrivateKey(privateKey)).export({ format: "jwk" }).x);
}
