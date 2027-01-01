import crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import * as z from 'zod';

// Minimal OAuth 2.1 authorization server for MCP clients: public clients, PKCE (S256) and
// rotating refresh tokens. State lives in Firestore because Cloud Run instances come and go.
// firestore.rules deny browsers every collection used here. Codes and tokens are stored hashed.

export const SCOPE = 'family-hub';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const ACCESS_TOKEN_TTL_MS = 60 * MINUTE;
const REFRESH_TOKEN_TTL_MS = 90 * DAY;
const REQUEST_TTL_MS = 15 * MINUTE;
const CODE_TTL_MS = 2 * MINUTE;
const UNUSED_CLIENT_TTL_MS = 30 * DAY;
// A client that lost the response of a refresh may retry with the old token for this long.
const ROTATION_GRACE_MS = MINUTE;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const FORBIDDEN_SCHEMES = new Set([
  'javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'ws:', 'wss:', 'ftp:',
]);

export class OAuthError extends Error {
  constructor(code, description, status = 400) {
    super(description);
    this.code = code;
    this.status = status;
  }
}

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');
const expiresIn = (ms) => Timestamp.fromMillis(Date.now() + ms);
const isExpired = (doc) => Boolean(doc.expiresAt) && doc.expiresAt.toMillis() <= Date.now();

/** https, http on loopback, or an app scheme such as cursor:// — never a script-capable scheme. */
export function isAllowedRedirectUri(uri) {
  if (typeof uri !== 'string' || uri.length > 2000 || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return LOOPBACK_HOSTS.has(url.hostname);
  return !FORBIDDEN_SCHEMES.has(url.protocol) && /^[a-z][a-z0-9+.-]*:\/\//i.test(uri);
}

/** Exact match, except that native apps may use any loopback port (RFC 8252 §7.3). */
export function redirectUriMatches(requested, registered) {
  if (requested === registered) return true;
  if (!URL.canParse(requested) || !URL.canParse(registered)) return false;
  const a = new URL(requested);
  const b = new URL(registered);
  return (
    a.protocol === 'http:' &&
    b.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(a.hostname) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search
  );
}

function withParams(uri, params) {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  return url.href;
}

function parse(schema, input, code = 'invalid_request') {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new OAuthError(code, `${issue.path.join('.') || 'request'}: ${issue.message}`);
  }
  return result.data;
}

const registrationSchema = z.object({
  redirect_uris: z.array(z.string().refine(isAllowedRedirectUri, 'not an allowed redirect URI')).min(1).max(10),
  client_name: z.string().trim().max(100).optional(),
});
const clientParamsSchema = z.object({
  client_id: z.string().min(1).max(200),
  redirect_uri: z.string().optional(),
});
const authorizeSchema = z.object({
  response_type: z.literal('code'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'must be an S256 challenge'),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(4000).optional(),
  resource: z.string().optional(),
});
const codeGrantSchema = z.object({
  client_id: z.string().min(1).max(200),
  code: z.string().min(1).max(200),
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/, 'invalid format'),
  redirect_uri: z.string().optional(),
});
const refreshGrantSchema = z.object({
  client_id: z.string().min(1).max(200),
  refresh_token: z.string().min(1).max(200),
});

