'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const detect = require('../src/detect.js');

test('eBay sale: platform, kind, order number, buyer, amount and title', () => {
  const d = detect.detect({
    from: 'eBay <ebay@ebay.com>',
    subject: 'You made the sale for Nike Air Max 90 Size 10',
    body: 'Order number: 12-34567-89012\nBuyer: sneakerhead22\nSold for $120.00',
  });
  assert.deepEqual(d, {
    platform: 'ebay',
    platformName: 'eBay',
    kind: 'sale',
    orderNumber: '12-34567-89012',
    buyer: 'sneakerhead22',
    amount: 120,
    itemTitle: 'Nike Air Max 90 Size 10',
  });
  assert.deepEqual(detect.searchQuery(d), { q: 'order:12-34567-89012', types: 'orders,sales,listings' });
});

test('Poshmark offer: buyer, amount and the item after "offer of $x on"', () => {
  const d = detect.detect({ from: 'Poshmark <offers@poshmark.com>', subject: 'jane_doe made you an offer of $45 on Vintage Levi Jacket', body: '' });
  assert.equal(d.kind, 'offer');
  assert.equal(d.buyer, 'jane_doe');
  assert.equal(d.amount, 45);
  assert.equal(d.itemTitle, 'Vintage Levi Jacket');
  assert.deepEqual(detect.searchQuery(d), { q: 'buyer:jane_doe Vintage Levi Jacket platform:poshmark', types: 'offers,conversations,listings' });
});

test('Mercari message, Re: prefix stripped from the title', () => {
  const d = detect.detect({ from: 'Mercari <no-reply@mercari.com>', subject: 'Re: You have a new message about Pokemon Card', body: '' });
  assert.equal(d.kind, 'message');
  assert.equal(d.itemTitle, 'Pokemon Card');
});

test('Shopify order: "Order #1001" is the order number', () => {
  const d = detect.detect({ from: 'My Store <store@shopify.com>', subject: '[My Store] Order #1001 placed by John Smith', body: '' });
  assert.equal(d.platform, 'shopify');
  assert.equal(d.kind, 'sale');
  assert.equal(d.orderNumber, '1001');
});

test('sender domains: subdomains match, look-alikes do not, other mail is not a marketplace', () => {
  assert.equal(detect.platformForDomain('members.ebay.com').id, 'ebay');
  assert.equal(detect.platformForDomain('notebay.com'), null);
  assert.equal(detect.detect({ from: 'a@ebay.com.evil.io', subject: 'You sold it' }), null);
  assert.equal(detect.detect({ from: 'friend@gmail.com', subject: 'Order #12345 sold' }), null);
  assert.equal(detect.senderDomain('"Facebook" <notification@facebookmail.com>'), 'facebookmail.com');
  assert.equal(detect.detect({ from: 'notification@facebookmail.com', subject: 'Someone sent you a message' }).platform, 'facebook');
});

test('order numbers need a digit; words after "order" are not ids', () => {
  assert.equal(detect.orderNumberIn('Your order confirmed'), null);
  assert.equal(detect.orderNumberIn('Order ID: A1B2C3'), 'A1B2C3');
  assert.equal(detect.orderNumberIn('Crossly order 112-1234567-7654321'), '112-1234567-7654321');
});

test('kinds: offer beats sale; shipping and other', () => {
  assert.equal(detect.kindOf('Counteroffer on your sold item', ''), 'offer');
  assert.equal(detect.kindOf('Your package was delivered', ''), 'shipping');
  assert.equal(detect.kindOf('Weekly newsletter', ''), 'other');
});

test('searchQuery is null when the email names nothing searchable', () => {
  assert.equal(detect.searchQuery(null), null);
  assert.equal(detect.searchQuery({ kind: 'other', platform: 'ebay' }), null);
});

test('platform ids are Crossly platform ids, each listed once', () => {
  const ids = detect.PLATFORMS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['ebay', 'poshmark', 'mercari', 'depop', 'etsy', 'grailed', 'vinted', 'whatnot', 'facebook', 'shopify']) {
    assert.ok(ids.includes(id), id);
  }
});
