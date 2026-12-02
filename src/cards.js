/**
 * Crossly for Google Workspace — the card UI (CardService) for Gmail, Drive,
 * Calendar, Docs and Sheets, plus the shared homepage and universal actions.
 *
 * Trigger functions (named in appsscript.json → addOns) return cards. Button
 * callbacks return ActionResponses. Every API call goes through crosslyCall_()
 * in main.js, so rate limits, retries and error messages behave the same as
 * in the spreadsheet menu. Text that comes from an email or the API is escaped
 * before it is put in a card (card text renders a small HTML subset).
 */
/* global CrosslyCore, CrosslyDetect, CardService, GmailApp, DocumentApp, Drive, Utilities,
   crosslyEnv_, crosslyCall_, crosslyAuthState_, crosslySignOut_, crosslySaveToken_,
   crosslyPull_, crosslyPushStock_, crosslyPushPrices_ */
/* exported crosslyOnHomepage, crosslyOnSettings, crosslyOnSignOut, crosslyOnSignOutAction, crosslyOnSavePat,
   crosslyOnSearch, crosslyOnGmailMessage, crosslyOnShowTracking, crosslyOnSubmitTracking, crosslyOnShowMessage,
   crosslyOnSendMessage, crosslyOnOfferAction, crosslyOnShowCounter, crosslyOnSubmitCounter,
   crosslyOnDriveHomepage, crosslyOnDriveItemsSelected, crosslyOnDriveRequestAccess, crosslyOnDriveCreateDraft,
   crosslyOnCalendarHomepage, crosslyOnCalendarFind, crosslyOnCalendarSchedule,
   crosslyOnDocsHomepage, crosslyOnDocsSearch, crosslyOnDocsInsertListing, crosslyOnDocsInsertSummary,
   crosslyOnSheetsHomepage, crosslyOnSheetsPull, crosslyOnSheetsPush */

var CROSSLY_LOGO = 'https://crossly.net/icon-192.png';
var CROSSLY_DRIVE_MAX_PHOTOS = 8; // POST /v1/ai/magic-listing takes 1–8 images
var CROSSLY_DRIVE_MAX_BYTES = 5 * 1024 * 1024; // the API body limit is 8 MB and base64 adds a third
var CROSSLY_DRIVE_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

// ── Event helpers ───────────────────────────────────────────────────────

function crosslyParams_(e) {
  return (e && e.commonEventObject && e.commonEventObject.parameters) || (e && e.parameters) || {};
}

function crosslyInput_(e, name) {
  var fi = e && e.commonEventObject && e.commonEventObject.formInputs;
  if (fi && fi[name] && fi[name].stringInputs && fi[name].stringInputs.value) return String(fi[name].stringInputs.value[0] || '');
  if (e && e.formInput && e.formInput[name] !== undefined && e.formInput[name] !== null) return String(e.formInput[name]);
  return '';
}

function crosslyDateInput_(e, name) {
  var fi = e && e.commonEventObject && e.commonEventObject.formInputs;
  var v = fi && fi[name] && fi[name].dateTimeInput;
  return v && typeof v.msSinceEpoch === 'number' ? v.msSinceEpoch : v && v.msSinceEpoch ? Number(v.msSinceEpoch) : null;
}

/** The user's time zone (needs useLocaleFromApp + script.locale), else UTC. Offset in minutes. */
function crosslyTz_(e) {
  var tz = e && e.commonEventObject && e.commonEventObject.timeZone;
  return { id: (tz && tz.id) || 'Etc/UTC', offset: tz && typeof tz.offset === 'number' ? Math.round(tz.offset / 60000) : 0 };
}

function crosslyEsc_(text, max) {
  return CrosslyCore.escapeHtml(CrosslyCore.clip(text, max || 200));
}

// ── Card building blocks ────────────────────────────────────────────────

function crosslyHeader_(title, subtitle) {
  var h = CardService.newCardHeader().setTitle(title).setImageUrl(CROSSLY_LOGO).setImageStyle(CardService.ImageStyle.SQUARE);
  if (subtitle) h.setSubtitle(subtitle);
  return h;
}

function crosslyAction_(fn, params) {
  var p = {};
  Object.keys(params || {}).forEach(function (k) {
    if (params[k] !== undefined && params[k] !== null) p[k] = String(params[k]);
  });
  return CardService.newAction().setFunctionName(fn).setParameters(p);
}

function crosslyButton_(label, fn, params, filled) {
  var b = CardService.newTextButton().setText(label).setOnClickAction(crosslyAction_(fn, params));
  if (filled) b.setTextButtonStyle(CardService.TextButtonStyle.FILLED);
  return b;
}

function crosslyLinkButton_(label, url) {
  return CardService.newTextButton().setText(label).setOpenLink(CardService.newOpenLink().setUrl(url));
}

function crosslyButtons_(buttons) {
  var set = CardService.newButtonSet();
  buttons.forEach(function (b) {
    if (b) set.addButton(b);
  });
  return set;
}

function crosslyParagraph_(html) {
  return CardService.newTextParagraph().setText(html);
}

function crosslyRow_(top, text, bottom, url) {
  var w = CardService.newDecoratedText().setText(text || ' ').setWrapText(true);
  if (top) w.setTopLabel(top);
  if (bottom) w.setBottomLabel(bottom);
  if (url) w.setOpenLink(CardService.newOpenLink().setUrl(url));
  return w;
}

function crosslyTextInput_(name, title, value, multiline) {
  var t = CardService.newTextInput().setFieldName(name).setTitle(title);
  if (value) t.setValue(String(value));
  if (multiline) t.setMultiline(true);
  return t;
}

function crosslyNotify_(text) {
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(CrosslyCore.clip(text, 400)))
    .build();
}

function crosslyNavigate_(card, how, text) {
  var nav = CardService.newNavigation();
  if (how === 'push') nav.pushCard(card);
  else if (how === 'pop') nav.popCard();
  else nav.updateCard(card);
  var b = CardService.newActionResponseBuilder().setNavigation(nav);
  if (text) b.setNotification(CardService.newNotification().setText(CrosslyCore.clip(text, 400)));
  return b.build();
}

