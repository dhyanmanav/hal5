import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import { readCookie } from './session.mjs';
import { HttpError, EMAIL_RE, normEmail } from './util.mjs';

const STATE_COOKIE = 'hk_google_state';
const STATE_TTL_SECONDS = 600;
const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
let cachedKeys = null;
let keysExpireAt = 0;

function config() {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_REDIRECT_URI: redirectUri } = process.env;
  if (!clientId || !clientSecret || !redirectUri) throw new HttpError(503, 'Google sign-in is not configured.');
  let redirect;
  try { redirect = new URL(redirectUri); } catch { throw new HttpError(503, 'Google redirect URL is not valid.'); }
  const localHttp = redirect.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirect.hostname);
  if ((redirect.protocol !== 'https:' && !localHttp) || redirect.pathname !== '/api/auth/google/callback' || redirect.search || redirect.hash) {
    throw new HttpError(503, 'Google redirect URL must use HTTPS and end in /api/auth/google/callback.');
  }
  return { clientId, clientSecret, redirectUri: redirect.href };
}

function signingSecret() {
  const key = process.env.SESSION_SECRET;
  if (!key || key.length < 32) throw new HttpError(503, 'Server is not configured (SESSION_SECRET missing or too short).');
  return key;
}

function signState(body) {
  return createHmac('sha256', signingSecret()).update(body).digest('base64url');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookieHeader(req, value, maxAge) {
  const secure = new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
  return `${STATE_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export function clearGoogleStateCookie(req) {
  return cookieHeader(req, '', 0);
}

export function readGoogleOAuthState(req) {
  const token = readCookie(req, STATE_COOKIE);
  if (!token) return null;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined || !safeEqual(signature, signState(body))) return null;
  try {
    const state = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (typeof state.exp !== 'number' || state.exp < Date.now()) return null;
    if (!safeEqual(state.state, new URL(req.url).searchParams.get('state'))) return null;
    if (typeof state.verifier !== 'string' || typeof state.nonce !== 'string') return null;
    return state;
  } catch {
    return null;
  }
}

export function startGoogleOAuth(req, inviteCode = '') {
  const { clientId, redirectUri } = config();
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const invite = /^[A-Z0-9]{8}$/.test(String(inviteCode).toUpperCase()) ? String(inviteCode).toUpperCase() : '';
  const body = Buffer.from(JSON.stringify({ state, verifier, nonce, invite, exp: Date.now() + STATE_TTL_SECONDS * 1000 })).toString('base64url');
  const signedState = `${body}.${signState(body)}`;
  const authorize = new URL(GOOGLE_AUTHORIZE);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  const headers = new Headers({ location: authorize.toString(), 'cache-control': 'no-store' });
  headers.append('set-cookie', cookieHeader(req, signedState, STATE_TTL_SECONDS));
  return new Response(null, { status: 302, headers });
}

async function googleKeys(force = false) {
  if (!force && cachedKeys && keysExpireAt > Date.now()) return cachedKeys;
  const response = await fetch(GOOGLE_JWKS, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new HttpError(503, 'Google verification keys are temporarily unavailable.');
  const data = await response.json();
  if (!Array.isArray(data.keys)) throw new HttpError(503, 'Google returned invalid verification keys.');
  const maxAge = Number(response.headers.get('cache-control')?.match(/max-age=(\d+)/i)?.[1]) || 3600;
  cachedKeys = data.keys;
  keysExpireAt = Date.now() + Math.min(maxAge, 86400) * 1000;
  return cachedKeys;
}

async function verifyGoogleIdToken(idToken, expectedNonce, clientId) {
  if (typeof idToken !== 'string' || idToken.length > 12000) throw new HttpError(401, 'Google did not return a valid identity token.');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new HttpError(401, 'Google identity token is malformed.');
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch {
    throw new HttpError(401, 'Google identity token is malformed.');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new HttpError(401, 'Google identity token uses an unsupported signature.');
  let jwk = (await googleKeys()).find((key) => key.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find((key) => key.kid === header.kid);
  if (!jwk) throw new HttpError(401, 'Google identity token signature is unknown.');
  let verified = false;
  try {
    verified = verifySignature(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(parts[2], 'base64url'),
    );
  } catch {}
  if (!verified) throw new HttpError(401, 'Google identity token signature is invalid.');
  const validIssuer = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
  const verifiedEmail = claims.email_verified === true || claims.email_verified === 'true';
  const expiry = Number(claims.exp);
  const issuedAt = Number(claims.iat);
  const validAudience = Array.isArray(claims.aud) ? claims.aud.includes(clientId) : claims.aud === clientId;
  const missingAuthorizedParty = Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== clientId;
  if (
    !validAudience || missingAuthorizedParty || (claims.azp && claims.azp !== clientId) || !validIssuer ||
    !Number.isFinite(expiry) || expiry <= Math.floor(Date.now() / 1000) ||
    !Number.isFinite(issuedAt) || issuedAt > Math.floor(Date.now() / 1000) + 60 ||
    !safeEqual(claims.nonce, expectedNonce) || typeof claims.sub !== 'string' || !claims.sub || !verifiedEmail
  ) {
    throw new HttpError(401, 'Google identity does not match this sign-in request.');
  }
  const email = normEmail(claims.email);
  if (!EMAIL_RE.test(email)) throw new HttpError(401, 'Google did not provide a verified email address.');
  return { email, sub: claims.sub, name: String(claims.name || email).slice(0, 120) };
}

export async function exchangeGoogleCode(code, state) {
  const { clientId, clientSecret, redirectUri } = config();
  const tokenResponse = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: state.verifier,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!tokenResponse.ok) throw new HttpError(401, 'Google sign-in could not be completed. Try again.');
  const tokens = await tokenResponse.json();
  return verifyGoogleIdToken(tokens.id_token, state.nonce, clientId);
}
