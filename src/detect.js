/**
 * Crossly for Google Workspace — marketplace email detection (pure logic).
 *
 * Looks at the sender, subject and the start of the plain-text body of ONE
 * open Gmail message (the add-on only ever sees the message the user has
 * open) and decides:
 *   - which marketplace sent it (by sender domain),
 *   - what it is about (sale, offer, buyer message, shipping update),
 *   - any order number, buyer username, amount and item title it quotes.
 *
 * Nothing here touches an Apps Script global, so it runs under `node --test`.
 * Platform ids match Crossly's own platform ids (the `platform` field of
 * orders, listings and conversations in the API).
 */
/* exported CrosslyDetect */
var CrosslyDetect = (function () {
  'use strict';

  /** Sender domains per marketplace. A sender matches a domain or any subdomain of it. */
  var PLATFORMS = [
    { id: 'ebay', name: 'eBay', domains: ['ebay.com', 'ebay.co.uk', 'ebay.de', 'ebay.ca', 'ebay.com.au', 'ebay.fr', 'ebay.it', 'ebay.es', 'ebay.ie', 'ebay.at', 'ebay.nl'] },
    { id: 'poshmark', name: 'Poshmark', domains: ['poshmark.com', 'poshmark.ca'] },
    { id: 'mercari', name: 'Mercari', domains: ['mercari.com', 'mercariapp.com'] },
    { id: 'depop', name: 'Depop', domains: ['depop.com', 'depopmail.com'] },
    { id: 'etsy', name: 'Etsy', domains: ['etsy.com'] },
    { id: 'grailed', name: 'Grailed', domains: ['grailed.com'] },
    {
      id: 'vinted',
      name: 'Vinted',
      domains: ['vinted.com', 'vinted.co.uk', 'vinted.fr', 'vinted.de', 'vinted.es', 'vinted.it', 'vinted.nl', 'vinted.be', 'vinted.pl', 'vinted.lt', 'vinted.cz', 'vinted.at', 'vinted.pt', 'vinted.se'],
    },
    { id: 'whatnot', name: 'Whatnot', domains: ['whatnot.com'] },
    { id: 'facebook', name: 'Facebook Marketplace', domains: ['facebookmail.com', 'facebook.com'] },
    { id: 'shopify', name: 'Shopify', domains: ['shopify.com', 'shopifyemail.com'] },
    { id: 'offerup', name: 'OfferUp', domains: ['offerup.com'] },
    { id: 'vestiaire', name: 'Vestiaire Collective', domains: ['vestiairecollective.com'] },
    { id: 'reverb', name: 'Reverb', domains: ['reverb.com'] },
    { id: 'stockx', name: 'StockX', domains: ['stockx.com'] },
    { id: 'tiktok_shop', name: 'TikTok Shop', domains: ['shop.tiktok.com', 'tiktokshop.com'] },
    { id: 'walmart', name: 'Walmart', domains: ['walmart.com'] },
    { id: 'amazon', name: 'Amazon', domains: ['marketplace.amazon.com', 'sellercentral.amazon.com'] },
    { id: 'bonanza', name: 'Bonanza', domains: ['bonanza.com'] },
    { id: 'discogs', name: 'Discogs', domains: ['discogs.com'] },
    { id: 'curtsy', name: 'Curtsy', domains: ['curtsyapp.com'] },
    { id: 'tcgplayer', name: 'TCGplayer', domains: ['tcgplayer.com'] },
    { id: 'crossly', name: 'Crossly', domains: ['crossly.net'] },
  ];

  /** Checked in this order; the first match wins. */
  var KINDS = [
    { kind: 'offer', re: /\boffers?\b|counter-?offer|best offer|made you an offer|offered\b/ },
    {
      kind: 'sale',
      re: /\bsold\b|made (?:a|the) sale|\bnew order\b|order (?:confirmed|received|placed|#)|has been (?:purchased|bought)|\bpurchased\b|bought your|ready to ship|time to ship|shipping label|\bship (?:it|your|this)\b/,
    },
    { kind: 'shipping', re: /\bdelivered\b|has shipped|out for delivery|in transit|tracking update|shipment/ },
    { kind: 'message', re: /\bmessages?\b|question|\basked\b|sent you|replied|\bcomment/ },
  ];

  var EBAY_ORDER = /\b(\d{2}-\d{5}-\d{5})\b/;
  var CROSSLY_ORDER = /\b(\d{3}-\d{7}-\d{7})\b/;
  var GENERIC_ORDER = /\border\s*(?:number|no\.?|id|#)?\s*[:#]?\s*#?\s*([A-Z0-9][A-Z0-9-]{3,40})/i;
  var BUYER_PATTERNS = [
    /\bbuyer(?:'s)?\s*(?:username|user name|name|id)?\s*[:-]\s*@?([A-Za-z0-9._-]{2,40})/i,
    /@([A-Za-z0-9._-]{3,40})\s+(?:made|sent|bought|purchased|offered|has made|has sent|commented|asked)/i,
    /\b([A-Za-z0-9._-]{3,40})\s+(?:made you an offer|made an offer|sent you an offer|sent you a message|bought your|purchased your)/i,
  ];
  var MONEY = /(?:US\s?)?\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/;
  var TITLE_PATTERNS = [
    /\b(?:sale for|sold(?: on \w+)?:|you sold|offer(?: of \S+)? on|offer for|order for|question about|message about|bought|purchased)\s+["“']?(.{4,140}?)["”']?\s*(?:!|\.?$)/i,
    /:\s*["“']?(.{6,140}?)["”']?\s*$/,
  ];

  function lower(s) {
    return String(s || '').toLowerCase();
  }

  /** `"eBay" <ebay@ebay.com>` → `ebay.com`. */
  function senderDomain(from) {
    var m = /<([^>]+)>/.exec(String(from || ''));
    var address = (m ? m[1] : String(from || '')).trim();
    var at = address.lastIndexOf('@');
    return at === -1 ? '' : lower(address.slice(at + 1)).replace(/[>\s]/g, '');
  }

  function platformForDomain(domain) {
    if (!domain) return null;
    for (var i = 0; i < PLATFORMS.length; i += 1) {
      var p = PLATFORMS[i];
      for (var j = 0; j < p.domains.length; j += 1) {
        var d = p.domains[j];
        if (domain === d || domain.slice(-(d.length + 1)) === '.' + d) return p;
      }
    }
    return null;
  }

  function kindOf(subject, body) {
    var text = lower(subject) + '\n' + lower(String(body || '').slice(0, 600));
    for (var i = 0; i < KINDS.length; i += 1) {
      if (KINDS[i].re.test(lower(subject))) return KINDS[i].kind;
    }
    for (var k = 0; k < KINDS.length; k += 1) {
      if (KINDS[k].re.test(text)) return KINDS[k].kind;
    }
    return 'other';
  }

  function orderNumberIn(text) {
    var s = String(text || '');
    var m = EBAY_ORDER.exec(s) || CROSSLY_ORDER.exec(s);
    if (m) return m[1];
    var g = GENERIC_ORDER.exec(s);
    if (g && /\d/.test(g[1])) return g[1].replace(/-+$/, '');
    return null;
  }

  function buyerIn(text) {
    var s = String(text || '');
    for (var i = 0; i < BUYER_PATTERNS.length; i += 1) {
      var m = BUYER_PATTERNS[i].exec(s);
      if (m && !/^(you|your|the|a|an|someone|buyer|seller)$/i.test(m[1])) return m[1];
    }
    return null;
  }

  function amountIn(text) {
    var m = MONEY.exec(String(text || ''));
    if (!m) return null;
    var n = Number(m[1].replace(/,/g, ''));
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function titleIn(subject) {
    var s = String(subject || '').replace(/^\s*(?:re|fwd?|fw)\s*:\s*/i, '').trim();
    for (var i = 0; i < TITLE_PATTERNS.length; i += 1) {
      var m = TITLE_PATTERNS[i].exec(s);
      if (m) {
        var t = m[1].trim().replace(/\s+(?:is ready to ship|has sold|sold)$/i, '');
        if (t.length >= 4 && !/^\$?\d+(?:\.\d+)?$/.test(t)) return t;
      }
    }
    return null;
  }

  /**
   * @param msg { from, subject, body }
   * @returns null for a non-marketplace sender, else
   *   { platform, platformName, kind, orderNumber, buyer, amount, itemTitle }
   */
  function detect(msg) {
    var m = msg || {};
    var platform = platformForDomain(senderDomain(m.from));
    if (!platform) return null;
    var subject = String(m.subject || '');
    var body = String(m.body || '').slice(0, 5000);
    return {
      platform: platform.id,
      platformName: platform.name,
      kind: kindOf(subject, body),
      orderNumber: orderNumberIn(subject) || orderNumberIn(body),
      buyer: buyerIn(subject) || buyerIn(body),
      amount: amountIn(subject) || amountIn(body),
      itemTitle: titleIn(subject),
    };
  }

  /** The `GET /v1/search` groups that answer each kind of email, best first. */
  var SEARCH_TYPES = {
    sale: 'orders,sales,listings',
    shipping: 'orders,sales',
    offer: 'offers,conversations,listings',
    message: 'conversations,orders,listings',
    other: 'orders,listings,conversations',
  };

  /**
   * The `GET /v1/search` query for a detected email (search operators: order:,
   * buyer:, platform:). Returns null when the email names nothing to search for.
   */
  function searchQuery(d) {
    if (!d) return null;
    if (d.orderNumber) return { q: 'order:' + d.orderNumber, types: SEARCH_TYPES[d.kind] || SEARCH_TYPES.other };
    var parts = [];
    if (d.buyer) parts.push('buyer:' + d.buyer);
    if (d.itemTitle) parts.push(d.itemTitle);
    if (!parts.length) return null;
    if (d.platform && d.platform !== 'crossly') parts.push('platform:' + d.platform);
    return { q: parts.join(' ').slice(0, 300), types: SEARCH_TYPES[d.kind] || SEARCH_TYPES.other };
  }

  return {
    PLATFORMS: PLATFORMS,
    SEARCH_TYPES: SEARCH_TYPES,
    senderDomain: senderDomain,
    platformForDomain: platformForDomain,
    kindOf: kindOf,
    orderNumberIn: orderNumberIn,
    buyerIn: buyerIn,
    amountIn: amountIn,
    titleIn: titleIn,
    detect: detect,
    searchQuery: searchQuery,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = CrosslyDetect;