function crosslyPopWith_(text) {
  var b = CardService.newActionResponseBuilder().setNavigation(CardService.newNavigation().popCard());
  b.setNotification(CardService.newNotification().setText(CrosslyCore.clip(text, 400)));
  return b.build();
}

// ── Guards ──────────────────────────────────────────────────────────────

function crosslySignedOut_(e) {
  return e && (e.code === 'crossly_signed_out' || e.status === 401);
}

/** Trigger wrapper: sign-in card when signed out, an error card when the API fails. */
function crosslyCards_(build) {
  var env = crosslyEnv_();
  var state = crosslyAuthState_(env);
  if (!state.signedIn) return [crosslySignInCard_(state)];
  try {
    var out = build(env);
    return Array.isArray(out) ? out : [out];
  } catch (err) {
    if (crosslySignedOut_(err)) return [crosslySignInCard_(state, 'Crossly did not accept your sign-in. Sign out and sign in again.')];
    return [crosslyErrorCard_(err)];
  }
}

/** Button wrapper: any error becomes a notification. */
function crosslyActionGuard_(fn) {
  try {
    return fn(crosslyEnv_());
  } catch (err) {
    return crosslyNotify_('Crossly: ' + err.message);
  }
}

function crosslyErrorCard_(err) {
  return CardService.newCardBuilder()
    .setHeader(crosslyHeader_('Crossly', 'Something went wrong'))
    .addSection(
      CardService.newCardSection()
        .addWidget(crosslyParagraph_(crosslyEsc_(err && err.message, 600)))
        .addWidget(crosslyButtons_([crosslyButton_('Sign out', 'crosslyOnSignOutAction'), crosslyLinkButton_('Open Crossly', CrosslyCore.webUrl())])),
    )
    .build();
}

// ── Sign-in, status, settings ───────────────────────────────────────────

function crosslySignInCard_(state, notice) {
  var card = CardService.newCardBuilder().setHeader(crosslyHeader_('Crossly', 'Sign in to connect your store'));
  var intro = CardService.newCardSection();
  if (notice) intro.addWidget(crosslyParagraph_('<b>' + crosslyEsc_(notice) + '</b>'));
  intro.addWidget(
    crosslyParagraph_('See the Crossly order, offer or listing behind a marketplace email, create items from Drive photos, and pull or push stock and prices in Sheets.'),
  );
  if (state && state.oauthAvailable && state.authorizationUrl) {
    intro.addWidget(
      CardService.newTextButton()
        .setText('Sign in with Crossly')
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setAuthorizationAction(CardService.newAuthorizationAction().setAuthorizationUrl(state.authorizationUrl)),
    );
  }
  card.addSection(intro);
  card.addSection(
    CardService.newCardSection()
      .setHeader(state && state.oauthAvailable ? 'Or use a personal access token' : 'Connect with a personal access token')
      .setCollapsible(!!(state && state.oauthAvailable))
      .addWidget(crosslyParagraph_('Create one in Crossly under Settings → API tokens. It is stored in your Google account only, never in a file.'))
      .addWidget(crosslyTextInput_('pat', 'Token (crossly_pat_…)'))
      .addWidget(crosslyButtons_([crosslyButton_('Save token', 'crosslyOnSavePat', {}, true), crosslyLinkButton_('Create a token', CrosslyCore.WEB_BASE + '/settings/tokens')])),
  );
  return card.build();
}

function crosslyOnSavePat(e) {
  return crosslyActionGuard_(function (env) {
    var result = crosslySaveToken_(env, crosslyInput_(e, 'pat').trim());
    if (!result.ok) return crosslyNotify_(result.message);
    return crosslyNavigate_(crosslyHomeCard_(env), 'update', result.message);
  });
}

/** Status line + 30-day numbers + a search box. */
function crosslyHomeCard_(env, extraSection) {
  var state = crosslyAuthState_(env);
  var me = crosslyCall_(env, 'GET', '/v1/me');
  var who = (me && (me.displayName || me.email)) || 'your account';
  var card = CardService.newCardBuilder().setHeader(crosslyHeader_('Crossly', 'Signed in as ' + CrosslyCore.clip(who, 80)));
  if (extraSection) card.addSection(extraSection);
  var status = CardService.newCardSection().setHeader('Last 30 days');
  try {
    var s = crosslyCall_(env, 'GET', '/v1/analytics/summary', { query: { days: 30 } });
    status.addWidget(crosslyRow_('Sales', String(s.sales || 0) + ' orders · ' + String(s.unitsSold || 0) + ' units'));
    status.addWidget(crosslyRow_('Net sales', CrosslyCore.formatCents(s.netSalesCents || 0), 'Fees ' + CrosslyCore.formatCents(s.feesCents || 0)));
    if (typeof s.netProfitCents === 'number') status.addWidget(crosslyRow_('Net profit', CrosslyCore.formatCents(s.netProfitCents)));
  } catch (err) {
    if (crosslySignedOut_(err)) throw err;
    status.addWidget(crosslyParagraph_('Sales numbers need the analytics:read scope.'));
  }
  status.addWidget(crosslyButtons_([crosslyLinkButton_('Open Crossly', CrosslyCore.webUrl()), crosslyLinkButton_('Analytics', CrosslyCore.WEB_BASE + '/analytics')]));
  card.addSection(status);
  card.addSection(crosslySearchSection_('', 'listings,orders,inventory'));
  if (state.method === 'pat' && state.oauthAvailable) {
    card.addSection(
      CardService.newCardSection().addWidget(
        CardService.newTextButton()
          .setText('Switch to Crossly sign-in')
          .setAuthorizationAction(CardService.newAuthorizationAction().setAuthorizationUrl(state.authorizationUrl)),
      ),
    );
  }
  return card.build();
}

function crosslyOnHomepage(e) {
  return crosslyCards_(function (env) {
    return crosslyHomeCard_(env);
  });
}

