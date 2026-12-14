# Frollo MCP server

An MCP server that reads transaction data from the [Frollo Client API](https://developer.frollo.com.au/docs/frollo-api).

## Auth: OAuth first, token as a fallback

1. **OAuth login (preferred).** Authorization Code + PKCE against Frollo's identity server. A browser window opens, you sign in, and a local callback (`http://127.0.0.1:8765/callback`) receives the code. Tokens go to `~/.frollo-mcp/tokens.json` (mode 600). The access token is refreshed automatically with the refresh token, and again on a 401.
2. **`FROLLO_ACCESS_TOKEN` (fallback).** Used only when there's no saved OAuth login, or the refresh fails.

## Setup

```bash
npm install
npm run build
```

You need a **client ID from Frollo**, and the redirect URI (`http://127.0.0.1:8765/callback` by default) has to be registered for that client. See `.env.example` for every setting.

Sign in once from a terminal (or ask Claude to call the `frollo_login` tool):

```bash
FROLLO_CLIENT_ID=your-client-id npm run login
```

`npm run status` shows which auth method is active; `npm run logout` deletes the saved tokens.

## Add to Claude Code

```bash
claude mcp add frollo --scope user \
  -e FROLLO_CLIENT_ID=your-client-id \
  -e FROLLO_DOMAIN=api-sandbox.frollo.us \
  -- node /Users/dan.richards/Developer/Frollo-MCP/dist/index.js
```

## Add to the Claude desktop app (Chat / Cowork)

In `~/Library/Application Support/Claude/claude_desktop_config.json`, under `mcpServers`:

```json
"frollo": {
  "command": "/Users/dan.richards/.nvm/versions/node/v24.11.1/bin/node",
  "args": ["/Users/dan.richards/Developer/Frollo-MCP/dist/index.js"],
  "env": {
    "FROLLO_CLIENT_ID": "your-client-id",
    "FROLLO_DOMAIN": "api-sandbox.frollo.us"
  }
}
```

## Tools

| Tool | What it does |
|---|---|
| `frollo_auth_status` | Which auth method is active, token expiry |
| `frollo_login` | Starts the OAuth browser sign-in |
| `frollo_logout` | Deletes saved tokens |
| `frollo_list_accounts` | `GET /v2/aggregation/accounts` |
| `frollo_list_transactions` | `GET /v2/aggregation/transactions`: dates, accounts, categories, merchants, search, amounts, status, tags, cursor paging (max 500/page) |
| `frollo_get_transaction` | `GET /v2/aggregation/transactions/{id}` |
| `frollo_transactions_summary` | `GET /v2/aggregation/transactions/summary` (count + sum) |
| `frollo_list_categories` | `GET /v2/aggregation/transactions/categories` |
| `frollo_list_merchants` | `GET /v2/aggregation/merchants` |

All tools are read-only against Frollo.

## Environments

Defaults point at Frollo's sandbox/staging hosts from the docs (`id-sandbox.frollo.us`, `frollolabs-staging.frollo.us/api`, domain `api-sandbox.frollo.us`). For your tenant, override `FROLLO_AUTH_URL`, `FROLLO_API_URL` and `FROLLO_DOMAIN`. The docs show `id-sandbox` for the authorize URL but `id-staging` for the token URL; if token exchange fails, set `FROLLO_TOKEN_URL` explicitly.
