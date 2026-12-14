import { config } from "./config.js";
import { forceRefresh, getAccessToken } from "./auth.js";

type Query = Record<string, string | number | boolean | Array<string | number> | undefined>;

function buildUrl(path: string, query: Query = {}): string {
  const url = new URL(`${config.apiUrl}${path}`);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === "") continue;
    url.searchParams.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  return url.toString();
}

/** GET a Frollo Client API path (e.g. "/v2/aggregation/transactions"). */
export async function frolloGet<T = unknown>(path: string, query?: Query): Promise<T> {
  const url = buildUrl(path, query);
  const { token, source } = await getAccessToken();

  const doFetch = (bearer: string) =>
    fetch(url, {
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearer}`,
        ...config.headers,
      },
    });

  let res = await doFetch(token);
  if (res.status === 401 && source === "oauth") {
    const fresh = await forceRefresh();
    if (fresh) res = await doFetch(fresh);
  }

  const text = await res.text();
  if (!res.ok) {
    const hint =
      res.status === 401
        ? source === "env-token"
          ? " (FROLLO_ACCESS_TOKEN was rejected; sign in with frollo_login instead)"
          : " (sign in again with frollo_login)"
        : "";
    throw new Error(`Frollo API ${res.status} on GET ${path}${hint}: ${text.slice(0, 800)}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}
