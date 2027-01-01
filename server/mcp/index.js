import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { fetchRootFolderPermissions } from '../drive.js';
import { OAuthError, SCOPE, createOAuthStore } from './oauth.js';
import { createServerFactory } from './server.js';

const MINUTE = 60_000;

/**
 * Public origin of this deployment. Derived from the request so it works on any Cloud Run URL or
 * custom domain; set PUBLIC_BASE_URL when a proxy in front rewrites the Host header.
 */
function publicOrigin(req) {
  if (process.env.PUBLIC_BASE_URL) return new URL(process.env.PUBLIC_BASE_URL).origin;
  const secure =
    process.env.K_SERVICE || req.secure || req.headers['x-forwarded-proto'] === 'https';
  return `${secure ? 'https' : 'http'}://${req.headers.host}`;
}

/** Bearer tokens only, no cookies, so any origin may call these endpoints. */
function cors(req, res, next) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate');
  if (req.method !== 'OPTIONS') return next();
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    req.headers['access-control-request-headers'] || 'Authorization, Content-Type'
  );
  res.setHeader('Access-Control-Max-Age', '86400');
  return res.status(204).end();
}

const limit = (max, windowMs) =>
  rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'temporarily_unavailable', error_description: 'Too many requests.' },
  });

/** Some OAuth libraries send client_id in a Basic header even when there is no client secret. */
function withClientId(req) {
  const body = req.body ?? {};
  const basic = /^Basic\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
  if (body.client_id || !basic) return body;
  const [clientId] = Buffer.from(basic, 'base64').toString('utf8').split(':');
  return { ...body, client_id: clientId };
}

/** Runs an OAuth endpoint and maps failures to RFC 6749 error bodies. */
const oauthEndpoint = (fn) => async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof OAuthError) {
      return res.status(err.status).json({ error: err.code, error_description: err.message });
    }
    console.error(`mcp ${req.path} error:`, err);
    return res.status(500).json({ error: 'server_error', error_description: 'Internal error.' });
  }
};

