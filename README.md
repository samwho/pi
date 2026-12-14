# Pi configuration

Personal configuration for [Pi](https://pi.dev/). Pi runs directly on the host;
there is no VM or sandbox launcher.

## Requirements

- [mise](https://mise.jdx.dev/)
- this repository checked out at `~/.pi`
- `~/.pi/bin` on `PATH`

For example:

```bash
export PATH="$HOME/.pi/bin:$PATH"
```

## Setup and updates

```bash
~/.pi/bin/pi-update
```

This command:

- links [`mise.toml`](mise.toml) as the global mise configuration;
- installs or upgrades Pi and the shared command-line tools; and
- updates the Pi packages declared in [`agent/settings.json`](agent/settings.json).

Run Pi normally from any project directory:

```bash
pi
pi -c
pi -p "Summarize this repository"
```

`bin/pi` is a transparent launcher for the mise-managed Pi executable. It does
not alter arguments, environment variables, session behavior, tools, or the
working directory.

## Call MCP tools from scripts

`bin/pi-mcp` makes one explicit MCP tool call without a model turn. It uses
only the named server in the global Pi MCP configuration and reuses Pi's saved
sign-in. It does not load project config or extension hooks. It uses the SDK
from the mise-managed Pi installation (tested with Pi 1.5.2).

```bash
pi-mcp SERVER TOOL '{"key":"value"}'
printf '%s\n' '{"key":"value"}' | pi-mcp SERVER TOOL -
```

Pass `--stream` instead of the JSON arguments to keep one connection open and
send one JSON object per line. It returns one JSON response per input line:
`{"ok":true,"result":...}` or `{"ok":false,...}`. One-shot mode prints the MCP
result and exits nonzero on failure. If the server needs sign-in, run
`pi mcp login SERVER` first.

## Configuration

Pi reads this checkout through its standard paths:

| Path | Purpose |
| --- | --- |
| `agent/settings.json` | Global Pi settings and installed packages. |
| `agent/extensions/` | Local Pi extensions; `chrome/` provides compact tool activity. |
| `agent/skills/` | Local skills maintained by this repository. |
| `agent/APPEND_SYSTEM.md` | Additional global agent instructions. |
| `agent/mcp.json` | Built-in MCP server configuration. |
| `mise.toml` | Pi and shared CLI tool installation. |

Tool calls use the fresh [`chrome`](agent/extensions/chrome/README.md) renderer:
compact activity, an indented list of nested codemode calls, formatted and
highlighted Bash commands, and details on expansion. It replaces the old `visuals/` extension entirely. Restart
Pi once after this replacement; the old extension's patches survive `/reload`.

`/fast` uses the local Codex model catalog (`$CODEX_HOME/models_cache.json`, or
`~/.codex/models_cache.json` by default) to discover advertised Fast tiers. For
OpenAI API models and when Codex has no tier metadata for a model, it uses a
snapshot of OpenAI's published Fast pricing. Refresh the snapshot with
`node bin/update-fast-pricing.mjs`, then run `/reload` in Pi. The footer shows
published short-context API prices, not Codex subscription usage rates.

Credentials, sessions, installed package contents, and other mutable state are
ignored by Git and remain under `~/.pi/agent` on the host.
