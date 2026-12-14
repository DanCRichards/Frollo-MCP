import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { dirname } from "node:path";
import { spawn } from "node:child_process";
import { config } from "./config.js";

export interface StoredTokens {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  /** Unix ms when the access token expires */
  expires_at: number;
  scope?: string;
}

interface TokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  created_at?: number;
  scope?: string;
}

const b64url = (buf: Buffer) =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// ---------- token storage ----------

export async function loadTokens(): Promise<StoredTokens | null> {
  try {
    return JSON.parse(await readFile(config.tokenFile, "utf8")) as StoredTokens;
  } catch {
    return null;
  }
}

async function saveTokens(t: StoredTokens): Promise<void> {
  await mkdir(dirname(config.tokenFile), { recursive: true, mode: 0o700 });
  await writeFile(config.tokenFile, JSON.stringify(t, null, 2), { mode: 0o600 });
  await chmod(config.tokenFile, 0o600);
}

export async function clearTokens(): Promise<void> {
  await rm(config.tokenFile, { force: true });
}

// ---------- token endpoint ----------

async function tokenRequest(body: Record<string, string>): Promise<StoredTokens> {
  const res = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ domain: config.domain, client_id: requireClientId(), ...body }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Frollo token endpoint returned ${res.status}: ${text.slice(0, 500)}`);
  }
  const data = JSON.parse(text) as TokenResponse;
  const expiresIn = data.expires_in ?? 1800;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    token_type: data.token_type ?? "Bearer",
    expires_at: Date.now() + expiresIn * 1000,
    scope: data.scope,
  };
}

function requireClientId(): string {
  if (!config.clientId) {
    throw new Error("FROLLO_CLIENT_ID is not set. It is required for OAuth login and token refresh.");
  }
  return config.clientId;
}

async function refresh(tokens: StoredTokens): Promise<StoredTokens> {
  if (!tokens.refresh_token) throw new Error("No refresh token stored; run the login again.");
  const fresh = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
  });
  // Some servers don't rotate refresh tokens; keep the old one in that case.
  fresh.refresh_token ??= tokens.refresh_token;
  await saveTokens(fresh);
  return fresh;
}

// ---------- access token resolution: OAuth first, static token fallback ----------

export type AuthSource = "oauth" | "env-token";

export async function getAccessToken(): Promise<{ token: string; source: AuthSource }> {
  const stored = await loadTokens();
  if (stored) {
    // Refresh 60s before expiry
    if (Date.now() < stored.expires_at - 60_000) {
      return { token: stored.access_token, source: "oauth" };
    }
    if (stored.refresh_token) {
      try {
        const fresh = await refresh(stored);
        return { token: fresh.access_token, source: "oauth" };
      } catch (err) {
        if (!config.staticAccessToken) throw err;
        // fall through to the static token
      }
    }
  }
  if (config.staticAccessToken) {
    return { token: config.staticAccessToken, source: "env-token" };
  }
  throw new Error(
    "Not signed in to Frollo. Run the frollo_login tool (or `npm run login`) to sign in with OAuth, " +
      "or set FROLLO_ACCESS_TOKEN as a fallback.",
  );
}

/** Force a refresh after the API rejects a token. Returns null if no refresh is possible. */
export async function forceRefresh(): Promise<string | null> {
  const stored = await loadTokens();
  if (!stored?.refresh_token) return null;
  try {
    return (await refresh(stored)).access_token;
  } catch {
    return null;
  }
}

// ---------- Authorization Code + PKCE login ----------

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    /* user can open the URL manually */
  }
}

let pendingLogin: Promise<StoredTokens> | null = null;

export interface LoginHandle {
  authorizeUrl: string;
  done: Promise<StoredTokens>;
}

/**
 * Starts a local callback server, opens the browser at Frollo's authorize URL, and resolves
 * once the code has been exchanged for tokens (or rejects after `timeoutMs`).
 */
export async function startLogin(timeoutMs = 5 * 60_000): Promise<LoginHandle> {
  const clientId = requireClientId();
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  const redirect = new URL(config.redirectUri);

  const authorize = new URL(config.authorizeUrl);
  authorize.search = new URLSearchParams({
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    client_id: clientId,
    redirect_uri: config.redirectUri,
    scope: config.scope,
    domain: config.domain,
    state,
  }).toString();

  let server: Server;
  const done = new Promise<StoredTokens>((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("Timed out waiting for the Frollo login to finish in the browser."));
    }, timeoutMs);

    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", config.redirectUri);
      if (url.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      const finish = (status: number, msg: string) => {
        res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<html><body style="font-family:sans-serif"><h2>${msg}</h2>You can close this tab.</body></html>`);
      };
      const error = url.searchParams.get("error");
      if (error) {
        finish(400, "Frollo login failed");
        clearTimeout(timer);
        server.close();
        reject(new Error(`Frollo login error: ${error} ${url.searchParams.get("error_description") ?? ""}`));
        return;
      }
      if (url.searchParams.get("state") !== state) {
        finish(400, "Login state mismatch");
        return; // keep waiting for the genuine redirect
      }
      const code = url.searchParams.get("code");
      if (!code) {
        finish(400, "No authorization code received");
        return;
      }
      try {
        const tokens = await tokenRequest({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: config.redirectUri,
          scope: config.scope,
        });
        await saveTokens(tokens);
        finish(200, "Signed in to Frollo");
        resolve(tokens);
      } catch (err) {
        finish(500, "Token exchange failed");
        reject(err);
      } finally {
        clearTimeout(timer);
        server.close();
      }
    });
    server.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not start the local callback server on ${config.redirectUri}: ${err.message}`));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server!.once("listening", resolve);
    server!.once("error", reject);
    server!.listen(Number(redirect.port || 80), redirect.hostname);
  });

  pendingLogin = done.finally(() => {
    pendingLogin = null;
  });
  pendingLogin.catch(() => {});
  openBrowser(authorize.toString());
  return { authorizeUrl: authorize.toString(), done };
}

export function loginInProgress(): boolean {
  return pendingLogin !== null;
}
