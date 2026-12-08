// HTTP instrument for the blind breaker — runs ONE declarative HTTP vector against a live LOCAL
// system and judges the last response. The vector is data authored from the contract; this file
// is the only thing that acts on it, so the author never gets a shell (see vector-breaker.mjs).
//
//   { "requests": [ { "method": "POST", "path": "/cart/items", "headers": {...}, "body": {...} }, ... ],
//     "expect":   { "status": 200, "json": [ { "pointer": "/count", "equals": 1 } ] } }
//
// Boundaries, all enforced here:
//   - the system URL must be local (isLocalTarget, the same consent gate as the UI instrument);
//   - every path is resolved against the system URL and must stay on its origin;
//   - redirects are never followed (the 3xx itself is what the vector observes);
//   - every request has a timeout; a network error or timeout is INSTRUMENT-BROKEN, never VIOLATED;
//   - a request that got no HTTP answer is sent once more only when sending it twice cannot change
//     what the vector observes (see isRetryableNetworkError); an HTTP answer is never sent again.
// Result: HOLDS | VIOLATED | INSTRUMENT-BROKEN (+ reason, expected, actual).

import { isDeepStrictEqual } from "node:util";
import { DEFAULT_LOCAL_PATTERN, isLocalTarget } from "./resolvers/gstack-browse.mjs";

export const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
export const MAX_REQUESTS = 20;
const SPEC_KEYS = new Set(["requests", "expect"]);
const REQUEST_KEYS = new Set(["method", "path", "headers", "body"]);
const EXPECT_KEYS = new Set(["status", "json"]);
const CHECK_KEYS = new Set(["pointer", "equals"]);
const DEFAULT_TIMEOUT_MS = 10_000;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const extraKeys = (obj, allowed) => Object.keys(obj).filter((k) => !allowed.has(k));

// EARS-V6/V6a: a vector's Host header is checked, not trusted blindly, and not blanket-rejected.
// The TCP connection always dials systemUrl itself (a Host header can never redirect it), but an
// unrestricted value would let the live system answer "as" an arbitrary hostname.
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6_BRACKET_RE = /^\[.*\]$/;
const stripPort = (value) => String(value).replace(/:\d+$/, "");
const registrableDomain = (hostname) => hostname.split(".").slice(-2).join(".");

export function isAcceptableHost(headerValue, systemUrl) {
  // RFC 9110 §3.2: a Host identifier (hostname) is case-insensitive. The WHATWG URL parser always
  // lowercases systemUrl's own .hostname, so comparing a differently-cased header value with ===
  // would wrongly reject a legitimate same-host probe (e.g. "Host: EXAMPLE.COM").
  const value = stripPort(headerValue).toLowerCase();
  const hostname = new URL(systemUrl).hostname;
  // EARS-V6a: an IP literal or a single-label hostname gets no registrable-domain widening — the
  // naive last-two-labels rule on "127.0.0.1" would yield ".0.1" and wrongly accept "evil.0.1".
  if (IPV4_RE.test(hostname) || IPV6_BRACKET_RE.test(hostname) || !hostname.includes(".")) {
    return value === hostname;
  }
  return value === hostname || value.endsWith(`.${registrableDomain(hostname)}`);
}

function validateRequest(req, i, origin, systemUrl) {
  const at = `requests[${i}]`;
  if (!isObject(req)) return `${at} must be an object`;
  const extra = extraKeys(req, REQUEST_KEYS);
  if (extra.length) return `${at} has unknown key(s): ${extra.join(", ")}`;
  if (!HTTP_METHODS.has(req.method)) return `${at}.method must be one of ${[...HTTP_METHODS].join(", ")}`;
  if (typeof req.path !== "string" || !req.path.startsWith("/")) return `${at}.path must be an absolute path (starts with "/")`;
  // The resolved origin is the guard: "//host" and "/\host" both start with "/" yet leave the system.
  let resolved;
  try {
    resolved = new URL(req.path, systemUrl);
  } catch {
    return `${at}.path is not a valid URL path`;
  }
  if (resolved.origin !== origin) return `${at}.path leaves the system's origin`;
  if (req.headers !== undefined) {
    if (!isObject(req.headers)) return `${at}.headers must be an object`;
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v !== "string") return `${at}.headers.${k} must be a string`;
      if (k.toLowerCase() === "host" && !isAcceptableHost(v, systemUrl)) {
        return `${at}.headers.host is not an accepted Host value: ${v}`;
      }
    }
  }
  if (req.body !== undefined && (req.method === "GET" || req.method === "HEAD")) return `${at}: ${req.method} cannot carry a body`;
  return null;
}