function crosslySettingsCard_(env) {
  var state = crosslyAuthState_(env);
  var section = CardService.newCardSection()
    .addWidget(crosslyRow_('Signed in with', state.method === 'oauth' ? 'Crossly sign-in (OAuth)' : 'Personal access token'))
    .addWidget(crosslyButtons_([crosslyButton_('Sign out', 'crosslyOnSignOutAction'), crosslyLinkButton_('Crossly settings', CrosslyCore.WEB_BASE + '/settings')]));
  if (state.method === 'pat' && state.oauthAvailable) {
    section.addWidget(
      CardService.newTextButton()
        .setText('Switch to Crossly sign-in')
        .setAuthorizationAction(CardService.newAuthorizationAction().setAuthorizationUrl(state.authorizationUrl)),
    );
  }
  section.addWidget(crosslyParagraph_('Sign out removes the Crossly sign-in and any token from your Google account.'));
  return CardService.newCardBuilder().setHeader(crosslyHeader_('Crossly settings')).addSection(section).build();
}

/** Universal action: Settings. */
function crosslyOnSettings(e) {
  var cards = crosslyCards_(function (env) {
    return crosslySettingsCard_(env);
  });
  return CardService.newUniversalActionResponseBuilder().displayAddOnCards(cards).build();
}

/** Universal action: Sign out. */
function crosslyOnSignOut(e) {
  var env = crosslyEnv_();
  crosslySignOut_(env);
  return CardService.newUniversalActionResponseBuilder().displayAddOnCards([crosslySignInCard_(crosslyAuthState_(env), 'Signed out of Crossly.')]).build();
}

/** Button: Sign out. */
function crosslyOnSignOutAction(e) {
  var env = crosslyEnv_();
  crosslySignOut_(env);
  return crosslyNavigate_(crosslySignInCard_(crosslyAuthState_(env)), 'update', 'Signed out of Crossly.');
}

// ── Search (homepage, non-marketplace mail) ─────────────────────────────

function crosslySearchSection_(prefill, types, title) {
  return CardService.newCardSection()
    .setHeader(title || 'Search Crossly')
    .addWidget(crosslyTextInput_('q', 'SKU, title, order number, buyer, tracking…', prefill))
    .addWidget(crosslyButtons_([crosslyButton_('Search', 'crosslyOnSearch', { types: types || 'listings,orders,inventory' })]));
}

function crosslySearch_(env, q, types, limit) {
  var body = crosslyCall_(env, 'GET', '/v1/search', { query: { q: String(q).slice(0, 300), types: types, limit: limit || 5 } });
  return CrosslyCore.searchHits(body);
}

function crosslyHitRow_(hit) {
  var amount = hit.amountCents !== null ? CrosslyCore.formatCents(hit.amountCents, hit.currency) : '';
  var bottom = [hit.subtitle, amount, hit.platforms.join(', ')].filter(Boolean).join(' · ');
  return crosslyRow_(crosslyEsc_(hit.type), crosslyEsc_(hit.title, 120), crosslyEsc_(bottom, 160), CrosslyCore.webUrl(hit.type, hit.id, hit.href));
}

function crosslyOnSearch(e) {
  return crosslyActionGuard_(function (env) {
    var q = crosslyInput_(e, 'q').trim();
    if (!q) return crosslyNotify_('Type something to search for.');
    var types = crosslyParams_(e).types || 'listings,orders,inventory';
    var hits = crosslySearch_(env, q, types, 5);
    var section = CardService.newCardSection().setHeader(hits.length ? 'Results' : 'No matches');
    hits.slice(0, 15).forEach(function (h) {
      section.addWidget(crosslyHitRow_(h));
    });
    if (!hits.length) section.addWidget(crosslyParagraph_('Nothing in Crossly matches "' + crosslyEsc_(q, 80) + '".'));
    var card = CardService.newCardBuilder().setHeader(crosslyHeader_('Search', CrosslyCore.clip(q, 60))).addSection(section).addSection(crosslySearchSection_(q, types, 'Search again')).build();
    return crosslyNavigate_(card, 'push');
  });
}

// ── Gmail ───────────────────────────────────────────────────────────────

var CROSSLY_KIND_LABEL = { sale: 'Sale', shipping: 'Shipping update', offer: 'Offer', message: 'Buyer message', other: 'Marketplace email' };

/** The open message only (gmail.addons.current.message.readonly). */
function crosslyReadMessage_(e) {
  GmailApp.setCurrentMessageAccessToken(e.gmail.accessToken);
  var m = GmailApp.getMessageById(e.gmail.messageId);
  return { from: m.getFrom(), subject: m.getSubject(), body: m.getPlainBody() };
}

/**
 * Find what a marketplace email is about, in Crossly:
 *  - an order number → GET /v1/orders?orderNumber= (exact; also matches platformOrderId),
 *  - otherwise (and for offers / messages) → GET /v1/search with order:/buyer:/platform: operators.
 * Returns { orders: [order|hit], conversations: [hit], offers: [hit], listings: [hit] }.
 */
function crosslyGmailLookup_(env, d) {
  var found = { orders: [], conversations: [], offers: [], listings: [] };
  if (d.orderNumber) {
    var res = crosslyCall_(env, 'GET', '/v1/orders', { query: { orderNumber: d.orderNumber, limit: 5 } });
    found.orders = CrosslyCore.listItems(res);
  }
  var needSearch = !found.orders.length || d.kind === 'offer' || d.kind === 'message';
  var query = needSearch ? CrosslyDetect.searchQuery(d) : null;
  if (query) {
    crosslySearch_(env, query.q, query.types, 3).forEach(function (h) {
      if ((h.type === 'orders' || h.type === 'sales') && !found.orders.length) found.orders.push(h);
      else if (h.type === 'conversations') found.conversations.push(h);
      else if (h.type === 'offers') found.offers.push(h);
      else if (h.type === 'listings') found.listings.push(h);
    });
  }
  return found;
}

function crosslyOnGmailMessage(e) {
  return crosslyCards_(function (env) {
    var msg = crosslyReadMessage_(e);
    var d = CrosslyDetect.detect(msg);
    if (!d) {
      return CardService.newCardBuilder()
        .setHeader(crosslyHeader_('Crossly', 'Not a marketplace email'))
        .addSection(crosslySearchSection_('', 'listings,orders,inventory'))
        .build();
    }
    return crosslyGmailCard_(env, d, crosslyGmailLookup_(env, d));
  });
}

