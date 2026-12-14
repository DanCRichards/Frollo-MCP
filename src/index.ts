#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { config } from "./config.js";
import { clearTokens, loadTokens, loginInProgress, startLogin } from "./auth.js";
import { frolloGet } from "./frollo.js";

const json = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});

const fail = (err: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
});

async function authStatus() {
  const t = await loadTokens();
  const oauth = t
    ? {
        signedIn: true,
        accessTokenExpiresAt: new Date(t.expires_at).toISOString(),
        accessTokenExpired: Date.now() >= t.expires_at,
        canRefresh: Boolean(t.refresh_token),
      }
    : { signedIn: false };
  return {
    activeMethod: t ? "oauth" : config.staticAccessToken ? "env-token (fallback)" : "none",
    oauth,
    envTokenConfigured: Boolean(config.staticAccessToken),
    loginInProgress: loginInProgress(),
    clientIdConfigured: Boolean(config.clientId),
    apiUrl: config.apiUrl,
    domain: config.domain,
    redirectUri: config.redirectUri,
  };
}

const ids = z
  .array(z.number().int())
  .optional();

function buildServer(): McpServer {
  const server = new McpServer({ name: "frollo", version: "0.1.0" });

  // ---------- auth ----------

  server.registerTool(
    "frollo_auth_status",
    {
      title: "Frollo sign-in status",
      description: "Shows whether the server is signed in to Frollo via OAuth or using the FROLLO_ACCESS_TOKEN fallback.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => json(await authStatus()),
  );

  server.registerTool(
    "frollo_login",
    {
      title: "Sign in to Frollo",
      description:
        "Starts an OAuth (Authorization Code + PKCE) sign-in. Opens the Frollo login page in the user's browser " +
        "and waits for them to finish. Tokens are saved locally and refreshed automatically.",
      inputSchema: {
        waitSeconds: z
          .number()
          .int()
          .min(0)
          .max(300)
          .default(120)
          .describe("How long to wait for the browser sign-in before returning. 0 returns the URL immediately."),
      },
    },
    async ({ waitSeconds }) => {
      try {
        if (loginInProgress()) {
          return json({ status: "already_in_progress", message: "Finish the sign-in already open in the browser." });
        }
        const { authorizeUrl, done } = await startLogin();
        const message =
          "A browser window should have opened for Frollo sign-in. If not, open the URL below.";
        if (waitSeconds === 0) return json({ status: "started", message, authorizeUrl });

        const result = await Promise.race([
          done.then(() => "signed_in" as const),
          new Promise<"waiting">((r) => setTimeout(() => r("waiting"), waitSeconds * 1000)),
        ]);
        if (result === "signed_in") return json({ status: "signed_in", ...(await authStatus()) });
        return json({
          status: "waiting",
          message: `${message} The sign-in is still open for a few more minutes; call frollo_auth_status to check.`,
          authorizeUrl,
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "frollo_logout",
    {
      title: "Sign out of Frollo",
      description: "Deletes the locally stored Frollo OAuth tokens.",
      inputSchema: {},
      annotations: { destructiveHint: true },
    },
    async () => {
      await clearTokens();
      return json({ status: "signed_out", ...(await authStatus()) });
    },
  );

  // ---------- data ----------

  server.registerTool(
    "frollo_list_accounts",
    {
      title: "List Frollo accounts",
      description: "Lists the user's aggregated bank accounts (id, provider, name, balances, type). Use the ids to filter transactions.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return json(await frolloGet("/v2/aggregation/accounts"));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "frollo_list_transactions",
    {
      title: "List / search Frollo transactions",
      description:
        "Lists transactions, newest first. Without dates Frollo returns the last month. Max 500 per page; " +
        "use paging.cursors.after from the response as `after` to fetch the next page.",
      inputSchema: {
        from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD, inclusive"),
        to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD, inclusive"),
        account_ids: ids.describe("Only these account ids"),
        transaction_ids: ids.describe("Only these transaction ids"),
        transaction_category_ids: ids,
        merchant_ids: ids,
        search_term: z.string().optional().describe("Matches original, simple or user description"),
        base_type: z.enum(["credit", "debit", "other", "unknown"]).optional(),
        status: z.enum(["posted", "pending", "scheduled"]).optional(),
        budget_category: z.enum(["income", "living", "lifestyle", "goals", "one_off"]).optional(),
        min_amount: z.number().optional(),
        max_amount: z.number().optional(),
        tags: z.array(z.string()).optional().describe("Transactions containing these user tags"),
        transaction_type: z.string().optional().describe("e.g. fee, interest_charged"),
        account_included: z.boolean().optional(),
        transaction_included: z.boolean().optional(),
        size: z.number().int().min(1).max(500).optional().describe("Page size, max 500"),
        after: z.string().optional().describe("Cursor from paging.cursors.after"),
        before: z.string().optional().describe("Cursor from paging.cursors.before"),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const { after, before, ...rest } = args;
        // Frollo returns cursors wrapped in quotes in some responses; strip them.
        const clean = (c?: string) => c?.replace(/^"+|"+$/g, "");
        return json(
          await frolloGet("/v2/aggregation/transactions", {
            ...rest,
            after: clean(after),
            before: clean(before),
          }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "frollo_get_transaction",
    {
      title: "Get a Frollo transaction",
      description: "Gets one transaction by id.",
      inputSchema: { transaction_id: z.number().int() },
      annotations: { readOnlyHint: true },
    },
    async ({ transaction_id }) => {
      try {
        return json(await frolloGet(`/v2/aggregation/transactions/${transaction_id}`));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "frollo_transactions_summary",
    {
      title: "Frollo transactions summary",
      description: "Returns the count and summed amount of transactions matching the filters.",
      inputSchema: {
        from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        account_ids: ids,
        transaction_ids: ids,
        base_type: z.enum(["credit", "debit"]).optional(),
        account_included: z.boolean().optional(),
        transaction_included: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        return json(await frolloGet("/v2/aggregation/transactions/summary", args));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "frollo_list_categories",
    {
      title: "List Frollo transaction categories",
      description: "Lists transaction categories (ids and names) for use as transaction_category_ids filters.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return json(await frolloGet("/v2/aggregation/transactions/categories"));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "frollo_list_merchants",
    {
      title: "List / search Frollo merchants",
      description: "Lists or searches merchants, for use as merchant_ids filters.",
      inputSchema: {
        search_term: z.string().optional(),
        merchant_ids: ids,
        size: z.number().int().min(1).max(500).optional(),
        after: z.number().int().optional(),
        before: z.number().int().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        return json(await frolloGet("/v2/aggregation/merchants", args));
      } catch (err) {
        return fail(err);
      }
    },
  );

  return server;
}

// ---------- CLI entry ----------

async function main() {
  const cmd = process.argv[2];
  if (cmd === "login") {
    const { authorizeUrl, done } = await startLogin();
    console.error(`Opening Frollo sign-in in your browser. If it doesn't open, visit:\n${authorizeUrl}\n`);
    await done;
    console.error(`Signed in. Tokens saved to ${config.tokenFile}`);
    return;
  }
  if (cmd === "logout") {
    await clearTokens();
    console.error("Signed out.");
    return;
  }
  if (cmd === "status") {
    console.log(JSON.stringify(await authStatus(), null, 2));
    return;
  }
  const server = buildServer();
  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
