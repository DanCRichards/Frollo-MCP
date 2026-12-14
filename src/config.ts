import { homedir } from "node:os";
import { join } from "node:path";

const env = (name: string, fallback?: string): string | undefined => {
  const v = process.env[name];
  return v !== undefined && v.trim() !== "" ? v.trim() : fallback;
};

const authUrl = env("FROLLO_AUTH_URL", "https://id-sandbox.frollo.us")!.replace(/\/+$/, "");
const redirectPort = Number(env("FROLLO_REDIRECT_PORT", "8765"));

export const config = {
  clientId: env("FROLLO_CLIENT_ID"),
  domain: env("FROLLO_DOMAIN", "api-sandbox.frollo.us")!,
  authorizeUrl: env("FROLLO_AUTHORIZE_URL", `${authUrl}/oauth/authorize`)!,
  tokenUrl: env("FROLLO_TOKEN_URL", `${authUrl}/oauth/token`)!,
  apiUrl: env("FROLLO_API_URL", "https://frollolabs-staging.frollo.us/api")!.replace(/\/+$/, ""),
  scope: env("FROLLO_SCOPE", "offline_access openid email")!,
  redirectPort,
  redirectUri: env("FROLLO_REDIRECT_URI", `http://127.0.0.1:${redirectPort}/callback`)!,
  staticAccessToken: env("FROLLO_ACCESS_TOKEN"),
  tokenFile: env("FROLLO_TOKEN_FILE", join(homedir(), ".frollo-mcp", "tokens.json"))!,
  headers: {
    "X-Api-Version": env("FROLLO_API_VERSION", "2.35")!,
    "X-Bundle-Id": env("FROLLO_BUNDLE_ID", "us.frollo.Frollo")!,
    "X-Device-Version": env("FROLLO_DEVICE_VERSION", "MCP")!,
    "X-Software-Version": env("FROLLO_SOFTWARE_VERSION", "frollo-mcp-0.1.0")!,
  },
};