function crosslyOrderSection_(o) {
  // A full order (GET /v1/orders) or a search hit ({ type, id, title, subtitle, href }).
  var isHit = !!o.type && !o.platform;
  var number = o.orderNumber || o.platformOrderId || '';
  var section = CardService.newCardSection().setHeader('Order' + (number ? ' ' + crosslyEsc_(number, 60) : ''));
  if (isHit) {
    section.addWidget(crosslyHitRow_(o));
  } else {
    var line = (o.lineItems && o.lineItems[0] && (o.lineItems[0].title || o.lineItems[0].name)) || o.sku || 'Order';
    section.addWidget(crosslyRow_(crosslyEsc_(o.platform) + ' · ' + crosslyEsc_(o.status), crosslyEsc_(line, 120), crosslyEsc_(['Buyer ' + (o.buyerUsername || 'unknown'), CrosslyCore.formatMoney(o.salePrice)].filter(Boolean).join(' · '))));
    if (o.trackingNumber) section.addWidget(crosslyRow_('Tracking', crosslyEsc_(o.trackingNumber, 60), crosslyEsc_(o.carrier || '')));
  }
  var shipped = !isHit && (o.trackingNumber || o.shippedAt);
  section.addWidget(
    crosslyButtons_([
      crosslyLinkButton_('Open in Crossly', CrosslyCore.webUrl('orders', o.id, isHit ? o.href : null)),
      shipped ? null : crosslyButton_('Add tracking', 'crosslyOnShowTracking', { orderId: o.id, label: number }, true),
      crosslyButton_('Message buyer', 'crosslyOnShowMessage', { target: 'order', id: o.id, label: o.buyerUsername || number }),
    ]),
  );
  return section;
}

function crosslyGmailCard_(env, d, found) {
  var card = CardService.newCardBuilder().setHeader(crosslyHeader_(d.platformName + ' · ' + CROSSLY_KIND_LABEL[d.kind], d.itemTitle ? CrosslyCore.clip(d.itemTitle, 80) : ''));
  var facts = CardService.newCardSection();
  var factRows = [];
  if (d.orderNumber) factRows.push(crosslyRow_('Order number', crosslyEsc_(d.orderNumber, 60)));
  if (d.buyer) factRows.push(crosslyRow_('Buyer', crosslyEsc_(d.buyer, 60)));
  if (d.amount) factRows.push(crosslyRow_('Amount', CrosslyCore.formatMoney(d.amount)));
  factRows.forEach(function (w) {
    facts.addWidget(w);
  });
  var factCount = factRows.length;
  var sections = [];

  found.orders.slice(0, 2).forEach(function (o) {
    sections.push(crosslyOrderSection_(o));
  });

  found.conversations.slice(0, 1).forEach(function (h) {
    var conv = crosslyCall_(env, 'GET', '/v1/inbox/' + encodeURIComponent(h.id));
    var s = CardService.newCardSection().setHeader('Conversation');
    s.addWidget(crosslyRow_(crosslyEsc_(conv.platform || h.type), crosslyEsc_(conv.itemTitle || conv.subject || h.title, 120), crosslyEsc_(conv.buyerUsername || '')));
    var buttons = [crosslyLinkButton_('Open in Crossly', CrosslyCore.webUrl('conversations', h.id)), crosslyButton_('Reply', 'crosslyOnShowMessage', { target: 'conversation', id: h.id, label: conv.buyerUsername || '' }, true)];
    s.addWidget(crosslyButtons_(buttons));
    if (conv.hasOffer && (!conv.offerStatus || /pending|active|open/i.test(conv.offerStatus))) {
      var amt = conv.offerAmount ? CrosslyCore.formatMoney(conv.offerAmount, conv.itemCurrency) : '';
      s.addWidget(crosslyRow_('Offer', amt || 'Open offer', crosslyEsc_(conv.offerStatus || '')));
      s.addWidget(
        crosslyButtons_([
          crosslyButton_('Accept' + (amt ? ' ' + amt : ''), 'crosslyOnOfferAction', { source: 'inbox', id: h.id, action: 'accept' }, true),
          crosslyButton_('Counter', 'crosslyOnShowCounter', { source: 'inbox', id: h.id, label: amt }),
          crosslyButton_('Decline', 'crosslyOnOfferAction', { source: 'inbox', id: h.id, action: 'decline' }),
        ]),
      );
    }
    sections.push(s);
  });

  found.offers.slice(0, 2).forEach(function (h) {
    var s = CardService.newCardSection().setHeader('Crossly offer');
    s.addWidget(crosslyHitRow_(h));
    if (!h.status || h.status === 'pending') {
      var amt = h.amountCents !== null ? CrosslyCore.formatCents(h.amountCents, h.currency) : '';
      s.addWidget(
        crosslyButtons_([
          crosslyButton_('Accept' + (amt ? ' ' + amt : ''), 'crosslyOnOfferAction', { source: 'crossly', id: h.id, action: 'accept' }, true),
          crosslyButton_('Counter', 'crosslyOnShowCounter', { source: 'crossly', id: h.id, label: amt }),
          crosslyButton_('Decline', 'crosslyOnOfferAction', { source: 'crossly', id: h.id, action: 'decline' }),
        ]),
      );
    }
    sections.push(s);
  });

  if (found.listings.length) {
    var ls = CardService.newCardSection().setHeader('Listing');
    found.listings.slice(0, 2).forEach(function (h) {
      ls.addWidget(crosslyHitRow_(h));
    });
    sections.push(ls);
  }

  if (!sections.length) {
    factCount += 1;
    facts.addWidget(
      crosslyParagraph_(
        'Nothing in Crossly matches this email yet. Crossly imports ' + crosslyEsc_(d.platformName) + ' orders and messages on its own, so it can take a few minutes to show up.',
      ),
    );
  }
  if (factCount) card.addSection(facts); // a section needs at least one widget
  sections.forEach(function (sec) {
    card.addSection(sec);
  });
  var q = CrosslyDetect.searchQuery(d);
  card.addSection(crosslySearchSection_(q ? q.q : '', 'orders,listings,inventory,conversations,offers', 'Search Crossly'));
  return card.build();
}

