'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEnv, plain, cardText, cardActions, addonEvent } = require('./harness.js');

const TOKEN = 'crossly_pat_live_a3b1c2d4_8x7yqo2nf3kl9d1mv6jr8b0teucp4hs2';
const API = 'https://crossly.net/api';

const me = { method: 'get', match: API + '/v1/me', respond: () => ({ body: { displayName: 'Shop' } }) };

test('signed out: every trigger shows the sign-in card with the token form (OAuth off without a client id)', () => {
  const env = makeEnv();
  for (const fn of ['crosslyOnHomepage', 'crosslyOnDriveHomepage', 'crosslyOnCalendarHomepage', 'crosslyOnDocsHomepage', 'crosslyOnSheetsHomepage']) {
    const cards = env.context[fn](addonEvent());
    const text = cardText(cards).join('\n');
    assert.match(text, /Sign in to connect your store/, fn);
    assert.ok(!text.includes('Sign in with Crossly'), fn);
    assert.ok(cardActions(cards).some((a) => a.fn === 'crosslyOnSavePat'), fn);
  }
  const gmail = env.context.crosslyOnGmailMessage(addonEvent({ gmail: { accessToken: 't', messageId: 'm' } }));
  assert.match(cardText(gmail).join('\n'), /Sign in to connect/);
  assert.equal(env.gmailCalls.length, 0, 'no mail is read while signed out');
  assert.equal(env.calls.length, 0);
});

test('save token from the card: validated with /v1/me, stored, home card shown', () => {
  const env = makeEnv({ routes: [me, { method: 'get', match: /\/v1\/analytics\/summary\?days=30$/, respond: () => ({ body: { sales: 3, unitsSold: 4, netSalesCents: 12000, feesCents: 1500, netProfitCents: 7000 } }) }] });
  const res = env.context.crosslyOnSavePat(addonEvent({ inputs: { pat: ' ' + TOKEN + ' ' } }));
  assert.equal(env.props.get('CROSSLY_PAT'), TOKEN);
  const text = cardText(res).join('\n');
  assert.match(text, /Signed in as Shop/);
  assert.match(text, /\$120\.00/);
  assert.ok(!text.includes(TOKEN), 'the token is never echoed into a card');
});

test('Gmail: an eBay sale email finds the order by number and offers tracking + buyer message', () => {
  const order = { id: 'ord-1', platform: 'ebay', status: 'paid', platformOrderId: '12-34567-89012', buyerUsername: 'sneakerhead22', salePrice: 120, lineItems: [{ title: 'Nike <Air> Max' }] };
  const env = makeEnv({
    token: TOKEN,
    message: { from: 'eBay <ebay@ebay.com>', subject: 'You made the sale for Nike Air Max', body: 'Order number: 12-34567-89012' },
    routes: [{ method: 'get', match: /\/v1\/orders\?orderNumber=12-34567-89012&limit=5$/, respond: () => ({ body: { data: [order] } }) }],
  });
  const cards = env.context.crosslyOnGmailMessage(addonEvent({ gmail: { accessToken: 'tok', messageId: 'msg-1' } }));
  assert.deepEqual(env.gmailCalls, [['token', 'tok'], ['get', 'msg-1']]);
  const text = cardText(cards).join('\n');
  assert.match(text, /eBay · Sale/);
  assert.match(text, /Nike &lt;Air&gt; Max/, 'API text is escaped');
  const actions = cardActions(cards);
  assert.ok(actions.some((a) => a.fn === 'crosslyOnShowTracking' && a.params.orderId === 'ord-1'));
  assert.ok(actions.some((a) => a.fn === 'crosslyOnShowMessage' && a.params.target === 'order'));
  assert.ok(text.includes('https://crossly.net/orders/ord-1'));
  assert.equal(env.calls.length, 1, 'found by order number: no search needed');
});

