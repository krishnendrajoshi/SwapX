const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const { createApp } = require('../backend/app');
const { pool } = require('../backend/config/db');

let server;
let baseUrl;
const createdUsns = [];

async function request(urlPath, { method = 'GET', token, body, formData } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && !formData) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: formData || (body ? JSON.stringify(body) : undefined)
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

describe('JPVM Product-Order Settlement & Tutor Availability', () => {
  const suffix = Date.now().toString().slice(-4);
  const buyerUsn = `01FE24J${suffix}`;
  const sellerUsn = `01FE24K${suffix}`;
  const otherUsn = `01FE24L${suffix}`;

  let buyerToken = '';
  let sellerToken = '';
  let otherToken = '';
  let adminToken = '';
  let originalDemoFlag;

  before(async () => {
    originalDemoFlag = process.env.JPVM_DEMO_PURCHASES_ENABLED;
    process.env.JPVM_DEMO_PURCHASES_ENABLED = 'true';

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    for (const [usn, name, email] of [
      [buyerUsn, 'JPVM Buyer', `jbuyer${suffix}@kletech.ac.in`],
      [sellerUsn, 'JPVM Seller', `jseller${suffix}@kletech.ac.in`],
      [otherUsn, 'JPVM Other', `jother${suffix}@kletech.ac.in`]
    ]) {
      createdUsns.push(usn);
      const res = await request('/api/signup', {
        method: 'POST',
        body: {
          role: 'buyer',
          usn,
          email,
          name,
          semester: 5,
          dept: 'CSE',
          dob: '2003-04-12',
          password: 'Password@123'
        }
      });
      assert.equal(res.status, 201);
      if (usn === buyerUsn) buyerToken = res.body.token;
      if (usn === sellerUsn) sellerToken = res.body.token;
      if (usn === otherUsn) otherToken = res.body.token;
    }

    await request('/api/seller/onboard', {
      method: 'POST',
      token: sellerToken,
      body: { upi_id: 'jpvmseller@okaxis' }
    });

    // Top up buyer with 300 demo tokens (total 350)
    const topup = await request('/api/jpvm/demo-purchase', {
      method: 'POST',
      token: buyerToken,
      body: { moneyAmount: 300, idempotencyKey: `topup_${suffix}` }
    });
    assert.equal(topup.status, 201);

    const adm = await request('/api/login', {
      method: 'POST',
      body: { email: process.env.ADMIN_EMAIL || 'admin@kletech', password: process.env.ADMIN_PASSWORD || 'Admin@123', role: 'admin' }
    });
    assert.equal(adm.status, 200);
    adminToken = adm.body.token;
  });

  after(async () => {
    if (originalDemoFlag === undefined) delete process.env.JPVM_DEMO_PURCHASES_ENABLED;
    else process.env.JPVM_DEMO_PURCHASES_ENABLED = originalDemoFlag;

    if (server) await new Promise((resolve) => server.close(resolve));
    if (createdUsns.length) {
      const ph = createdUsns.map(() => '?').join(',');
      await pool.execute(`DELETE FROM disputes WHERE raised_by_usn IN (${ph}) OR against_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM transaction_logs WHERE usn IN (${ph}) OR actor_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM order_items WHERE order_id IN (SELECT order_id FROM orders WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph}))`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM payment_records WHERE buyer_usn IN (${ph}) OR payee_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM jpvm_transactions WHERE sender_usn IN (${ph}) OR receiver_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM jpvm_purchases WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM orders WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM cart_items WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM product_offers WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM products WHERE seller_usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM jpvm_wallets WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM user_payment_details WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM seller_profiles WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM users WHERE usn IN (${ph})`, createdUsns);
    }
    await pool.end();
  });

  async function createProduct(title, price, stock = 1) {
    const fd = new FormData();
    fd.append('title', title);
    fd.append('category', 'Books');
    fd.append('price', String(price));
    fd.append('stock', String(stock));
    const res = await request('/api/products', { method: 'POST', token: sellerToken, formData: fd });
    assert.equal(res.status, 201);
    return res.body.product_id;
  }

  it('1-9 & 11. locks ₹100 tokens on cart purchase, settles seller on Mark as Received, and blocks duplicate/simultaneous/unauthorized receipt', async () => {
    const pid = await createProduct('Engineering Math', 100, 1);
    const bBefore = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet;
    const sBefore = (await request('/api/wallet/balance', { token: sellerToken })).body.wallet;

    await request('/api/cart/items', { method: 'POST', token: buyerToken, body: { productId: pid, quantity: 1 } });
    const ord = await request('/api/checkout/place-order', {
      method: 'POST',
      token: buyerToken,
      body: { paymentMethod: 'TOKENS', idempotencyKey: `jpvm_cart_${suffix}` }
    });
    assert.equal(ord.status, 201);
    const orderId = ord.body.orderId;

    // 2, 3, 4: Buyer available -100, locked +100; seller unchanged
    const bMid = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet;
    const sMid = (await request('/api/wallet/balance', { token: sellerToken })).body.wallet;
    assert.equal(bMid.availableBalance, bBefore.availableBalance - 100);
    assert.equal(bMid.lockedBalance, bBefore.lockedBalance + 100);
    assert.equal(sMid.availableBalance, sBefore.availableBalance);

    // 9: Unauthorized users (seller and other) cannot confirm receipt
    assert.equal((await request(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: sellerToken })).status, 403);
    assert.equal((await request(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: otherToken })).status, 403);

    // 5 & 8: Simultaneous Mark as Received requests — only one succeeds, seller credited once
    const [r1, r2] = await Promise.all([
      request(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: buyerToken }),
      request(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: buyerToken })
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    // Repeat call also rejected
    const r3 = await request(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: buyerToken });
    assert.equal(r3.status, 409);

    // 6 & 7: Buyer locked -100, seller available +100
    const bAfter = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet;
    const sAfter = (await request('/api/wallet/balance', { token: sellerToken })).body.wallet;
    assert.equal(bAfter.lockedBalance, bBefore.lockedBalance);
    assert.equal(sAfter.availableBalance, sBefore.availableBalance + 100);
  });

  it('10. accepted-offer JPVM purchase locks negotiated price and settles seller on Mark as Received', async () => {
    const pid = await createProduct('Signal Processing', 150, 1);
    const sub = await request('/api/offers', { method: 'POST', token: buyerToken, body: { product_id: pid, offered_price: 90 } });
    assert.equal(sub.status, 201);
    const offerId = sub.body.offer_id;

    assert.equal((await request(`/api/offers/${offerId}/accept`, { method: 'PATCH', token: sellerToken })).status, 200);

    const sBefore = (await request('/api/wallet/balance', { token: sellerToken })).body.wallet.availableBalance;
    const bBefore = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet.availableBalance;

    const ord = await request('/api/checkout/place-offer-order', {
      method: 'POST',
      token: buyerToken,
      body: { offerId, paymentMethod: 'TOKENS', idempotencyKey: `jpvm_offer_${suffix}` }
    });
    assert.equal(ord.status, 201);
    assert.equal(ord.body.totalAmount, 90);

    const bMid = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet;
    assert.equal(bMid.availableBalance, bBefore - 90);
    assert.equal(bMid.lockedBalance, 90);
    assert.equal((await request('/api/wallet/balance', { token: sellerToken })).body.wallet.availableBalance, sBefore);

    const recv = await request(`/api/orders/${ord.body.orderId}/mark-received`, { method: 'POST', token: buyerToken });
    assert.equal(recv.status, 200);
    assert.equal((await request('/api/wallet/balance', { token: sellerToken })).body.wallet.availableBalance, sBefore + 90);
    assert.equal((await request('/api/wallet/balance', { token: buyerToken })).body.wallet.lockedBalance, 0);
  });

  it('12a. cancelled JPVM order refunds locked tokens to buyer available balance and restores stock', async () => {
    const pid = await createProduct('Microcontrollers Kit', 60, 1);
    const bBefore = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet.availableBalance;

    await request('/api/cart/items', { method: 'POST', token: buyerToken, body: { productId: pid, quantity: 1 } });
    const ord = await request('/api/checkout/place-order', {
      method: 'POST',
      token: buyerToken,
      body: { paymentMethod: 'TOKENS', idempotencyKey: `jpvm_cancel_${suffix}` }
    });
    assert.equal(ord.status, 201);

    const cancel = await request(`/api/orders/${ord.body.orderId}/cancel`, { method: 'POST', token: buyerToken });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.order.order_status, 'REFUNDED');

    const bAfter = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet;
    assert.equal(bAfter.availableBalance, bBefore);
    assert.equal(bAfter.lockedBalance, 0);

    // Stock restored
    const prod = await request(`/api/products/${pid}`);
    assert.equal(prod.body.product_status, 'AVAILABLE');
    assert.equal(prod.body.stock, 1);
  });

  it('12b. disputed JPVM order blocks Mark as Received until admin resolves dispute (REFUND)', async () => {
    const pid = await createProduct('Digital Logic Book', 50, 1);
    const bBefore = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet.availableBalance;

    await request('/api/cart/items', { method: 'POST', token: buyerToken, body: { productId: pid, quantity: 1 } });
    const ord = await request('/api/checkout/place-order', {
      method: 'POST',
      token: buyerToken,
      body: { paymentMethod: 'TOKENS', idempotencyKey: `jpvm_disp_${suffix}` }
    });
    assert.equal(ord.status, 201);
    const orderId = ord.body.orderId;

    const [txRows] = await pool.execute(`SELECT transaction_id FROM jpvm_transactions WHERE order_id = ?`, [orderId]);
    const txId = txRows[0].transaction_id;

    const disp = await request('/api/disputes/create', {
      method: 'POST',
      token: buyerToken,
      body: { transactionId: txId, reason: 'Item not delivered at campus meetup' }
    });
    assert.equal(disp.status, 201);

    // Buyer cannot mark received while disputed
    const blockedRecv = await request(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: buyerToken });
    assert.equal(blockedRecv.status, 409);

    // Admin resolves with REFUND
    const resolved = await request(`/api/admin/disputes/${disp.body.data.dispute_id}/resolve`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'REFUND', resolutionNote: 'Verified non-delivery' }
    });
    assert.equal(resolved.status, 200);

    const bAfter = (await request('/api/wallet/balance', { token: buyerToken })).body.wallet;
    assert.equal(bAfter.availableBalance, bBefore);
    assert.equal(bAfter.lockedBalance, 0);

    // Cannot also settle after refund
    const postRefundRecv = await request(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: buyerToken });
    assert.equal(postRefundRecv.status, 409);
  });
});