// Tracking ─────────

function crosslyOnShowTracking(e) {
  var p = crosslyParams_(e);
  var carrier = CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setTitle('Carrier').setFieldName('carrier');
  CrosslyCore.CARRIERS.forEach(function (c, i) {
    carrier.addItem(c, c, i === 0);
  });
  var card = CardService.newCardBuilder()
    .setHeader(crosslyHeader_('Add tracking', p.label ? 'Order ' + CrosslyCore.clip(p.label, 60) : ''))
    .addSection(
      CardService.newCardSection()
        .addWidget(crosslyTextInput_('trackingNumber', 'Tracking number'))
        .addWidget(carrier)
        .addWidget(crosslyTextInput_('carrierName', 'Carrier name (when Other)'))
        .addWidget(crosslyParagraph_('Crossly marks the order shipped and sends the tracking number to the marketplace.'))
        .addWidget(crosslyButtons_([crosslyButton_('Mark shipped', 'crosslyOnSubmitTracking', { orderId: p.orderId }, true)])),
    )
    .build();
  return crosslyNavigate_(card, 'push');
}

function crosslyOnSubmitTracking(e) {
  return crosslyActionGuard_(function (env) {
    var p = crosslyParams_(e);
    var tracking = CrosslyCore.normaliseTracking(crosslyInput_(e, 'trackingNumber'));
    if (!tracking) return crosslyNotify_('Enter a tracking number (6–60 letters and digits).');
    var carrier = crosslyInput_(e, 'carrier') || 'Other';
    if (carrier === 'Other') carrier = crosslyInput_(e, 'carrierName').trim();
    if (!carrier) return crosslyNotify_('Name the carrier.');
    crosslyCall_(env, 'POST', '/v1/orders/' + encodeURIComponent(p.orderId) + '/tracking', {
      body: { trackingNumber: tracking, carrier: carrier.slice(0, 40) },
    });
    return crosslyPopWith_('Tracking ' + tracking + ' sent. Crossly is updating the marketplace.');
  });
}

// Buyer messages ─────────

function crosslyOnShowMessage(e) {
  var p = crosslyParams_(e);
  var card = CardService.newCardBuilder()
    .setHeader(crosslyHeader_(p.target === 'order' ? 'Message buyer' : 'Reply', p.label ? CrosslyCore.clip(p.label, 60) : ''))
    .addSection(
      CardService.newCardSection()
        .addWidget(crosslyTextInput_('body', 'Message', '', true))
        .addWidget(crosslyParagraph_('Sent through Crossly on the marketplace, so it stays in the marketplace thread.'))
        .addWidget(crosslyButtons_([crosslyButton_('Send', 'crosslyOnSendMessage', { target: p.target, id: p.id }, true)])),
    )
    .build();
  return crosslyNavigate_(card, 'push');
}

function crosslyOnSendMessage(e) {
  return crosslyActionGuard_(function (env) {
    var p = crosslyParams_(e);
    var body = crosslyInput_(e, 'body').trim();
    if (!body) return crosslyNotify_('Write a message first.');
    if (p.target === 'order') {
      var r = crosslyCall_(env, 'POST', '/v1/orders/' + encodeURIComponent(p.id) + '/message', { body: { body: body } });
      return crosslyPopWith_(r && r.sent === false ? 'Crossly queued the message.' : 'Message sent to the buyer.');
    }
    crosslyCall_(env, 'POST', '/v1/inbox/' + encodeURIComponent(p.id) + '/reply', { body: { body: body } });
    return crosslyPopWith_('Reply sent.');
  });
}

// Offers ─────────

/** inbox → POST /v1/inbox/{id}/offer (marketplace offer on a conversation); crossly → POST /v1/offers/{id}/respond. */
function crosslyRespondOffer_(env, source, id, action, amount) {
  if (source === 'crossly') {
    var body = { action: action };
    if (action === 'counter') body.counterCents = Math.round(amount * 100);
    return crosslyCall_(env, 'POST', '/v1/offers/' + encodeURIComponent(id) + '/respond', { body: body });
  }
  var b = { action: action };
  if (action === 'counter') b.counterAmount = amount;
  return crosslyCall_(env, 'POST', '/v1/inbox/' + encodeURIComponent(id) + '/offer', { body: b });
}

function crosslyOnOfferAction(e) {
  return crosslyActionGuard_(function (env) {
    var p = crosslyParams_(e);
    if (p.action !== 'accept' && p.action !== 'decline') return crosslyNotify_('Unknown offer action.');
    crosslyRespondOffer_(env, p.source, p.id, p.action, null);
    return crosslyNotify_(p.action === 'accept' ? 'Offer accepted.' : 'Offer declined.');
  });
}

function crosslyOnShowCounter(e) {
  var p = crosslyParams_(e);
  var card = CardService.newCardBuilder()
    .setHeader(crosslyHeader_('Counter offer', p.label ? 'Buyer offered ' + CrosslyCore.clip(p.label, 30) : ''))
    .addSection(
      CardService.newCardSection()
        .addWidget(crosslyTextInput_('amount', 'Your price'))
        .addWidget(crosslyButtons_([crosslyButton_('Send counter', 'crosslyOnSubmitCounter', { source: p.source, id: p.id }, true)])),
    )
    .build();
  return crosslyNavigate_(card, 'push');
}

function crosslyOnSubmitCounter(e) {
  return crosslyActionGuard_(function (env) {
    var p = crosslyParams_(e);
    var amount = CrosslyCore.parseAmount(crosslyInput_(e, 'amount'));
    if (!amount) return crosslyNotify_('Enter a price above 0.');
    crosslyRespondOffer_(env, p.source, p.id, 'counter', amount);
    return crosslyPopWith_('Counter offer of ' + CrosslyCore.formatMoney(amount) + ' sent.');
  });
}

// ── Drive ───────────────────────────────────────────────────────────────

function crosslyOnDriveHomepage(e) {
  return crosslyCards_(function (env) {
    var hint = CardService.newCardSection().addWidget(crosslyParagraph_('Select photos of one item in Drive to create a Crossly item from them.'));
    return crosslyHomeCard_(env, hint);
  });
}