function validateExpect(expect) {
  if (!isObject(expect)) return "expect must be an object";
  const extra = extraKeys(expect, EXPECT_KEYS);
  if (extra.length) return `expect has unknown key(s): ${extra.join(", ")}`;
  if (expect.status === undefined && expect.json === undefined) return "expect must check status or json (an empty expect holds for any response)";
  if (expect.status !== undefined && !Number.isInteger(expect.status)) return "expect.status must be an integer";
  if (expect.json !== undefined) {
    if (!Array.isArray(expect.json) || expect.json.length === 0) return "expect.json must be a non-empty array";
    for (const [i, c] of expect.json.entries()) {
      if (!isObject(c) || extraKeys(c, CHECK_KEYS).length || typeof c.pointer !== "string" || !("equals" in c)) {
        return `expect.json[${i}] must be { pointer, equals }`;
      }
    }
  }
  return null;
}

// null when the spec is runnable against systemUrl, else the reason it is not.
export function validateHttpSpec(spec, systemUrl) {
  if (!isObject(spec)) return "http spec must be an object";
  const extra = extraKeys(spec, SPEC_KEYS);
  if (extra.length) return `http spec has unknown key(s): ${extra.join(", ")}`;
  if (!Array.isArray(spec.requests) || spec.requests.length === 0) return "http.requests must be a non-empty array";
  if (spec.requests.length > MAX_REQUESTS) return `http.requests may hold at most ${MAX_REQUESTS} requests`;
  let origin;
  try {
    origin = new URL(systemUrl).origin;
  } catch {
    return `system URL is not a URL: ${systemUrl}`;
  }
  for (const [i, req] of spec.requests.entries()) {
    const why = validateRequest(req, i, origin, systemUrl);
    if (why) return why;
  }
  return spec.expect === undefined ? null : validateExpect(spec.expect);
}

// RFC 6901 JSON Pointer lookup.
export function jsonPointer(doc, pointer) {
  if (pointer === "") return { found: true, value: doc };
  if (!pointer.startsWith("/")) return { found: false };
  let node = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (node === null || typeof node !== "object" || !Object.prototype.hasOwnProperty.call(node, key)) return { found: false };
    node = node[key];
  }
  return { found: true, value: node };
}

function judge(expect, response) {
  if (!expect) return { result: "HOLDS" };
  if (expect.status !== undefined && response.status !== expect.status) {
    return { result: "VIOLATED", reason: `status ${response.status}, expected ${expect.status}` };
  }
  if (expect.json) {
    let doc;
    try {
      doc = JSON.parse(response.text);
    } catch {
      return { result: "VIOLATED", reason: "response body is not JSON" };
    }
    for (const check of expect.json) {
      const hit = jsonPointer(doc, check.pointer);
      if (!hit.found) return { result: "VIOLATED", reason: `${check.pointer} is absent` };
      if (!isDeepStrictEqual(hit.value, check.equals)) {
        return { result: "VIOLATED", reason: `${check.pointer} is ${JSON.stringify(hit.value)}, expected ${JSON.stringify(check.equals)}` };
      }
    }
  }
  return { result: "HOLDS" };
}

function requestInit(req, timeoutMs) {
  const headers = { ...(req.headers || {}) };
  let body;
  if (req.body !== undefined) {
    if (typeof req.body === "string") body = req.body;
    else {
      body = JSON.stringify(req.body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
    }
  }
  return { method: req.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) };
}

// Step log: what the breaker actually sent and saw, kept so a verdict can be replayed. Redaction and
// truncation apply to the log only; the wire request is built from the untouched spec.
export const MAX_LOGGED_BODY = 4096;
const SECRET_HEADER_RE = /secret|token|auth|key|cookie/i;
// Names of body fields and query parameters whose value is hidden in the log.
const SECRET_FIELD_RE = /secret|token|auth|key|cookie|passw|credential/i;
const REDACTED = "[redacted]";

const truncateBody = (text) =>
  text === undefined || text.length <= MAX_LOGGED_BODY ? text : `${text.slice(0, MAX_LOGGED_BODY)}…[truncated, ${text.length - MAX_LOGGED_BODY} more chars]`;

const redactHeaders = (headers) => Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, SECRET_HEADER_RE.test(k) ? REDACTED : v]));

export function redactUrl(href) {
  const url = new URL(href);
  // A token is often sent as the user part alone (https://<token>@host), so both parts go.
  if (url.username) url.username = REDACTED;
  if (url.password) url.password = REDACTED;
  for (const name of new Set(url.searchParams.keys())) if (SECRET_FIELD_RE.test(name)) url.searchParams.set(name, REDACTED);
  return url.href;
}

