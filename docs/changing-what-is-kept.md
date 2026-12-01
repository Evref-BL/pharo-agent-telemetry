# Changing what is kept

Edit the study's `allowlist.json`, then `npx @evref-bl/pharo-agent-telemetry generate`,
which rewrites `telemetry-transform.mjs`, `collector/` and
`docs/participants.md`. `npx @evref-bl/pharo-agent-telemetry check` fails while any is
stale. Each rule has a fixture in `rules/`, a request and the spans it keeps:
`check` requires the agent's filter to keep exactly those, and the
collector, run in Docker, too, which also gets a span carrying everything the
allowlist forbids. An allowlist that lists the resource attribute
`pharo_agent_telemetry.filter.version` has the agent stamp each span with
the study's version, in place of any a tool sent, so a span without it was
kept by an older filter. One that lists the span attributes
`pharo_agent_telemetry.participant.weeks`, `.recent_sessions` or
`.first_of_week` has the agent say, of each span with a session, the whole
weeks since it first ran after `join`, the sessions it saw start in the seven
days up to that one's start (that one included), and whether that session is
the first it saw start in its week, in the shape the allowlist gives them
(`buckets` for bands). The agent remembers what it needs in `participant.json`
beside it; the collector, which cannot know them, keeps those that arrive. A tool that starts sending an attribute needs it here
too, or both drop it: run a session with `preview`, or against a local
collector and `audit` its archive, to see what arrives.

A name an agent chooses is kept only when it is a published tool's or made
of the vocabulary's words: those of the study's `catalog.json` and of the
allowlist's own `guessed words`. An exception's class is kept only when it
is one MCP can name, by its nearest class in Pharo's own packages or MCP's,
which only an image of each Pharo version knows; a PLexus error code only
when it is one PLexus refuses with.

The catalog is what the releases say of themselves. For each release of MCP,
PLexus or another project the study covers, run

```sh
npx @evref-bl/pharo-agent-telemetry catalog [--plexus <version>] [--pharo <versions>] [--project <name>=<checkout>]...
npx @evref-bl/pharo-agent-telemetry generate
```

- PLexus, the latest release unless `--plexus` names one (or the
  `dist/cli.js` of a build), installed once in `~/.cache/pharo-agent-telemetry`,
  lists its own tools through `plexus mcp`, and its library the codes it
  refuses with (`refusalCodes`): `PLexus tools` and `PLexus error codes`.
- PLexus makes a disposable image of each Pharo version, with the MCP release
  it pins and MCP's Telemetry group. There MCP lists every tool (a
  `tools.json` of `"*"`), `MCP tools`, names the exception types it reports
  (`MCPOpenTelemetryObservabilityBackend exceptionTypeNames`), `MCP exception
  classes`, and `scripts/catalog-image.st` reads the string and symbol
  literals of its packages' methods, tests left out. `project words` are the
  words of those with a name's shape (the names MCP gives arguments, values
  and error codes), and of the tools' names, arguments and enum values.
- The Pharo versions are `--pharo`'s (`10-15`, or `10,12,14`), else those the
  catalog was read in, then each newer one PLexus has a template of. A version
  whose image cannot be made or read is said, and left out.
- `--mcp <checkout>` reads an MCP not released yet: PLexus loads it from the
  checkout instead of its pin.

It runs isolated: a configuration folder of its own, a PLexus scope of its
own (`telemetrycatalog`), nothing recorded, and no setting of the operator's.
It says, set by set, the names the catalog gains and loses. A name a catalog
could not add, not of its set's strict shape, is left out and said.

A project that adds its own tools to MCP in an image (MCP records a call to
one with `pharo.mcp.tool.origin` `other`) is named with `--project`. Its
baseline is loaded into each image from the checkout, in the source
directory its `.project` names, keeping the image's MCP. The tools the image
then lists go in a set of its own, `<name> tools`; the words of their names
and arguments, and of the literals of the packages the load added that
define a tool, in `<name> words`; its commit under `releases`. Their names
are kept once the allowlist lists `<name> tools` under `published` and
`<name> words` under `vocabulary`, and both under `grows` for later catalogs
to add to them; `catalog` says which it does not list. A project's exception
classes need nothing: MCP names them by their nearest class in Pharo's or
its own.

Until then, a tool or word a release adds is dropped, or kept as `_OTHER`.
`releases` in the catalog names the releases it was read from, `images` the
images it read, and `published` when.

The agents already installed need no new package for it: deployed and
signed again (`sign-catalog`), the catalog reaches them within a day.
An agent sending to its study's collector asks `catalogUrl` for it at most
once a day, and takes it only when its Ed25519 signature holds by
`catalogPublicKey` (never a key of small order, which anyone can sign for),
its form (`schema`) is the one its filter reads, and its date (`published`,
the signing time, `YYYY-MM-DDTHH:MM:SS(.mmm)Z`) is later than the one in use
and no later than tomorrow on the machine's clock; it then filters with it
from the next request on, keeps it in `catalog.json` beside its settings for
its next start, and `status` shows its date, its releases and what it added.
A catalog only adds, and only to the sets the allowlist's `grows` names (the
tools, the words, PLexus's error codes, the exception classes), each member
of its set's strict shape and at most `catalogAdditionCap` a set; any other
member is left out on its own. The agent hosts and the other sets come from
the study's package alone, and the rules stay code, so a catalog never
changes which attributes are kept or in what shape. `sign-catalog` refuses a
catalog the agents would trim, and a date in the future. A change to the
allowlist needs a new package of the study, and a change to the rules, or to
a set's form, a new one of this package and then of the study: raise
`catalogSchema` in `src/rules.js` when the form changes, so that older agents
refuse the catalogs they cannot read. A compromised key is replaced only by
a study's package naming a new one, which participants get by joining
again.