function crosslyDriveImages_(e) {
  var items = (e && e.drive && e.drive.selectedItems) || [];
  return items.filter(function (it) {
    return it && it.mimeType && String(it.mimeType).indexOf('image/') === 0;
  });
}

function crosslyOnDriveItemsSelected(e) {
  return crosslyCards_(function () {
    var images = crosslyDriveImages_(e);
    var card = CardService.newCardBuilder().setHeader(crosslyHeader_('Create a Crossly item', images.length + ' photo(s) selected'));
    if (!images.length) {
      card.addSection(CardService.newCardSection().addWidget(crosslyParagraph_('Select one or more photos (JPEG, PNG, WebP or GIF) of a single item.')));
      return card.build();
    }
    var usable = images.filter(function (it) {
      return CROSSLY_DRIVE_MIME.indexOf(it.mimeType) !== -1;
    });
    var list = CardService.newCardSection().setHeader('Photos');
    images.slice(0, 12).forEach(function (it) {
      var note = CROSSLY_DRIVE_MIME.indexOf(it.mimeType) === -1 ? 'Unsupported type: convert to JPEG' : it.addonHasFileScopePermission ? 'Ready' : 'Needs access';
      list.addWidget(crosslyRow_(null, crosslyEsc_(it.title, 80), note));
    });
    card.addSection(list);
    var missing = usable.filter(function (it) {
      return !it.addonHasFileScopePermission;
    });
    if (missing.length) {
      var access = CardService.newCardSection()
        .setHeader('Allow access')
        .addWidget(crosslyParagraph_('Crossly can only read photos you allow, one file at a time.'));
      missing.slice(0, 6).forEach(function (it) {
        access.addWidget(crosslyButtons_([crosslyButton_('Allow ' + CrosslyCore.clip(it.title, 30), 'crosslyOnDriveRequestAccess', { fileId: it.id })]));
      });
      card.addSection(access);
      return card.build();
    }
    var ids = usable.slice(0, CROSSLY_DRIVE_MAX_PHOTOS).map(function (it) {
      return it.id;
    });
    var cond = CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setTitle('Condition').setFieldName('condition');
    [['', 'Let Crossly guess'], ['new', 'New'], ['like_new', 'Like new'], ['good', 'Good'], ['fair', 'Fair'], ['poor', 'Poor']].forEach(function (c, i) {
      cond.addItem(c[1], c[0], i === 0);
    });
    card.addSection(
      CardService.newCardSection()
        .setHeader('Item')
        .addWidget(crosslyTextInput_('brand', 'Brand (optional)'))
        .addWidget(cond)
        .addWidget(crosslyParagraph_('Crossly reads the photos to suggest a title, price and details, and saves an unlisted item in your inventory. You list it from Crossly.'))
        .addWidget(crosslyButtons_([crosslyButton_('Create item', 'crosslyOnDriveCreateDraft', { ids: ids.join(',') }, true)])),
    );
    return card.build();
  });
}

function crosslyOnDriveRequestAccess(e) {
  var p = crosslyParams_(e);
  return CardService.newDriveItemsSelectedActionResponseBuilder().requestFileScope(p.fileId).build();
}

/** One Drive file's bytes through the Advanced Drive service (drive.file scope, per granted file). */
function crosslyDriveFile_(id) {
  var meta = Drive.Files.get(id, { fields: 'id,name,mimeType,size' });
  if (Number(meta.size) > CROSSLY_DRIVE_MAX_BYTES) throw new Error('"' + meta.name + '" is larger than 5 MB. Pick a smaller photo.');
  var content = Drive.Files.get(id, { alt: 'media' });
  var bytes = content && typeof content.getBytes === 'function' ? content.getBytes() : Array.isArray(content) ? content : null;
  if (!bytes) throw new Error('Could not read "' + meta.name + '" from Drive.');
  return { name: meta.name, mimeType: meta.mimeType, bytes: bytes };
}

function crosslyOnDriveCreateDraft(e) {
  return crosslyActionGuard_(function (env) {
    var p = crosslyParams_(e);
    var ids = String(p.ids || '').split(',').filter(Boolean).slice(0, CROSSLY_DRIVE_MAX_PHOTOS);
    if (!ids.length) return crosslyNotify_('Select at least one photo.');
    var files = [];
    var total = 0;
    ids.forEach(function (id) {
      var f = crosslyDriveFile_(id);
      if (total + f.bytes.length > CROSSLY_DRIVE_MAX_BYTES) return; // keep the request under the API's body limit
      total += f.bytes.length;
      files.push(f);
    });
    if (!files.length) return crosslyNotify_('Those photos are too large together. Pick fewer or smaller photos.');
    var magicReq = {
      imagesBase64: files.map(function (f) {
        return 'data:' + f.mimeType + ';base64,' + Utilities.base64Encode(f.bytes);
      }),
    };
    var brand = crosslyInput_(e, 'brand').trim();
    var condition = crosslyInput_(e, 'condition').trim();
    if (brand) magicReq.brandHint = brand.slice(0, 120);
    if (condition) magicReq.conditionHint = condition;
    var magic = crosslyCall_(env, 'POST', '/v1/ai/magic-listing', { body: magicReq });
    var item = CrosslyCore.inventoryFromMagic(magic, files.map(function (f) {
      return f.name;
    }), { brand: brand, condition: condition });
    var created = crosslyCall_(env, 'POST', '/v1/inventory', { body: item });
    var id = created && (created.id || (created.item && created.item.id) || (created.data && created.data.id));
    var card = CardService.newCardBuilder()
      .setHeader(crosslyHeader_('Item created', CrosslyCore.clip(item.defaultTitle, 80)))
      .addSection(
        CardService.newCardSection()
          .addWidget(crosslyRow_('Title', crosslyEsc_(item.defaultTitle, 140)))
          .addWidget(crosslyRow_('Suggested price', item.originalPrice ? CrosslyCore.formatMoney(item.originalPrice) : 'none'))
          .addWidget(crosslyRow_('Details', crosslyEsc_([item.brand, item.size, item.condition].filter(Boolean).join(' · ') || 'none')))
          .addWidget(crosslyParagraph_('The photos stay in your Drive. Add them on the item page in Crossly, then list it.'))
          .addWidget(crosslyButtons_([crosslyLinkButton_('Open in Crossly', CrosslyCore.webUrl('inventory', id))])),
      )
      .build();
    return crosslyNavigate_(card, 'push', 'Item created in Crossly.');
  });
}

