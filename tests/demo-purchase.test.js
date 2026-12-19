const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const { createApp } = require('../backend/app');
const db = require('../backend/config/db');
const { pool } = db;
const jpvmService = require('../backend/modules/payments/jpvmService');

let server;
let baseUrl;
const createdUsns = [];

async function request(urlPath, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

describe('JPVM Demo Token Purchase Mode', () => {
  const suffix = Date.now().toString().slice(-4);
  const userUsn = `01FE24D${suffix}`;
  let userToken = '';
  let originalDemoFlag;

  before(async () => {
    originalDemoFlag = process.env.JPVM_DEMO_PURCHASES_ENABLED;
    process.env.JPVM_DEMO_PURCHASES_ENABLED = 'true';

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    createdUsns.push(userUsn);
    const signup = await request('/api/signup', {
      method: 'POST',
      body: {
        role: 'buyer',
        usn: userUsn,
        email: `demouser${suffix}@kletech.ac.in`,
        name: 'Demo Buyer',
        semester: 4,
        dept: 'CSE',
        dob: '2004-02-15',
        password: 'Password@123'
      }
    });
    assert.equal(signup.status, 201);
    userToken = signup.body.token;
  });

  after(async () => {
    if (originalDemoFlag === undefined) delete process.env.JPVM_DEMO_PURCHASES_ENABLED;
    else process.env.JPVM_DEMO_PURCHASES_ENABLED = originalDemoFlag;

    if (server) await new Promise((resolve) => server.close(resolve));
    if (createdUsns.length) {
      const ph = createdUsns.map(() => '?').join(',');
      await pool.execute(`DELETE FROM transaction_logs WHERE usn IN (${ph}) OR actor_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM jpvm_transactions WHERE sender_usn IN (${ph}) OR receiver_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM jpvm_purchases WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM jpvm_wallets WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM users WHERE usn IN (${ph})`, createdUsns);
    }
    await pool.end();
  });

  it('1-4. completes demo purchase, converts 1:1, updates wallet balance, and records DEMO PURCHASE history', async () => {
    const cfg = await request('/api/jpvm/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.data.demoModeEnabled, true);
    assert.equal(cfg.body.data.tokensPerInr, 1);

    const beforeWallet = await request('/api/wallet/balance', { token: userToken });
    const startBal = Number(beforeWallet.body.availableBalance);

    const idemKey = `demo_ok_${suffix}`;
    const res = await request('/api/jpvm/demo-purchase', {
      method: 'POST',
      token: userToken,
      body: { moneyAmount: 150, idempotencyKey: idemKey }
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.token_amount, 150);
    assert.equal(res.body.data.payment_status, 'VERIFIED');
    assert.equal(res.body.data.paymentType, 'DEMO PURCHASE');
    assert.ok(String(res.body.data.gateway_order_id).startsWith('DEMO_'));

    const afterWallet = await request('/api/wallet/balance', { token: userToken });
    assert.equal(Number(afterWallet.body.availableBalance), startBal + 150);

    const hist = await request('/api/jpvm/history', { token: userToken });
    assert.equal(hist.status, 200);
    const demoRow = hist.body.data.find((p) => p.idempotency_key === idemKey);
    assert.ok(demoRow);
    assert.equal(demoRow.payment_status, 'VERIFIED');
    assert.equal(demoRow.payment_type, 'DEMO PURCHASE');
  });

  it('5. duplicate idempotency key does not credit tokens twice', async () => {
    const beforeWallet = await request('/api/wallet/balance', { token: userToken });
    const startBal = Number(beforeWallet.body.availableBalance);

    const idemKey = `demo_dup_${suffix}`;
    const first = await request('/api/jpvm/demo-purchase', {
      method: 'POST',
      token: userToken,
      body: { moneyAmount: 50, idempotencyKey: idemKey }
    });
    assert.equal(first.status, 201);

    const second = await request('/api/jpvm/demo-purchase', {
      method: 'POST',
      token: userToken,
      body: { moneyAmount: 50, idempotencyKey: idemKey }
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.data.idempotentReplay, true);

    const afterWallet = await request('/api/wallet/balance', { token: userToken });
    assert.equal(Number(afterWallet.body.availableBalance), startBal + 50);
  });

  it('6. rejects invalid purchase amounts', async () => {
    for (const badAmount of [0, -10, 5, 100000, 'abc']) {
      const res = await request('/api/jpvm/demo-purchase', {
        method: 'POST',
        token: userToken,
        body: { moneyAmount: badAmount }
      });
      assert.equal(res.status, 400);
    }
  });

  it('7. rejects unauthenticated demo purchase requests', async () => {
    const res = await request('/api/jpvm/demo-purchase', {
      method: 'POST',
      body: { moneyAmount: 100 }
    });
    assert.equal(res.status, 401);
  });

  it('8. rejects demo purchase when JPVM_DEMO_PURCHASES_ENABLED is false', async () => {
    process.env.JPVM_DEMO_PURCHASES_ENABLED = 'false';
    try {
      const cfg = await request('/api/jpvm/config');
      assert.equal(cfg.body.data.demoModeEnabled, false);

      const res = await request('/api/jpvm/demo-purchase', {
        method: 'POST',
        token: userToken,
        body: { moneyAmount: 100 }
      });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'DEMO_MODE_DISABLED');
    } finally {
      process.env.JPVM_DEMO_PURCHASES_ENABLED = 'true';
    }
  });

  it('9. rolls back purchase record and wallet credit if a DB error occurs mid-transaction', async () => {
    const beforeWallet = await request('/api/wallet/balance', { token: userToken });
    const startBal = Number(beforeWallet.body.availableBalance);
    const failKey = `demo_fail_${suffix}`;

    // Trigger a DB failure after jpvm_purchases + jpvm_wallets update by simulating failure on jpvm_transactions insert
    const origGetConnection = pool.getConnection.bind(pool);
    pool.getConnection = async () => {
      const conn = await origGetConnection();
      const origExecute = conn.execute.bind(conn);
      conn.execute = async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO jpvm_transactions')) {
          throw new Error('Simulated DB failure mid-transaction');
        }
        return origExecute(sql, params);
      };
      return conn;
    };

    try {
      await assert.rejects(
        () => jpvmService.demoTokenPurchase({ usn: userUsn, moneyAmount: 75, idempotencyKey: failKey }),
        /Simulated DB failure mid-transaction/
      );
    } finally {
      pool.getConnection = origGetConnection;
    }

    const afterWallet = await request('/api/wallet/balance', { token: userToken });
    assert.equal(Number(afterWallet.body.availableBalance), startBal);

    const [rows] = await pool.execute(`SELECT * FROM jpvm_purchases WHERE idempotency_key = ?`, [failKey]);
    assert.equal(rows.length, 0);
  });

  it('A & B. grants 50 starter tokens once to unclaimed existing wallet and never double-grants claimed wallet', async () => {
    // Simulate an existing user whose wallet row had starter_grant_claimed = 0 and balance = 0
    await pool.execute(`DELETE FROM jpvm_transactions WHERE receiver_usn = ? AND transaction_type = 'STARTER_GRANT'`, [userUsn]);
    await pool.execute(`UPDATE jpvm_wallets SET available_balance = 0, starter_grant_claimed = 0 WHERE usn = ?`, [userUsn]);

    const first = await request('/api/wallet/balance', { token: userToken });
    assert.equal(first.status, 200);
    assert.equal(Number(first.body.wallet.availableBalance), 50);
    assert.equal(first.body.wallet.starterGrantClaimed, true);

    // Even if user spends all 50 tokens (available_balance = 0), starter_grant_claimed = 1 prevents re-grant
    await pool.execute(`UPDATE jpvm_wallets SET available_balance = 0 WHERE usn = ?`, [userUsn]);
    const second = await request('/api/wallet/balance', { token: userToken });
    assert.equal(second.status, 200);
    assert.equal(Number(second.body.wallet.availableBalance), 0);
  });

  it('C & E. demo purchase of ₹100 credits exactly 100 tokens to req.user.usn only (ignores body.usn)', async () => {
    const before = await request('/api/wallet/balance', { token: userToken });
    const startBal = Number(before.body.wallet.availableBalance);

    const res = await request('/api/jpvm/demo-purchase', {
      method: 'POST',
      token: userToken,
      body: { moneyAmount: 100, usn: '01FE23OTHER99', idempotencyKey: `demo_100_${suffix}` }
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.usn, userUsn);
    assert.equal(res.body.data.token_amount, 100);

    const after = await request('/api/wallet/balance', { token: userToken });
    assert.equal(Number(after.body.wallet.availableBalance), startBal + 100);
  });

  it('F, G & I. available products are purchasable, sold/zero-stock products are blocked, and COD/UPI stay independent of JPVM', async () => {
    const sellerUsn = `01FE24X${suffix}`;
    createdUsns.push(sellerUsn);
    const sRes = await request('/api/signup', {
      method: 'POST',
      body: {
        role: 'buyer',
        usn: sellerUsn,
        email: `demoseller${suffix}@kletech.ac.in`,
        name: 'Demo Seller',
        semester: 6,
        dept: 'CSE',
        dob: '2003-01-10',
        password: 'Password@123'
      }
    });
    assert.equal(sRes.status, 201);
    const sellerToken = sRes.body.token;

    await request('/api/seller/onboard', {
      method: 'POST',
      token: sellerToken,
      body: { upi_id: 'demoseller@okaxis' }
    });

    const fd = new FormData();
    fd.append('title', 'Lab Coat');
    fd.append('category', 'Other');
    fd.append('price', '250');
    fd.append('stock', '1');
    const prodRes = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sellerToken}` },
      body: fd
    });
    const prodJson = await prodRes.json();
    assert.equal(prodRes.status, 201);
    assert.equal(prodJson.status, 'AVAILABLE');
    assert.equal(prodJson.isPurchasable, true);

    // Add to cart & checkout with COD (must not create jpvm_transactions)
    const addCart = await request('/api/cart/items', {
      method: 'POST',
      token: userToken,
      body: { productId: prodJson.product_id, quantity: 1 }
    });
    assert.equal(addCart.status, 200);

    const codOrder = await request('/api/checkout/place-order', {
      method: 'POST',
      token: userToken,
      body: { paymentMethod: 'COD', idempotencyKey: `cod_indep_${suffix}` }
    });
    assert.equal(codOrder.status, 201);
    assert.equal(codOrder.body.orderStatus, 'HANDOVER_PENDING');

    const [jpvmRows] = await pool.execute(`SELECT * FROM jpvm_transactions WHERE order_id = ?`, [codOrder.body.orderId]);
    assert.equal(jpvmRows.length, 0);

    // Product now has stock 0 / SOLD -> cannot be added to cart
    const soldAdd = await request('/api/cart/items', {
      method: 'POST',
      token: userToken,
      body: { productId: prodJson.product_id, quantity: 1 }
    });
    assert.equal(soldAdd.status, 409);

    // Cleanup order records for this subtest
    await pool.execute(`DELETE FROM order_items WHERE order_id = ?`, [codOrder.body.orderId]);
    await pool.execute(`DELETE FROM payment_records WHERE order_id = ?`, [codOrder.body.orderId]);
    await pool.execute(`DELETE FROM orders WHERE order_id = ?`, [codOrder.body.orderId]);
    await pool.execute(`DELETE FROM products WHERE product_id = ?`, [prodJson.product_id]);
    await pool.execute(`DELETE FROM user_payment_details WHERE usn = ?`, [sellerUsn]);
    await pool.execute(`DELETE FROM seller_profiles WHERE usn = ?`, [sellerUsn]);
  });
});