test('Gmail: an offer email finds the conversation and offers accept / counter / decline', () => {
  const env = makeEnv({
    token: TOKEN,
    message: { from: 'Poshmark <offers@poshmark.com>', subject: 'jane_doe made you an offer of $45 on Vintage Levi Jacket', body: '' },
    routes: [
      {
        method: 'get',
        match: /\/v1\/search\?/,
        respond: () => ({ body: { groups: [{ type: 'conversations', total: 1, hits: [{ id: 'conv-1', title: 'jane_doe' }] }] } }),
      },
      { method: 'get', match: API + '/v1/inbox/conv-1', respond: () => ({ body: { id: 'conv-1', platform: 'poshmark', hasOffer: true, offerAmount: '45.00', offerStatus: 'pending', buyerUsername: 'jane_doe' } }) },
    ],
  });
  const cards = env.context.crosslyOnGmailMessage(addonEvent({ gmail: { accessToken: 't', messageId: 'm' } }));
  const search = new URL(env.calls[0].url);
  assert.equal(search.searchParams.get('q'), 'buyer:jane_doe Vintage Levi Jacket platform:poshmark');
  assert.equal(search.searchParams.get('types'), 'offers,conversations,listings');
  const fns = cardActions(cards).map((a) => a.fn + ':' + (a.params.action || ''));
  assert.ok(fns.includes('crosslyOnOfferAction:accept'));
  assert.ok(fns.includes('crosslyOnOfferAction:decline'));
  assert.ok(fns.includes('crosslyOnShowCounter:'));
});

test('Gmail: non-marketplace mail shows the search box and calls nothing', () => {
  const env = makeEnv({ token: TOKEN, message: { from: 'friend@gmail.com', subject: 'Lunch?', body: '' } });
  const cards = env.context.crosslyOnGmailMessage(addonEvent({ gmail: { accessToken: 't', messageId: 'm' } }));
  assert.match(cardText(cards).join('\n'), /Not a marketplace email/);
  assert.ok(cardActions(cards).some((a) => a.fn === 'crosslyOnSearch'));
  assert.equal(env.calls.length, 0);
});

test('tracking: normalised number + carrier go to POST /v1/orders/{id}/tracking', () => {
  const env = makeEnv({ token: TOKEN, routes: [{ method: 'post', match: API + '/v1/orders/ord-1/tracking', respond: () => ({ body: { jobId: 'j1' } }) }] });
  env.context.crosslyOnSubmitTracking(addonEvent({ params: { orderId: 'ord-1' }, inputs: { trackingNumber: '9400 1000 0000 0000 0000 00', carrier: 'USPS' } }));
  assert.deepEqual(plain(env.calls[0].body), { trackingNumber: '9400100000000000000000', carrier: 'USPS' });
  env.context.crosslyOnSubmitTracking(addonEvent({ params: { orderId: 'ord-1' }, inputs: { trackingNumber: 'x', carrier: 'USPS' } }));
  assert.equal(env.calls.length, 1, 'a bad tracking number is not sent');
  env.context.crosslyOnSubmitTracking(addonEvent({ params: { orderId: 'ord-1' }, inputs: { trackingNumber: 'AB123456', carrier: 'Other', carrierName: 'Pony Express' } }));
  assert.equal(env.calls[1].body.carrier, 'Pony Express');
});

test('messages: order → /v1/orders/{id}/message, conversation → /v1/inbox/{id}/reply', () => {
  const env = makeEnv({
    token: TOKEN,
    routes: [
      { method: 'post', match: API + '/v1/orders/o1/message', respond: () => ({ body: { orderId: 'o1', sent: true } }) },
      { method: 'post', match: API + '/v1/inbox/c1/reply', respond: () => ({ body: { jobId: 'j', messageId: 'm' } }) },
    ],
  });
  env.context.crosslyOnSendMessage(addonEvent({ params: { target: 'order', id: 'o1' }, inputs: { body: 'Shipping today!' } }));
  env.context.crosslyOnSendMessage(addonEvent({ params: { target: 'conversation', id: 'c1' }, inputs: { body: 'Thanks' } }));
  assert.deepEqual(
    plain(env.calls.map((c) => [c.url, c.body])),
    [
      [API + '/v1/orders/o1/message', { body: 'Shipping today!' }],
      [API + '/v1/inbox/c1/reply', { body: 'Thanks' }],
    ],
  );
});