// ── Calendar ────────────────────────────────────────────────────────────

var CROSSLY_CAL_KIND = {
  sale: 'Sale',
  scheduled_publish: 'Scheduled listing',
  drop: 'Drop',
  live_show: 'Live show',
  event: 'Event',
  rental: 'Rental',
  workflow_run: 'Workflow',
  vacation: 'Vacation',
  tax_deadline: 'Tax deadline',
  goal_period_end: 'Goal',
  appointment: 'Appointment',
};

function crosslyCalendarCard_(env, e) {
  var tz = crosslyTz_(e);
  var win = CrosslyCore.calendarWindow(Date.now(), tz.offset, 7);
  var res = crosslyCall_(env, 'GET', '/v1/calendar', { query: { from: win.from, to: win.to } });
  var rows = CrosslyCore.listItems(res);
  var section = CardService.newCardSection().setHeader('Next 7 days');
  if (!rows.length) section.addWidget(crosslyParagraph_('Nothing scheduled in Crossly this week.'));
  rows.slice(0, 20).forEach(function (r) {
    var when = r.allDay ? Utilities.formatDate(new Date(r.startsAt), 'Etc/UTC', 'EEE MMM d') + ' (all day)' : Utilities.formatDate(new Date(r.startsAt), tz.id, 'EEE MMM d, h:mm a');
    var label = (CROSSLY_CAL_KIND[r.kind] || r.kind) + (r.conflict ? ' · conflict' : '');
    section.addWidget(crosslyRow_(crosslyEsc_(label), crosslyEsc_(r.title, 120), when, CrosslyCore.webUrl(null, null, r.href)));
  });
  section.addWidget(crosslyButtons_([crosslyLinkButton_('Scheduled queue', CrosslyCore.webUrl('scheduled'))]));
  var picker = CardService.newDateTimePicker().setFieldName('when').setTitle('Publish at').setValueInMsSinceEpoch(Date.now() + 3600000);
  var schedule = CardService.newCardSection()
    .setHeader('Schedule a listing')
    .setCollapsible(true)
    .addWidget(crosslyTextInput_('q', 'Find a listing (title or SKU)'))
    .addWidget(picker)
    .addWidget(crosslyButtons_([crosslyButton_('Find listings', 'crosslyOnCalendarFind')]));
  return CardService.newCardBuilder().setHeader(crosslyHeader_('Crossly calendar', win.from + ' to ' + win.to)).addSection(section).addSection(schedule).build();
}

function crosslyOnCalendarHomepage(e) {
  return crosslyCards_(function (env) {
    return crosslyCalendarCard_(env, e);
  });
}

function crosslyOnCalendarFind(e) {
  return crosslyActionGuard_(function (env) {
    var q = crosslyInput_(e, 'q').trim();
    var at = crosslyDateInput_(e, 'when');
    if (!q) return crosslyNotify_('Type a listing title or SKU.');
    if (!at || at < Date.now()) return crosslyNotify_('Pick a time in the future.');
    var tz = crosslyTz_(e);
    var whenText = Utilities.formatDate(new Date(at), tz.id, 'EEE MMM d, h:mm a');
    var hits = crosslySearch_(env, q, 'listings', 8).filter(function (h) {
      return h.type === 'listings';
    });
    var section = CardService.newCardSection().setHeader(hits.length ? 'Publish at ' + whenText : 'No listings match');
    hits.forEach(function (h) {
      section.addWidget(crosslyHitRow_(h));
      section.addWidget(crosslyButtons_([crosslyButton_('Schedule', 'crosslyOnCalendarSchedule', { id: h.id, at: at, when: whenText })]));
    });
    if (!hits.length) section.addWidget(crosslyParagraph_('Try another title or SKU.'));
    var card = CardService.newCardBuilder().setHeader(crosslyHeader_('Schedule a listing', CrosslyCore.clip(q, 60))).addSection(section).build();
    return crosslyNavigate_(card, 'push');
  });
}

function crosslyOnCalendarSchedule(e) {
  return crosslyActionGuard_(function (env) {
    var p = crosslyParams_(e);
    var res = crosslyCall_(env, 'POST', '/v1/listings/schedule', { body: CrosslyCore.schedulePayload(p.id, Number(p.at)) });
    var data = (res && res.data) || {};
    if (!data.scheduled) {
      var why = data.skipped && data.skipped[0] ? data.skipped[0].reason || data.skipped[0].code || '' : '';
      return crosslyNotify_('Not scheduled' + (why ? ': ' + why : '') + (data.message ? ' (' + data.message + ')' : ''));
    }
    return crosslyPopWith_(data.message || 'Scheduled for ' + p.when + '.');
  });
}

// ── Docs ────────────────────────────────────────────────────────────────

function crosslyOnDocsHomepage(e) {
  return crosslyCards_(function () {
    var days = CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setTitle('Period').setFieldName('days');
    [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last 365 days']].forEach(function (d, i) {
      days.addItem(d[1], d[0], i === 1);
    });
    return CardService.newCardBuilder()
      .setHeader(crosslyHeader_('Crossly for Docs'))
      .addSection(
        CardService.newCardSection()
          .setHeader('Insert a listing')
          .addWidget(crosslyTextInput_('q', 'Listing title or SKU'))
          .addWidget(crosslyButtons_([crosslyButton_('Find', 'crosslyOnDocsSearch')])),
      )
      .addSection(
        CardService.newCardSection()
          .setHeader('Insert a sales summary')
          .addWidget(days)
          .addWidget(crosslyButtons_([crosslyButton_('Insert summary', 'crosslyOnDocsInsertSummary', {}, true)])),
      )
      .build();
  });
}

