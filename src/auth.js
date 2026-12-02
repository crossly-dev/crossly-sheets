/**
 * Crossly for Google Workspace — sign-in.
 *
 * Preferred: OAuth 2.0 to Crossly (authorization code + PKCE) through the
 * apps-script-oauth2 library (`OAuth2` in appsscript.json). The client id comes
 * from the script property CROSSLY_OAUTH_CLIENT_ID; CROSSLY_OAUTH_CLIENT_SECRET
 * is only set for a confidential client. With no client id configured, OAuth is
 * off and the add-on offers the Personal Access Token fallback only.
 *
 * Fallback: a Personal Access Token (crossly_pat_…) validated with GET /v1/me
 * and kept in UserProperties (see crosslySaveToken_ in main.js).
 *
 * The OAuth2 library keeps the access + refresh token in the same per-user
 * UserProperties store, under its own key. Nothing is ever logged.
 */
/* global CrosslyCore, OAuth2, CacheService, LockService, HtmlService, CROSSLY_TOKEN_KEY, crosslyEnv_ */
/* exported crosslyOAuthService_, crosslyAuthCallback, crosslyAuthState_, crosslySignOut_ */

var CROSSLY_OAUTH_CLIENT_ID_KEY = 'CROSSLY_OAUTH_CLIENT_ID';
var CROSSLY_OAUTH_CLIENT_SECRET_KEY = 'CROSSLY_OAUTH_CLIENT_SECRET';

/** The configured OAuth2 service, or null when OAuth is not set up for this deployment. */
function crosslyOAuthService_(env) {
  if (typeof OAuth2 === 'undefined') return null;
  var clientId = env.scriptProps && env.scriptProps.getProperty(CROSSLY_OAUTH_CLIENT_ID_KEY);
  if (!clientId) return null;
  var secret = env.scriptProps.getProperty(CROSSLY_OAUTH_CLIENT_SECRET_KEY);
  var cfg = CrosslyCore.OAUTH;
  var service = OAuth2.createService('crossly')
    .setAuthorizationBaseUrl(cfg.authorizeUrl)
    .setTokenUrl(cfg.tokenUrl)
    .setClientId(clientId)
    .setCallbackFunction('crosslyAuthCallback')
    .setPropertyStore(env.userProps)
    .setScope(cfg.scopes.join(' '))
    .setParam('resource', cfg.resource)
    .generateCodeVerifier()
    .setTokenPayloadHandler(function (payload) {
      return crosslyTokenPayload_(payload, cfg.resource);
    });
  if (secret) service.setClientSecret(secret);
  if (typeof CacheService !== 'undefined') service.setCache(CacheService.getUserCache());
  if (typeof LockService !== 'undefined') service.setLock(LockService.getUserLock());
  return service;
}

/**
 * Token requests carry `resource` (the API audience). A public client has no
 * secret, so the library's `client_secret: undefined` is dropped instead of
 * being form-encoded as the string "undefined".
 */
function crosslyTokenPayload_(payload, resource) {
  var out = {};
  Object.keys(payload).forEach(function (k) {
    if (payload[k] !== undefined && payload[k] !== null && payload[k] !== '') out[k] = payload[k];
  });
  out.resource = resource;
  return out;
}

/** Redirect target of the OAuth flow: https://script.google.com/macros/d/{SCRIPT_ID}/usercallback */
function crosslyAuthCallback(request) {
  var env = crosslyEnv_();
  var service = crosslyOAuthService_(env);
  var message;
  try {
    message = service && service.handleCallback(request)
      ? 'Crossly is connected. Close this tab and go back to the Crossly panel.'
      : 'Sign-in was cancelled. Close this tab and try again from the Crossly panel.';
  } catch (e) {
    message = 'Crossly sign-in failed: ' + CrosslyCore.escapeHtml(e.message) + '. Close this tab and try again.';
  }
  return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">' + message + '</p>');
}

/**
 * { signedIn, method: 'oauth' | 'pat' | null, oauthAvailable, authorizationUrl }
 */
function crosslyAuthState_(env) {
  var service = env.oauth ? env.oauth() : null;
  if (service && service.hasAccess()) return { signedIn: true, method: 'oauth', oauthAvailable: true, authorizationUrl: null };
  if (env.userProps.getProperty(CROSSLY_TOKEN_KEY)) {
    return { signedIn: true, method: 'pat', oauthAvailable: !!service, authorizationUrl: service ? service.getAuthorizationUrl() : null };
  }
  return { signedIn: false, method: null, oauthAvailable: !!service, authorizationUrl: service ? service.getAuthorizationUrl() : null };
}

/** Revoke the OAuth grant (best effort), forget it, and delete any stored PAT. */
function crosslySignOut_(env) {
  var service = env.oauth ? env.oauth() : null;
  if (service && service.hasAccess()) {
    try {
      var token = service.getToken();
      var refresh = token && token.refresh_token;
      if (refresh) {
        env.fetch(CrosslyCore.OAUTH.revokeUrl, {
          method: 'post',
          muteHttpExceptions: true,
          payload: { token: refresh, token_type_hint: 'refresh_token', client_id: env.scriptProps.getProperty(CROSSLY_OAUTH_CLIENT_ID_KEY) },
        });
      }
    } catch (e) {
      // Revocation is best effort; the local grant is removed either way.
    }
  }
  if (service) service.reset();
  env.userProps.deleteProperty(CROSSLY_TOKEN_KEY);
}