export function createOAuthStore(db) {
  const clients = db.collection('mcpClients');
  const requests = db.collection('mcpAuthRequests');
  const codes = db.collection('mcpAuthCodes');
  const grants = db.collection('mcpGrants');
  const tokens = db.collection('mcpTokens');

  /** Deletes a few expired documents; piggybacks on rare writes so no scheduler is needed. */
  async function sweepExpired() {
    try {
      const now = Timestamp.now();
      const snaps = await Promise.all(
        [clients, requests, codes, grants, tokens].map((c) =>
          c.where('expiresAt', '<=', now).limit(40).get()
        )
      );
      const batch = db.batch();
      for (const snap of snaps) for (const doc of snap.docs) batch.delete(doc.ref);
      await batch.commit();
    } catch (err) {
      console.error('mcp oauth sweep failed:', err);
    }
  }

  async function getClient(clientId) {
    if (!/^[A-Za-z0-9-]+$/.test(clientId)) return null;
    const snap = await clients.doc(clientId).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }

  async function revokeGrant(grantId) {
    await grants.doc(grantId).delete(); // tokens without a grant are dead; the sweep removes them
  }

  /** Writes a fresh access/refresh pair inside the transaction. */
  function issueTokens(tx, grantId, clientId) {
    const accessToken = `fha_${randomToken()}`;
    const refreshToken = `fhr_${randomToken()}`;
    tx.set(tokens.doc(sha256(accessToken)), {
      type: 'access', grantId, clientId, expiresAt: expiresIn(ACCESS_TOKEN_TTL_MS),
    });
    tx.set(tokens.doc(sha256(refreshToken)), {
      type: 'refresh', grantId, clientId, expiresAt: expiresIn(REFRESH_TOKEN_TTL_MS),
    });
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_MS / 1000,
      refresh_token: refreshToken,
      scope: SCOPE,
    };
  }

  /** Transactions return errors instead of throwing when a revocation has to be committed first. */
  async function runGrantTransaction(fn) {
    const result = await db.runTransaction(fn);
    if (result.error) throw result.error;
    return result.response;
  }

  async function exchangeCode(body) {
    const input = parse(codeGrantSchema, body);
    const ref = codes.doc(sha256(input.code));
    return runGrantTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const code = snap.data();
      const invalid = (why) => ({ error: new OAuthError('invalid_grant', why) });
      if (!code || code.clientId !== input.client_id) return invalid('Unknown authorization code.');
      if (code.usedAt) {
        tx.delete(grants.doc(code.grantId)); // replayed code: assume it leaked
        return invalid('Authorization code was already used.');
      }
      if (isExpired(code)) return invalid('Authorization code expired.');
      if (input.redirect_uri !== undefined && input.redirect_uri !== code.redirectUri) {
        return invalid('redirect_uri does not match the authorization request.');
      }
      const challenge = crypto.createHash('sha256').update(input.code_verifier).digest('base64url');
      if (challenge !== code.codeChallenge) return invalid('code_verifier does not match.');

      const grantId = crypto.randomUUID();
      tx.update(ref, { usedAt: Timestamp.now(), grantId });
      tx.set(grants.doc(grantId), {
        clientId: code.clientId,
        clientName: code.clientName,
        uid: code.uid,
        email: code.email,
        displayName: code.displayName,
        createdAt: new Date().toISOString(),
        expiresAt: expiresIn(REFRESH_TOKEN_TTL_MS),
      });
      return { response: issueTokens(tx, grantId, code.clientId) };
    });
  }

  async function exchangeRefreshToken(body) {
    const input = parse(refreshGrantSchema, body);
    const ref = tokens.doc(sha256(input.refresh_token));
    return runGrantTransaction(async (tx) => {
      const token = (await tx.get(ref)).data();
      const invalid = (why) => ({ error: new OAuthError('invalid_grant', why) });
      if (!token || token.type !== 'refresh' || token.clientId !== input.client_id || isExpired(token)) {
        return invalid('Refresh token is invalid or expired.');
      }
      const grantRef = grants.doc(token.grantId);
      if (!(await tx.get(grantRef)).exists) return invalid('Access was disconnected.');
      if (token.rotatedAt && Date.now() - token.rotatedAt.toMillis() > ROTATION_GRACE_MS) {
        tx.delete(grantRef); // replay of an old token: assume it leaked
        return invalid('Refresh token was already used.');
      }
      if (!token.rotatedAt) tx.update(ref, { rotatedAt: Timestamp.now() });
      tx.update(grantRef, { expiresAt: expiresIn(REFRESH_TOKEN_TTL_MS) });
      return { response: issueTokens(tx, token.grantId, token.clientId) };
    });
  }

  return {
    async registerClient(body) {
      const input = parse(registrationSchema, body, 'invalid_client_metadata');
      const clientId = crypto.randomUUID();
      const client = {
        name: input.client_name || 'MCP client',
        redirectUris: input.redirect_uris,
        createdAt: new Date().toISOString(),
        expiresAt: expiresIn(UNUSED_CLIENT_TTL_MS),
      };
      await clients.doc(clientId).set(client);
      void sweepExpired();
      return {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: SCOPE,
      };
    },

    /**
     * Validates an authorization request. Resolves to the URL the browser should go to next: our
     * consent page, or the client's redirect URI with an error. Throws when the redirect URI
     * itself cannot be trusted.
     */
    async startAuthorization(query, origin) {
      const { client_id, redirect_uri } = parse(clientParamsSchema, query);
      const client = await getClient(client_id);
      if (!client) throw new OAuthError('invalid_client', 'Unknown client_id. Remove the connector and add it again.');
      const redirectUri = redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : '');
      if (!client.redirectUris.some((uri) => redirectUriMatches(redirectUri, uri))) {
        throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client.');
      }
      try {
        const input = parse(authorizeSchema, query);
        if (input.resource && input.resource.replace(/\/$/, '') !== `${origin}/mcp`) {
          throw new OAuthError('invalid_target', `This server only protects ${origin}/mcp.`);
        }
        const requestId = randomToken();
        await requests.doc(requestId).set({
          clientId: client.id,
          clientName: client.name,
          redirectUri,
          codeChallenge: input.code_challenge,
          state: input.state || '',
          expiresAt: expiresIn(REQUEST_TTL_MS),
        });
        return `${origin}/connect?request=${requestId}`;
      } catch (err) {
        if (!(err instanceof OAuthError)) throw err;
        return withParams(redirectUri, {
          error: err.code,
          error_description: err.message,
          state: typeof query.state === 'string' ? query.state : '',
          iss: origin,
        });
      }
    },

    async getRequest(requestId) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(requestId)) return null;
      const request = (await requests.doc(requestId).get()).data();
      return request && !isExpired(request) ? request : null;
    },

    /** Consumes the request and returns the client redirect; `member` null means "denied". */
    async finishAuthorization(requestId, member, origin) {
      if (!(await this.getRequest(requestId))) return null;
      const ref = requests.doc(requestId);
      const code = randomToken();
      return db.runTransaction(async (tx) => {
        const request = (await tx.get(ref)).data();
        if (!request) return null;
        tx.delete(ref);
        if (!member) {
          return withParams(request.redirectUri, {
            error: 'access_denied', state: request.state, iss: origin,
          });
        }
        tx.set(codes.doc(sha256(code)), {
          clientId: request.clientId,
          clientName: request.clientName,
          redirectUri: request.redirectUri,
          codeChallenge: request.codeChallenge,
          ...member,
          expiresAt: expiresIn(CODE_TTL_MS),
        });
        // The client is in use now, so it no longer expires.
        tx.set(clients.doc(request.clientId), { expiresAt: null }, { merge: true });
        return withParams(request.redirectUri, { code, state: request.state, iss: origin });
      });
    },

    async exchangeToken(body) {
      void sweepExpired();
      if (body?.grant_type === 'authorization_code') return exchangeCode(body);
      if (body?.grant_type === 'refresh_token') return exchangeRefreshToken(body);
      throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
    },

    /** RFC 7009: always succeeds, unknown tokens included. */
    async revokeToken(body) {
      const token = typeof body?.token === 'string' ? body.token : '';
      if (!token) throw new OAuthError('invalid_request', 'token is required.');
      const data = (await tokens.doc(sha256(token)).get()).data();
      if (data) await revokeGrant(data.grantId);
    },

    /** The grant behind a live access token, or null. */
    async verifyAccessToken(token) {
      const data = (await tokens.doc(sha256(token)).get()).data();
      if (!data || data.type !== 'access' || isExpired(data)) return null;
      const grant = (await grants.doc(data.grantId).get()).data();
      if (!grant) return null;
      return { ...grant, expiresAt: Math.floor(data.expiresAt.toMillis() / 1000) };
    },

    async listConnections(uid) {
      const snap = await grants.where('uid', '==', uid).get();
      return snap.docs
        .filter((d) => !isExpired(d.data()))
        .map((d) => ({ id: d.id, clientName: d.data().clientName, createdAt: d.data().createdAt }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async disconnect(uid, grantId) {
      const snap = await grants.doc(grantId).get();
      if (!snap.exists || snap.data().uid !== uid) return false;
      await revokeGrant(grantId);
      return true;
    },
  };
}