function crosslyOnDocsSearch(e) {
  return crosslyActionGuard_(function (env) {
    var q = crosslyInput_(e, 'q').trim();
    if (!q) return crosslyNotify_('Type a listing title or SKU.');
    var hits = crosslySearch_(env, q, 'listings', 8).filter(function (h) {
      return h.type === 'listings';
    });
    var section = CardService.newCardSection().setHeader(hits.length ? 'Listings' : 'No listings match');
    hits.forEach(function (h) {
      section.addWidget(crosslyHitRow_(h));
      section.addWidget(crosslyButtons_([crosslyButton_('Insert', 'crosslyOnDocsInsertListing', { id: h.id })]));
    });
    if (!hits.length) section.addWidget(crosslyParagraph_('Try another title or SKU.'));
    return crosslyNavigate_(CardService.newCardBuilder().setHeader(crosslyHeader_('Insert a listing', CrosslyCore.clip(q, 60))).addSection(section).build(), 'push');
  });
}

/** Insert after the paragraph holding the cursor, else at the end of the body. Returns the next insert index. */
function crosslyDocsIndex_(doc) {
  var body = doc.getBody();
  var cursor = doc.getCursor();
  if (cursor) {
    var el = cursor.getElement();
    while (el && el.getParent() && el.getParent().getType() !== DocumentApp.ElementType.BODY_SECTION) el = el.getParent();
    if (el && el.getParent()) return body.getChildIndex(el) + 1;
  }
  return body.getNumChildren();
}

function crosslyOnDocsInsertListing(e) {
  return crosslyActionGuard_(function (env) {
    var p = crosslyParams_(e);
    var l = crosslyCall_(env, 'GET', '/v1/listings/' + encodeURIComponent(p.id));
    var doc = DocumentApp.getActiveDocument();
    var body = doc.getBody();
    var i = crosslyDocsIndex_(doc);
    body.insertParagraph(i++, l.title || l.name || 'Listing').setHeading(DocumentApp.ParagraphHeading.HEADING2);
    var facts = [
      l.price ? CrosslyCore.formatMoney(l.price, l.currency) : null,
      l.sku ? 'SKU ' + l.sku : null,
      l.brand,
      l.size ? 'Size ' + l.size : null,
      l.condition,
    ].filter(Boolean);
    if (facts.length) body.insertParagraph(i++, facts.join(' · '));
    if (l.description) body.insertParagraph(i++, String(l.description));
    (l.platformListings || [])
      .filter(function (pl) {
        return pl.platformListingUrl && /active|live|listed/i.test(pl.status || '');
      })
      .slice(0, 10)
      .forEach(function (pl) {
        var item = body.insertListItem(i++, pl.platform + ': ' + pl.platformListingUrl);
        item.setLinkUrl(pl.platformListingUrl);
      });
    return crosslyPopWith_('Inserted "' + CrosslyCore.clip(l.title || 'listing', 60) + '".');
  });
}

function crosslyOnDocsInsertSummary(e) {
  return crosslyActionGuard_(function (env) {
    var days = Number(crosslyInput_(e, 'days')) || 30;
    var tz = crosslyTz_(e);
    var s = crosslyCall_(env, 'GET', '/v1/analytics/summary', { query: { days: days, tz: tz.id === 'Etc/UTC' ? undefined : tz.id } });
    var doc = DocumentApp.getActiveDocument();
    var body = doc.getBody();
    var i = crosslyDocsIndex_(doc);
    body.insertParagraph(i++, 'Crossly sales, last ' + days + ' days').setHeading(DocumentApp.ParagraphHeading.HEADING3);
    var rows = [
      ['Orders', String(s.sales || 0)],
      ['Units sold', String(s.unitsSold || 0)],
      ['Net sales', CrosslyCore.formatCents(s.netSalesCents || 0)],
      ['Fees', CrosslyCore.formatCents(s.feesCents || 0)],
    ];
    if (typeof s.netProfitCents === 'number') rows.push(['Net profit', CrosslyCore.formatCents(s.netProfitCents)]);
    body.insertTable(i, rows);
    return crosslyNotify_('Sales summary inserted.');
  });
}

// ── Sheets ──────────────────────────────────────────────────────────────

function crosslyOnSheetsHomepage(e) {
  return crosslyCards_(function () {
    var pull = CardService.newCardSection()
      .setHeader('Pull into this spreadsheet')
      .addWidget(crosslyParagraph_('Each pull writes its own tab and walks every page.'))
      .addWidget(crosslyButtons_([crosslyButton_('Inventory', 'crosslyOnSheetsPull', { key: 'inventory' }), crosslyButton_('Listings', 'crosslyOnSheetsPull', { key: 'listings' })]))
      .addWidget(crosslyButtons_([crosslyButton_('Orders', 'crosslyOnSheetsPull', { key: 'orders' }), crosslyButton_('Sales', 'crosslyOnSheetsPull', { key: 'sales' })]));
    var push = CardService.newCardSection()
      .setHeader('Push your edits')
      .addWidget(crosslyParagraph_('Edit the yellow column (quantityAvailable on Crossly Inventory, price on Crossly Listings), then push. Only changed rows are sent.'))
      .addWidget(crosslyButtons_([crosslyButton_('Push stock', 'crosslyOnSheetsPush', { what: 'stock' }, true), crosslyButton_('Push prices', 'crosslyOnSheetsPush', { what: 'prices' }, true)]));
    return CardService.newCardBuilder().setHeader(crosslyHeader_('Crossly for Sheets')).addSection(pull).addSection(push).build();
  });
}

function crosslyOnSheetsPull(e) {
  return crosslyActionGuard_(function (env) {
    var key = crosslyParams_(e).key;
    if (!CrosslyCore.SHEETS[key]) return crosslyNotify_('Unknown tab.');
    return crosslyNotify_(crosslyPull_(env, key).message);
  });
}

function crosslyOnSheetsPush(e) {
  return crosslyActionGuard_(function (env) {
    var r = crosslyParams_(e).what === 'prices' ? crosslyPushPrices_(env) : crosslyPushStock_(env);
    var msg = r.message;
    if (r.invalid) msg += ' ' + r.invalid + ' row(s) had an invalid value and were left alone.';
    return crosslyNotify_(msg);
  });
}
