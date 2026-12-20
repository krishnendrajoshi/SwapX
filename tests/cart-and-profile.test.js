const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const { createApp } = require('../backend/app');
const { pool } = require('../backend/config/db');

let server;
let baseUrl;

const suffix = String(Date.now()).slice(-6);
const BUYER_USN = `01FE26C${suffix.slice(0, 4)}`.slice(0, 11);
const SELLER1_USN = `01FE26D${suffix.slice(0, 4)}`.slice(0, 11);
const SELLER2_USN = `01FE26E${suffix.slice(0, 4)}`.slice(0, 11);

const BUYER_EMAIL = `cart_buyer_${suffix}@kletech.ac.in`;
const SELLER1_EMAIL = `cart_s1_${suffix}@kletech.ac.in`;
const SELLER2_EMAIL = `cart_s2_${suffix}@kletech.ac.in`;

let buyerToken;
let seller1Token;
let seller2Token;
let prod1Id;
let prod2Id;
let prod3Id;

async function req(p, { method = 'GET', token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${p}`, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

describe('SwapX Profile Password & Shopping Cart Workflow', () => {
  before(async () => {
    const app = createApp();
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const bRes = await req('/api/signup', {
      method: 'POST',
      body: {
        name: 'Cart Buyer',
        usn: BUYER_USN,
        email: BUYER_EMAIL,
        dept: 'CSE',
        semester: 5,
        password: 'Password123',
        roles: ['STUDENT']
      }
    });
    assert.equal(bRes.status, 201);
    buyerToken = bRes.data.token;

    const s1Res = await req('/api/signup', {
      method: 'POST',
      body: {
        name: 'Seller One',
        usn: SELLER1_USN,
        email: SELLER1_EMAIL,
        dept: 'CSE',
        semester: 6,
        password: 'Password123',
        roles: ['STUDENT', 'SELLER'],
        upi_id: 'seller1@okaxis'
      }
    });
    assert.equal(s1Res.status, 201);
    seller1Token = s1Res.data.token;

    const s2Res = await req('/api/signup', {
      method: 'POST',
      body: {
        name: 'Seller Two',
        usn: SELLER2_USN,
        email: SELLER2_EMAIL,
        dept: 'ECE',
        semester: 6,
        password: 'Password123',
        roles: ['STUDENT', 'SELLER'],
        upi_id: 'seller2@okaxis'
      }
    });
    assert.equal(s2Res.status, 201);
    seller2Token = s2Res.data.token;

    const p1 = await req('/api/products', {
      method: 'POST',
      token: seller1Token,
      body: { product_name: 'Algo Book', category: 'Books', product_type: 'SELL', listed_price: 25, stock: 3 }
    });
    assert.equal(p1.status, 201);
    prod1Id = p1.data.product_id;

    const p2 = await req('/api/products', {
      method: 'POST',
      token: seller1Token,
      body: { product_name: 'Drafting Kit', category: 'Stationery', product_type: 'SELL', listed_price: 15, stock: 2 }
    });
    assert.equal(p2.status, 201);
    prod2Id = p2.data.product_id;

    const p3 = await req('/api/products', {
      method: 'POST',
      token: seller2Token,
      body: { product_name: 'Lab Coat', category: 'Other', product_type: 'SELL', listed_price: 40, stock: 2 }
    });
    assert.equal(p3.status, 201);
    prod3Id = p3.data.product_id;
  });

  after(async () => {
    try {
      await pool.execute('DELETE FROM orders WHERE buyer_usn = ? OR seller_usn IN (?, ?)', [BUYER_USN, SELLER1_USN, SELLER2_USN]);
      await pool.execute('DELETE FROM products WHERE product_id IN (?, ?, ?)', [prod1Id, prod2Id, prod3Id]);
      await pool.execute('DELETE FROM users WHERE usn IN (?, ?, ?)', [BUYER_USN, SELLER1_USN, SELLER2_USN]);
    } catch {}
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });

  it('rejects wrong current password and updates password with valid current password', async () => {
    const bad = await req('/api/me/password', {
      method: 'PUT',
      token: buyerToken,
      body: { currentPassword: 'WrongPassword', newPassword: 'NewPassword123' }
    });
    assert.equal(bad.status, 401);

    const good = await req('/api/me/password', {
      method: 'PUT',
      token: buyerToken,
      body: { currentPassword: 'Password123', newPassword: 'NewPassword123' }
    });
    assert.equal(good.status, 200);
    assert.equal(good.data.success, true);

    const loginNew = await req('/api/login', {
      method: 'POST',
      body: { email: BUYER_EMAIL, password: 'NewPassword123' }
    });
    assert.equal(loginNew.status, 200);
    buyerToken = loginNew.data.token;
  });

  it('supports full cart lifecycle, single-seller conflict, and idempotent checkout', async () => {
    // Prevent adding own product
    const own = await req('/api/cart/items', {
      method: 'POST',
      token: seller1Token,
      body: { productId: prod1Id, quantity: 1 }
    });
    assert.equal(own.status, 400);

    // Add first product
    const add1 = await req('/api/cart/items', {
      method: 'POST',
      token: buyerToken,
      body: { productId: prod1Id, quantity: 1 }
    });
    assert.equal(add1.status, 200);
    assert.equal(add1.data.itemCount, 1);
    assert.equal(add1.data.items[0].productId, prod1Id);
    assert.equal(add1.data.items[0].title, 'Algo Book');
    assert.equal(add1.data.items[0].price, 25);

    // Add same product again -> increments quantity
    const addAgain = await req('/api/cart/items', {
      method: 'POST',
      token: buyerToken,
      body: { productId: prod1Id, quantity: 1 }
    });
    assert.equal(addAgain.status, 200);
    assert.equal(addAgain.data.itemCount, 2);
    assert.equal(addAgain.data.items[0].quantity, 2);
    assert.equal(addAgain.data.items[0].subtotal, 50);

    // Reject quantity <= 0 or > stock
    const zeroQty = await req(`/api/cart/items/${prod1Id}`, {
      method: 'PATCH',
      token: buyerToken,
      body: { quantity: 0 }
    });
    assert.equal(zeroQty.status, 400);

    const overStock = await req(`/api/cart/items/${prod1Id}`, {
      method: 'PATCH',
      token: buyerToken,
      body: { quantity: 99 }
    });
    assert.equal(overStock.status, 400);

    // Decrease quantity to 1
    const dec = await req(`/api/cart/items/${prod1Id}`, {
      method: 'PATCH',
      token: buyerToken,
      body: { quantity: 1 }
    });
    assert.equal(dec.status, 200);
    assert.equal(dec.data.itemCount, 1);

    // Add second product from same seller
    const addSameSeller = await req('/api/cart/items', {
      method: 'POST',
      token: buyerToken,
      body: { productId: prod2Id, quantity: 1 }
    });
    assert.equal(addSameSeller.status, 200);
    assert.equal(addSameSeller.data.items.length, 2);
    assert.equal(addSameSeller.data.itemCount, 2);
    assert.equal(addSameSeller.data.totalAmount, 40);

    // Conflict with another seller
    const conflict = await req('/api/cart/items', {
      method: 'POST',
      token: buyerToken,
      body: { productId: prod3Id, quantity: 1 }
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.code, 'DIFFERENT_SELLER');

    // Replace cart with new seller's product
    const replaced = await req('/api/cart/items', {
      method: 'POST',
      token: buyerToken,
      body: { productId: prod3Id, quantity: 1, clearExisting: true }
    });
    assert.equal(replaced.status, 200);
    assert.equal(replaced.data.items.length, 1);
    assert.equal(replaced.data.items[0].productId, prod3Id);

    // Remove item
    const removed = await req(`/api/cart/items/${prod3Id}`, {
      method: 'DELETE',
      token: buyerToken
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.itemCount, 0);

    // Add prod1Id back and checkout with TOKENS
    await req('/api/cart/items', {
      method: 'POST',
      token: buyerToken,
      body: { productId: prod1Id, quantity: 1 }
    });

    const summary = await req('/api/checkout', { token: buyerToken });
    assert.equal(summary.status, 200);
    assert.equal(summary.data.items[0].title, 'Algo Book');
    assert.equal(summary.data.totalAmount, 25);

    const idemKey = `cart_test_${Date.now()}`;
    const ord1 = await req('/api/checkout/place-order', {
      method: 'POST',
      token: buyerToken,
      body: { paymentMethod: 'TOKENS', idempotencyKey: idemKey }
    });
    assert.equal(ord1.status, 201);

    const ordReplay = await req('/api/checkout/place-order', {
      method: 'POST',
      token: buyerToken,
      body: { paymentMethod: 'TOKENS', idempotencyKey: idemKey }
    });
    assert.equal(ordReplay.status, 200);
    assert.equal(ordReplay.data.orderId, ord1.data.orderId);
    assert.equal(ordReplay.data.idempotentReplay, true);

    // Cart should be empty after checkout
    const afterCart = await req('/api/cart', { token: buyerToken });
    assert.equal(afterCart.data.itemCount, 0);
  });
});