// A JSON body with a secret-looking field is logged re-serialized with that value hidden; any
// other body is logged as it was. A secret outside a named JSON field is not recognised.
function redactBody(text) {
  if (typeof text !== "string" || !SECRET_FIELD_RE.test(text)) return text;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  let hidden = false;
  const walk = (value) => {
    if (Array.isArray(value)) return value.map(walk);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => (SECRET_FIELD_RE.test(k) ? ((hidden = true), [k, REDACTED]) : [k, walk(v)])));
  };
  const clean = walk(parsed);
  return hidden ? JSON.stringify(clean) : text;
}

function stepRecord(method, url, init, status, text) {
  return {
    method,
    url: redactUrl(url),
    request: { headers: redactHeaders(init.headers), body: truncateBody(redactBody(init.body)) },
    response: { status, body: truncateBody(redactBody(text)) },
  };
}

// A request that ended with no HTTP answer may be sent once more, but only when a second send cannot
// change what the vector observes. A vector is a stateful sequence, so a write that may have reached
// the system is never repeated: that could turn a network drop into a false VIOLATED.
//   - any method: the failure shows the request never left as a whole request (the connection was
//     never usable, or the write itself failed);
//   - GET and HEAD only: the connection was lost at any later point.
// Never repeated: a timeout (the system may still be working on it), a refused connection (nothing
// listens there), and anything this list does not name.
const NEVER_SENT_CODES = new Set(["EPIPE", "UND_ERR_CONNECT_TIMEOUT", "EAI_AGAIN"]);
const NEVER_SENT_MESSAGE_RE = /socket disconnected before secure TLS connection was established/i;
const CONNECTION_LOST_CODES = new Set(["ECONNRESET", "UND_ERR_SOCKET"]);

function causeChain(err) {
  const chain = [];
  for (let e = err; e && typeof e === "object" && chain.length < 5; e = e.cause) chain.push(e);
  return chain;
}

export function isRetryableNetworkError(method, err) {
  const chain = causeChain(err);
  if (chain.length === 0 || chain.some((e) => e.name === "TimeoutError" || e.name === "AbortError")) return false;
  if (chain.some((e) => NEVER_SENT_CODES.has(e.code) || NEVER_SENT_MESSAGE_RE.test(String(e.message)))) return true;
  return (method === "GET" || method === "HEAD") && chain.some((e) => CONNECTION_LOST_CODES.has(e.code));
}

const describeNetworkError = (err, timeoutMs) =>
  err && err.name === "TimeoutError" ? `timed out after ${timeoutMs} ms` : String(err && err.cause ? err.cause.message || err.cause : err);

export const DEFAULT_RETRY_WAIT_MS = 500;

export async function runHttpVector({
  systemUrl,
  spec,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  localPattern = DEFAULT_LOCAL_PATTERN,
  invariant = null,
  retryWaitMs = DEFAULT_RETRY_WAIT_MS,
  fetchImpl = fetch,
}) {
  const steps = [];
  const broken = (reason) => ({ invariant, result: "INSTRUMENT-BROKEN", reason, steps });
  if (!isLocalTarget(systemUrl, localPattern)) {
    return broken(`target is not local: ${systemUrl} — the autonomous breaker only drives local test/staging systems`);
  }
  const invalid = validateHttpSpec(spec, systemUrl);
  if (invalid) return broken(invalid);

  let last;
  for (const [i, req] of spec.requests.entries()) {
    const url = new URL(req.path, systemUrl);
    const attempt = async () => {
      const init = requestInit(req, timeoutMs);
      const res = await fetchImpl(url, init);
      return { init, status: res.status, text: await res.text() };
    };
    const at = `requests[${i}] ${req.method} ${req.path} could not complete: `;
    let got;
    let retried;
    try {
      got = await attempt();
    } catch (err) {
      const first = describeNetworkError(err, timeoutMs);
      if (!isRetryableNetworkError(req.method, err)) return broken(at + first);
      await new Promise((resolve) => setTimeout(resolve, retryWaitMs));
      try {
        got = await attempt();
        retried = first;
      } catch (again) {
        return broken(`${at}${describeNetworkError(again, timeoutMs)} (sent again once after: ${first})`);
      }
    }
    last = { status: got.status, text: got.text };
    const step = stepRecord(req.method, url.href, got.init, last.status, last.text);
    steps.push(retried ? { ...step, retried } : step);
  }
  const verdict = judge(spec.expect, last);
  return {
    invariant,
    ...verdict,
    expected: spec.expect ?? null,
    actual: { status: last.status, body: last.text.slice(0, 500) },
    steps,
  };
}