export function createMcpRouter({ db, authorizeFamilyMember }) {
  const router = express.Router();
  const store = createOAuthStore(db);
  const mcpHandler = toNodeHandler(
    createMcpHandler(createServerFactory({ db }), {
      maxRequestBodySize: 1024 * 1024,
      onerror: (err) => console.error('mcp handler error:', err.message),
    })
  );

  // --- Discovery ---------------------------------------------------------------------------

  router.get(
    ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'],
    cors,
    (req, res) => {
      const origin = publicOrigin(req);
      res.json({
        resource: `${origin}/mcp`,
        resource_name: 'Family Hub',
        authorization_servers: [origin],
        scopes_supported: [SCOPE],
        bearer_methods_supported: ['header'],
      });
    }
  );

  router.get('/.well-known/oauth-authorization-server', cors, (req, res) => {
    const origin = publicOrigin(req);
    res.json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [SCOPE],
      authorization_response_iss_parameter_supported: true,
    });
  });

  // Unknown discovery paths must be a 404, not the single-page app.
  router.use('/.well-known', cors, (_req, res) => res.status(404).json({ error: 'not_found' }));

  // --- OAuth endpoints ---------------------------------------------------------------------

  router.get(
    '/oauth/authorize',
    limit(100, 15 * MINUTE),
    oauthEndpoint(async (req, res) => {
      res.redirect(302, await store.startAuthorization(req.query, publicOrigin(req)));
    })
  );

  router.use('/oauth', cors);
  // Hosted clients share a few egress IPs, so these limits are per app rather than per person.
  router.post(
    '/oauth/register',
    limit(60, 60 * MINUTE),
    express.json({ limit: '20kb' }),
    oauthEndpoint(async (req, res) => res.status(201).json(await store.registerClient(req.body)))
  );
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  router.post(
    '/oauth/token',
    limit(300, 15 * MINUTE),
    form,
    oauthEndpoint(async (req, res) => res.json(await store.exchangeToken(withClientId(req))))
  );
  router.post(
    '/oauth/revoke',
    limit(60, 15 * MINUTE),
    form,
    oauthEndpoint(async (req, res) => {
      await store.revokeToken(req.body);
      res.status(200).end();
    })
  );
  router.use('/oauth', (_req, res) => res.status(404).json({ error: 'not_found' }));

  // --- Consent page API (called by our own web app with a Firebase ID token) ----------------

  const consentApi = (fn) => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const auth = await authorizeFamilyMember(req, { forceRefresh: req.method !== 'GET' });
      if (auth.errorStatus) return res.status(auth.errorStatus).json({ error: auth.error });
      return await fn(req, res, auth);
    } catch (err) {
      if (err?.code?.startsWith?.('auth/')) {
        return res.status(401).json({ error: 'Your sign-in expired. Please sign in again.' });
      }
      console.error('mcp consent error:', err);
      return res.status(502).json({ error: 'Could not verify your access. Please try again.' });
    }
  };
  const expired = (res) =>
    res.status(404).json({ error: 'This request expired. Start connecting again from your assistant.' });

  router.get('/api/mcp/requests/:id', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const request = await store.getRequest(req.params.id);
      if (!request) return expired(res);
      const url = new URL(request.redirectUri);
      return res.json({
        clientName: request.clientName,
        redirectHost: url.host || url.protocol,
        isLocalApp: url.protocol !== 'https:',
      });
    } catch (err) {
      console.error('mcp consent request error:', err);
      return res.status(500).json({ error: 'Could not load the request. Please try again.' });
    }
  });

  router.post(
    '/api/mcp/requests/:id/approve',
    consentApi(async (req, res, { decoded, email }) => {
      const member = {
        uid: decoded.uid,
        email,
        displayName: (decoded.name || email).slice(0, 120),
      };
      const redirectTo = await store.finishAuthorization(req.params.id, member, publicOrigin(req));
      return redirectTo ? res.json({ redirectTo }) : expired(res);
    })
  );

  // No sign-in needed: knowing the unguessable request ID only lets you cancel it.
  router.post(
    '/api/mcp/requests/:id/deny',
    oauthEndpoint(async (req, res) => {
      const redirectTo = await store.finishAuthorization(req.params.id, null, publicOrigin(req));
      return redirectTo ? res.json({ redirectTo }) : expired(res);
    })
  );

  router.get(
    '/api/mcp/connections',
    consentApi(async (req, res, { decoded }) =>
      res.json({
        serverUrl: `${publicOrigin(req)}/mcp`,
        connections: await store.listConnections(decoded.uid),
      })
    )
  );

  router.delete(
    '/api/mcp/connections/:id',
    consentApi(async (req, res, { decoded }) =>
      (await store.disconnect(decoded.uid, req.params.id))
        ? res.json({ ok: true })
        : res.status(404).json({ error: 'Connection not found.' })
    )
  );

  // The consent page must not be framed (clickjacking). The app's index.html is served later.
  router.get('/connect', (_req, res, next) => {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // --- MCP ---------------------------------------------------------------------------------

  async function requireMember(req, res, next) {
    const origin = publicOrigin(req);
    const challenge = (error) =>
      res.setHeader(
        'WWW-Authenticate',
        `Bearer ${error ? `error="${error}", ` : ''}scope="${SCOPE}", ` +
          `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`
      );
    try {
      const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
      const grant = token ? await store.verifyAccessToken(token) : null;
      if (!grant) {
        challenge(token ? 'invalid_token' : '');
        return res.status(401).json({
          error: token ? 'invalid_token' : 'unauthorized',
          error_description: 'Sign in to Family Hub to use this server.',
        });
      }

      // Same live check as the web app: unsharing the Drive folder cuts access within a minute.
      const perms = await fetchRootFolderPermissions();
      const driveRole = perms.trashed ? undefined : perms.members.get(grant.email);
      if (!driveRole) {
        return res.status(403).json({
          error: 'access_denied',
          error_description: `${grant.email} no longer has access to the shared family-hub Drive folder.`,
        });
      }

      req.auth = {
        token,
        clientId: grant.clientId,
        scopes: [SCOPE],
        expiresAt: grant.expiresAt,
        extra: {
          origin,
          member: {
            uid: grant.uid,
            email: grant.email,
            displayName: grant.displayName,
            driveRole,
          },
        },
      };
      return next();
    } catch (err) {
      console.error('mcp auth error:', err);
      return res.status(503).json({
        error: 'temporarily_unavailable',
        error_description: 'Could not verify access right now. Try again shortly.',
      });
    }
  }

  router.all('/mcp', cors, requireMember, (req, res) => mcpHandler(req, res));

  return router;
}