test('offers: marketplace counter in dollars, Crossly counter in cents', () => {
  const env = makeEnv({
    token: TOKEN,
    routes: [
      { method: 'post', match: API + '/v1/inbox/c1/offer', respond: () => ({ body: { jobId: 'j' } }) },
      { method: 'post', match: API + '/v1/offers/of1/respond', respond: () => ({ body: { ok: true, status: 'countered' } }) },
    ],
  });
  env.context.crosslyOnSubmitCounter(addonEvent({ params: { source: 'inbox', id: 'c1' }, inputs: { amount: '$52.50' } }));
  env.context.crosslyOnSubmitCounter(addonEvent({ params: { source: 'crossly', id: 'of1' }, inputs: { amount: '52.5' } }));
  env.context.crosslyOnOfferAction(addonEvent({ params: { source: 'inbox', id: 'c1', action: 'accept' } }));
  assert.deepEqual(
    plain(env.calls.map((c) => c.body)),
    [{ action: 'counter', counterAmount: 52.5 }, { action: 'counter', counterCents: 5250 }, { action: 'accept' }],
  );
});

test('API errors become a notification, not a crash', () => {
  const env = makeEnv({
    token: TOKEN,
    routes: [{ method: 'post', match: /tracking$/, respond: () => ({ status: 409, body: { error: { code: 'already_shipped', message: 'Order already shipped.' } } }) }],
  });
  const res = env.context.crosslyOnSubmitTracking(addonEvent({ params: { orderId: 'o' }, inputs: { trackingNumber: 'AB123456', carrier: 'UPS' } }));
  assert.match(cardText(res).join('\n'), /Order already shipped\. \(already_shipped, HTTP 409\)/);
});

test('Drive: photos without file access get an Allow button each; no API call', () => {
  const env = makeEnv({ token: TOKEN });
  const cards = env.context.crosslyOnDriveItemsSelected(
    addonEvent({
      drive: {
        selectedItems: [
          { id: 'f1', title: 'front.jpg', mimeType: 'image/jpeg', addonHasFileScopePermission: false },
          { id: 'f2', title: 'back.jpg', mimeType: 'image/jpeg', addonHasFileScopePermission: true },
          { id: 'd1', title: 'notes.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
        ],
      },
    }),
  );
  const access = cardActions(cards).filter((a) => a.fn === 'crosslyOnDriveRequestAccess');
  assert.deepEqual(access.map((a) => a.params.fileId), ['f1']);
  assert.ok(!cardActions(cards).some((a) => a.fn === 'crosslyOnDriveCreateDraft'));
  assert.equal(env.calls.length, 0);
});

test('Drive: all photos granted → Create item with the image ids', () => {
  const env = makeEnv({ token: TOKEN });
  const cards = env.context.crosslyOnDriveItemsSelected(
    addonEvent({ drive: { selectedItems: [{ id: 'f1', title: 'a.jpg', mimeType: 'image/jpeg', addonHasFileScopePermission: true }, { id: 'f2', title: 'b.png', mimeType: 'image/png', addonHasFileScopePermission: true }] } }),
  );
  const create = cardActions(cards).find((a) => a.fn === 'crosslyOnDriveCreateDraft');
  assert.equal(create.params.ids, 'f1,f2');
});

test('Sheets side panel: pull runs the same pull as the menu and reports in a notification', () => {
  const env = makeEnv({ token: TOKEN, routes: [{ method: 'get', match: /\/v1\/orders\?/, respond: () => ({ body: { data: [{ id: 'o1', platform: 'ebay' }] } }) }] });
  const res = env.context.crosslyOnSheetsPull(addonEvent({ params: { key: 'orders' } }));
  assert.equal(env.sheets.get('Crossly Orders').cells[1][0], 'o1');
  assert.match(cardText(res).join('\n'), /Pulled 1 rows into "Crossly Orders"/);
});

test('sign out removes the token', () => {
  const env = makeEnv({ token: TOKEN });
  env.context.crosslyOnSignOutAction(addonEvent());
  assert.equal(env.props.has('CROSSLY_PAT'), false);
});

/** A stand-in for the apps-script-oauth2 library that records how the service was configured. */
function fakeOAuth2({ access }) {
  const cfg = {};
  const service = {
    hasAccess: () => access,
    getAccessToken: () => 'atlas-access-token',
    getToken: () => ({ refresh_token: 'rt-1' }),
    getAuthorizationUrl: () => 'https://crossly.net/atlas/oauth2/authorize?client_id=cid',
    reset: () => (cfg.reset = true),
  };
  const chain = new Proxy(service, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args) => {
        cfg[k] = args;
        return chain;
      };
    },
  });
  return { cfg, OAuth2: { createService: (name) => ((cfg.name = name), chain) } };
}

