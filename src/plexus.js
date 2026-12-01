// How scripts/catalog.js reaches the Pharo tools: a PLexus release, its
// `plexus` command, whose answers are JSON, and `plexus mcp`, the MCP server
// it lists its own tools and an image's through. Operators only: the
// participants' commands never load this.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const plexusPackage = "@evref-bl/plexus";

/** Where this package keeps what it downloads for the operators' commands. */
function cacheHome() {
  const xdg = process.env.XDG_CACHE_HOME;
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, "pharo-agent-telemetry");
  if (process.platform === "win32" && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, "pharo-agent-telemetry");
  return path.join(os.homedir(), ".cache", "pharo-agent-telemetry");
}

/** npm, as a command run on this machine; its standard output. */
function npm(args) {
  const result = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { encoding: "utf8", shell: process.platform === "win32" });
  if (result.status !== 0) throw new Error(`npm ${args.join(" ")}: ${(result.stderr || result.stdout || String(result.error)).trim()}`);
  return result.stdout;
}

/**
 * A PLexus to run: the `dist/cli.js` of a build, given by its path, or a
 * release, given by its version (`latest` when none), installed once in this
 * package's cache. Its library is the `index.js` beside its command.
 *
 * @param {string | undefined} given
 * @returns {{ cli: string, library: string, label: string }}
 */
export function plexusRelease(given) {
  if (given !== undefined && (given.endsWith(".js") || given.includes("/") || given.includes("\\"))) {
    const cli = path.resolve(given);
    if (!fs.existsSync(cli)) throw new Error(`--plexus ${given}: no such file. Give a PLexus version, or the dist/cli.js of a build.`);
    return { cli, library: path.join(path.dirname(cli), "index.js"), label: cli };
  }
  const version = given === undefined || given === "latest" ? npm(["view", plexusPackage, "version"]).trim() : given;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`--plexus ${given}: give a PLexus version (1.6.0, latest), or the dist/cli.js of a build.`);
  const prefix = path.join(cacheHome(), `plexus-${version}`);
  const installed = path.join(prefix, "node_modules", "@evref-bl", "plexus", "dist");
  if (!fs.existsSync(path.join(installed, "cli.js"))) {
    console.log(`Installing ${plexusPackage}@${version} in ${prefix}.`);
    npm(["install", "--prefix", prefix, "--no-save", "--no-audit", "--no-fund", "--loglevel=error", `${plexusPackage}@${version}`]);
  }
  return { cli: path.join(installed, "cli.js"), library: path.join(installed, "index.js"), label: `${plexusPackage}@${version}` };
}

/** What PLexus's library exports, from the release given. */
export async function plexusLibrary(release) {
  return import(pathToFileURL(release.library).href);
}

/** A refusal of the `plexus` command: its code says which. */
export class PlexusRefusal extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * The `plexus` command of a release, run with an environment of the
 * caller's: each call answers its JSON result, or throws its refusal.
 *
 * @param {string} cli
 * @param {NodeJS.ProcessEnv} env
 */
export function plexusCommand(cli, env) {
  return (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8", maxBuffer: 1 << 26 });
    let answer;
    try {
      answer = JSON.parse(result.stdout);
    } catch {
      answer = undefined;
    }
    if (result.status !== 0 || answer?.ok === false) {
      throw new PlexusRefusal(answer?.code ?? "failed", `plexus ${args.join(" ")}: ${answer?.error ?? (result.stderr || result.stdout || String(result.error)).trim()}`);
    }
    return answer;
  };
}

/**
 * A session with `plexus mcp`: the MCP server that lists PLexus's own tools,
 * and those of the images of its scope that run, and forwards calls to them.
 */
export class McpSession {
  /**
   * @param {string} cli
   * @param {NodeJS.ProcessEnv} env
   */
  static async open(cli, env) {
    const session = new McpSession(spawn(process.execPath, [cli, "mcp"], { env, stdio: ["pipe", "pipe", "pipe"] }));
    const answer = await session.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pharo-agent-telemetry", version: "0" } });
    session.serverInfo = answer.serverInfo ?? {};
    session.notify("notifications/initialized");
    return session;
  }

  /** @param {import("node:child_process").ChildProcessWithoutNullStreams} server */
  constructor(server) {
    this.server = server;
    this.serverInfo = {};
    this.answers = new Map();
    this.id = 0;
    this.stderr = "";
    let buffered = "";
    server.stdout.setEncoding("utf8");
    server.stdout.on("data", (chunk) => {
      buffered += chunk;
      let end;
      while ((end = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        this.answers.get(message.id)?.(message);
      }
    });
    server.stderr.setEncoding("utf8");
    server.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    this.exited = new Promise((resolve) => server.on("exit", resolve));
  }

  /** Sends a request, and answers its result; an error answer, an exit or a timeout throws. */
  request(method, params, timeoutMs = 120_000) {
    this.id += 1;
    const id = this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`plexus mcp did not answer ${method} within ${timeoutMs / 1000} s.`)), timeoutMs);
      this.answers.set(id, (message) => {
        clearTimeout(timer);
        this.answers.delete(id);
        if (message.error) reject(new Error(`plexus mcp refused ${method}: ${message.error.message ?? JSON.stringify(message.error)}`));
        else resolve(message.result);
      });
      this.exited.then(() => {
        clearTimeout(timer);
        reject(new Error(`plexus mcp exited before answering ${method}.${this.stderr ? ` It said: ${this.stderr.trim()}` : ""}`));
      });
      this.server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })}\n`);
    });
  }

  notify(method) {
    this.server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  /** Every tool the server lists now, page after page. */
  async listTools() {
    const tools = [];
    let cursor;
    do {
      const page = await this.request("tools/list", cursor === undefined ? {} : { cursor });
      tools.push(...(page.tools ?? []));
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  /** Evaluates Smalltalk in an image through its `evaluate` tool; an error answer throws. */
  async evaluate(image, code, timeoutSeconds = 600) {
    const answer = await this.request("tools/call", { name: "evaluate", arguments: { image, code, timeoutSeconds } }, (timeoutSeconds + 30) * 1000);
    const text = (answer.content ?? []).map((each) => each.text ?? "").join("\n");
    if (answer.isError) throw new Error(`evaluate in ${image}: ${text}`);
    return text;
  }

  async close() {
    this.server.stdin.end();
    let timer;
    await Promise.race([this.exited, new Promise((resolve) => {
      timer = setTimeout(resolve, 15_000);
    })]);
    clearTimeout(timer);
    this.server.kill();
  }
}

/** A Smalltalk string literal of a text. */
export const smalltalkString = (text) => `'${text.replaceAll("'", "''")}'`;