test('OAuth: with a client id configured the access token wins over a PAT, with PKCE and resource', () => {
  const o = fakeOAuth2({ access: true });
  const env = makeEnv({ token: TOKEN, scriptProps: { CROSSLY_OAUTH_CLIENT_ID: 'cid' }, globals: { OAuth2: o.OAuth2 }, routes: [me] });
  env.context.crosslyCall_(env.context.crosslyEnv_(), 'GET', '/v1/me');
  assert.equal(env.calls[0].headers.Authorization, 'Bearer atlas-access-token');
  assert.deepEqual(o.cfg.setClientId, ['cid']);
  assert.deepEqual(o.cfg.setAuthorizationBaseUrl, ['https://crossly.net/atlas/oauth2/authorize']);
  assert.deepEqual(o.cfg.setTokenUrl, ['https://crossly.net/atlas/oauth2/token']);
  assert.deepEqual(o.cfg.setParam, ['resource', 'https://crossly.net/api/v1']);
  assert.ok(o.cfg.generateCodeVerifier, 'PKCE');
  assert.equal(o.cfg.setClientSecret, undefined, 'public client: no secret');
  assert.match(o.cfg.setScope[0], /^openid offline_access /);
  const payload = o.cfg.setTokenPayloadHandler[0]({ code: 'c', client_id: 'cid', client_secret: undefined, grant_type: 'authorization_code' });
  assert.deepEqual(plain(payload), { code: 'c', client_id: 'cid', grant_type: 'authorization_code', resource: 'https://crossly.net/api/v1' });
});

test('OAuth: signed-out card offers "Sign in with Crossly"; sign-out revokes and resets', () => {
  const o = fakeOAuth2({ access: false });
  const env = makeEnv({ scriptProps: { CROSSLY_OAUTH_CLIENT_ID: 'cid' }, globals: { OAuth2: o.OAuth2 } });
  const text = cardText(env.context.crosslyOnHomepage(addonEvent())).join('\n');
  assert.match(text, /Sign in with Crossly/);
  assert.match(text, /client_id=cid/);

  const signedIn = fakeOAuth2({ access: true });
  const env2 = makeEnv({
    scriptProps: { CROSSLY_OAUTH_CLIENT_ID: 'cid' },
    globals: { OAuth2: signedIn.OAuth2 },
    routes: [{ method: 'post', match: 'https://crossly.net/atlas/oauth2/revoke', respond: () => ({ body: {} }) }],
  });
  env2.context.crosslyOnSignOutAction(addonEvent());
  assert.equal(signedIn.cfg.reset, true);
  assert.equal(env2.calls[0].url, 'https://crossly.net/atlas/oauth2/revoke');
});
