const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const { createApp } = require('../backend/app');
const { pool } = require('../backend/config/db');
const { migrate } = require('../backend/database/migrate');

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
  'base64'
);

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
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

describe('SwapX New & Rebuilt Features Regression Tests', () => {
  const suffix = Date.now().toString().slice(-4);
  const buyerUsn = `01FE24B${suffix}`;
  const sellerUsn = `01FE24S${suffix}`;
  const otherUsn = `01FE24O${suffix}`;

  let buyerToken = '';
  let sellerToken = '';
  let otherToken = '';
  let adminToken = '';
  let productId = null;
  let offerId = null;
  let tutorId = null;

  before(async () => {
    await migrate();
    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Signup buyer, seller, other
    for (const [usn, name, email] of [
      [buyerUsn, 'Feature Buyer', `fbuyer${suffix}@kletech.ac.in`],
      [sellerUsn, 'Feature Seller', `fseller${suffix}@kletech.ac.in`],
      [otherUsn, 'Feature Other', `fother${suffix}@kletech.ac.in`]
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
          dob: '2003-05-10',
          password: 'Password@123'
        }
      });
      assert.equal(res.status, 201);
      if (usn === buyerUsn) buyerToken = res.body.token;
      if (usn === sellerUsn) sellerToken = res.body.token;
      if (usn === otherUsn) otherToken = res.body.token;
    }

    // Onboard seller
    const onb = await request('/api/seller/onboard', {
      method: 'POST',
      token: sellerToken,
      body: { upi_id: 'featureseller@okaxis', mobile: '9988776655', address: 'Block C' }
    });
    assert.equal(onb.status, 200);
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (createdUsns.length) {
      const ph = createdUsns.map(() => '?').join(',');
      await pool.execute(`DELETE FROM order_items WHERE order_id IN (SELECT order_id FROM orders WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph}))`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM payment_records WHERE buyer_usn IN (${ph}) OR payee_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM jpvm_transactions WHERE sender_usn IN (${ph}) OR receiver_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM jpvm_purchases WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM orders WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM tutor_bookings WHERE student_usn IN (${ph}) OR tutor_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM tutor_listings WHERE tutor_usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM product_offers WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...createdUsns, ...createdUsns]);
      await pool.execute(`DELETE FROM products WHERE seller_usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM jpvm_wallets WHERE usn IN (${ph})`, createdUsns);
      await pool.execute(`DELETE FROM users WHERE usn IN (${ph})`, createdUsns);
    }
    await pool.end();
  });

  it('serves rebuilt frontend assets including favicon.svg and admin.html', async () => {
    for (const p of ['/favicon.svg', '/admin.html', '/css/design-system.css', '/js/market.js']) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
    }
  });

  it('logs in seeded admin@kletech and enforces admin RBAC', async () => {
    const loginRes = await request('/api/login', {
      method: 'POST',
      body: { email: process.env.ADMIN_EMAIL || 'admin@kletech', password: process.env.ADMIN_PASSWORD || 'Admin@123', role: 'admin' }
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.user.isAdmin, true);
    adminToken = loginRes.body.token;

    // Normal user cannot login as admin or access admin routes
    const studentAsAdmin = await request('/api/login', {
      method: 'POST',
      body: { email: `fbuyer${suffix}@kletech.ac.in`, password: 'Password@123', role: 'admin' }
    });
    assert.equal(studentAsAdmin.status, 403);

    const forbidden = await request('/api/admin/students', { token: buyerToken });
    assert.equal(forbidden.status, 403);

    const allowed = await request('/api/admin/students', { token: adminToken });
    assert.equal(allowed.status, 200);
    assert.ok(Array.isArray(allowed.body.data));
  });

  it('enforces 1 Token = 1 INR in JPVM config and idempotent token purchase initiation', async () => {
    const cfg = await request('/api/jpvm/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.data.tokensPerInr, 1);

    const idemKey = `pur_${suffix}_1`;
    const p1 = await request('/api/jpvm/purchase', {
      method: 'POST',
      token: buyerToken,
      body: { moneyAmount: 100, idempotencyKey: idemKey }
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.body.data.token_amount, 100);
    assert.equal(p1.body.data.conversion_rate, 1);

    const p2 = await request('/api/jpvm/purchase', {
      method: 'POST',
      token: buyerToken,
      body: { moneyAmount: 100, idempotencyKey: idemKey }
    });
    assert.equal(p2.status, 201);
    assert.equal(p2.body.data.idempotentReplay, true);

    const bad = await request('/api/jpvm/purchase', {
      method: 'POST',
      token: buyerToken,
      body: { moneyAmount: 1 }
    });
    assert.equal(bad.status, 400);
  });

  it('creates and edits a product listing with ownership check', async () => {
    const fd = new FormData();
    fd.append('title', 'Original Textbook');
    fd.append('category', 'Books');
    fd.append('price', '1000');
    fd.append('stock', '1');
    fd.append('description', 'First edition');
    fd.append('image', new Blob([PNG_1X1], { type: 'image/png' }), 'book.png');

    const created = await request('/api/products', { method: 'POST', token: sellerToken, formData: fd });
    assert.equal(created.status, 201);
    productId = created.body.product_id;

    // Unauthorized edit rejected
    const unauth = await request(`/api/products/${productId}`, {
      method: 'PUT',
      token: buyerToken,
      body: { title: 'Hacked', price: 1 }
    });
    assert.equal(unauth.status, 403);

    // Owner edit succeeds without creating duplicate
    const updFd = new FormData();
    updFd.append('title', 'Edited Textbook');
    updFd.append('price', '1000');
    updFd.append('description', 'Updated condition');
    const updated = await request(`/api/products/${productId}`, {
      method: 'PUT',
      token: sellerToken,
      formData: updFd
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.product.product_id, productId);
    assert.equal(updated.body.product.product_name, 'Edited Textbook');
  });

  it('uses accepted offer price at checkout, prevents misuse by others, and prevents reuse', async () => {
    // Buyer submits ₹800 offer on ₹1,000 product
    const sub = await request('/api/offers', {
      method: 'POST',
      token: buyerToken,
      body: { product_id: productId, offered_price: 800 }
    });
    assert.equal(sub.status, 201);
    offerId = sub.body.offer_id;

    // Seller accepts ₹800
    const acc = await request(`/api/offers/${offerId}/accept`, {
      method: 'PATCH',
      token: sellerToken
    });
    assert.equal(acc.status, 200);

    // Another user cannot checkout buyer's accepted offer
    const hijack = await request(`/api/checkout/offer/${offerId}`, { token: otherToken });
    assert.equal(hijack.status, 403);

    // Buyer sees ₹800 at checkout
    const summary = await request(`/api/checkout/offer/${offerId}`, { token: buyerToken });
    assert.equal(summary.status, 200);
    assert.equal(summary.body.totalAmount, 800);
    assert.equal(summary.body.tokenCost, 800);

    // Checkout using COD at ₹800
    const ord = await request('/api/checkout/place-offer-order', {
      method: 'POST',
      token: buyerToken,
      body: { offerId, paymentMethod: 'COD', idempotencyKey: `offer_ord_${suffix}` }
    });
    assert.equal(ord.status, 201);
    assert.equal(ord.body.totalAmount, 800);
    assert.equal(ord.body.orderStatus, 'HANDOVER_PENDING');

    // Original listed price remains ₹1,000
    const prod = await request(`/api/products/${productId}`);
    assert.equal(Number(prod.body.listed_price), 1000);

    // Cannot reuse completed offer
    const reuse = await request('/api/checkout/place-offer-order', {
      method: 'POST',
      token: buyerToken,
      body: { offerId, paymentMethod: 'COD', idempotencyKey: `offer_ord_reuse_${suffix}` }
    });
    assert.equal(reuse.status, 409);

    // Both buyer & seller see order in My Marketplace Orders
    const buyerOrders = await request('/api/orders', { token: buyerToken });
    assert.equal(buyerOrders.status, 200);
    assert.ok(buyerOrders.body.orders.some((o) => o.order_id === ord.body.orderId && Number(o.total_amount) === 800));

    const sellerOrders = await request('/api/seller/orders', { token: sellerToken });
    assert.equal(sellerOrders.status, 200);
    assert.ok(sellerOrders.body.orders.some((o) => o.order_id === ord.body.orderId && Number(o.total_amount) === 800));
  });

  it('uploads, persists, and removes profile picture while rejecting invalid files', async () => {
    const badFd = new FormData();
    badFd.append('profileImage', new Blob(['not an image'], { type: 'text/plain' }), 'bad.txt');
    const badRes = await request('/api/me/profile-image', { method: 'PUT', token: buyerToken, formData: badFd });
    assert.equal(badRes.status, 400);

    const goodFd = new FormData();
    goodFd.append('profileImage', new Blob([PNG_1X1], { type: 'image/png' }), 'avatar.png');
    const upRes = await request('/api/me/profile-image', { method: 'PUT', token: buyerToken, formData: goodFd });
    assert.equal(upRes.status, 200);
    assert.ok(upRes.body.profileImage.startsWith('/uploads/profiles/'));

    const meRes = await request('/api/me', { token: buyerToken });
    assert.equal(meRes.body.user.profileImage, upRes.body.profileImage);

    const delRes = await request('/api/me/profile-image', { method: 'DELETE', token: buyerToken });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.profileImage, null);
  });

  it('filters tutor slots by weekday for the selected date', async () => {
    const tutRes = await request('/api/tutors/listings', {
      method: 'POST',
      token: sellerToken,
      body: {
        subjects: ['Algorithms'],
        bio: 'Experienced tutor for algorithms and data structures.',
        preferred_location: 'Library',
        tokens_per_session: 15,
        availability: [
          { day_of_week: 'Monday', time_slot: '16:00 - 17:00' },
          { day_of_week: 'Wednesday', time_slot: '18:00 - 19:00' }
        ]
      }
    });
    assert.equal(tutRes.status, 201);
    tutorId = tutRes.body.listing.tutor_id;

    // 2026-12-21 is a Monday
    const monSlots = await request(`/api/tutors/${tutorId}/slots?date=2026-12-21`);
    assert.equal(monSlots.status, 200);
    assert.equal(monSlots.body.slots.length, 1);
    assert.equal(monSlots.body.slots[0].day_of_week, 'Monday');

    // 2026-12-22 is a Tuesday -> 0 slots
    const tueSlots = await request(`/api/tutors/${tutorId}/slots?date=2026-12-22`);
    assert.equal(tueSlots.status, 200);
    assert.equal(tueSlots.body.slots.length, 0);
  });

  it('completes full Student -> Become a Tutor -> Tutor Hub Edit Availability -> Student Browse & Book -> Double-Booking Prevention flow', async () => {
    // 1. Fresh student (otherToken) registers as a tutor via POST /api/tutors/listings
    const reg = await request('/api/tutors/listings', {
      method: 'POST',
      token: otherToken,
      body: {
        subjects: 'Operating Systems, Computer Networks',
        bio: 'Final year CSE student offering structured exam prep.',
        experience: '1 year peer tutoring',
        preferred_location: 'Main Library 3rd Floor',
        session_duration_minutes: 45,
        tokens_per_session: 20,
        availability: [
          { day_of_week: 'Monday', time_slot: '15:00 - 15:45' },
          { day_of_week: 'Monday', time_slot: '17:00 - 17:45' }
        ]
      }
    });
    assert.equal(reg.status, 201);
    const newTutorId = reg.body.listing.tutor_id;

    // 2. Verify /api/me reflects isTutor = true without re-login
    const me = await request('/api/me', { token: otherToken });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.isTutor, true);

    // 3. Tutor Hub dashboard shows profile & availability
    const dashBefore = await request('/api/tutor/dashboard', { token: otherToken });
    assert.equal(dashBefore.status, 200);
    assert.equal(dashBefore.body.tutor.availability.length, 2);

    // 4. Tutor edits profile & weekly availability via PUT /api/tutor/profile
    const upd = await request('/api/tutor/profile', {
      method: 'PUT',
      token: otherToken,
      body: {
        subjects: 'Operating Systems, Computer Networks, DBMS',
        bio: 'Updated bio: practical exam and lab preparation.',
        experience: '2 years',
        preferred_location: 'CSE Seminar Hall',
        session_duration_minutes: 60,
        tokens_per_session: 25,
        availability: [
          { day_of_week: 'Tuesday', time_slot: '16:00 - 17:00' },
          { day_of_week: 'Tuesday', time_slot: '18:00 - 19:00' }
        ]
      }
    });
    assert.equal(upd.status, 200);

    // 5. Student browses tutor & checks weekday-filtered slots (2026-12-22 is Tuesday)
    const browse = await request(`/api/tutors/${newTutorId}`);
    assert.equal(browse.status, 200);
    assert.equal(browse.body.tutor.tokens_per_session, 25);
    assert.equal(browse.body.tutor.session_duration_minutes, 60);

    const tueSlots = await request(`/api/tutors/${newTutorId}/slots?date=2026-12-22`);
    assert.equal(tueSlots.status, 200);
    assert.equal(tueSlots.body.slots.length, 2);
    const chosenSlotId = tueSlots.body.slots[0].id;

    // 6. Student (buyerToken) books a Tuesday session
    const book = await request('/api/tutor-bookings', {
      method: 'POST',
      token: buyerToken,
      body: {
        tutorId: newTutorId,
        availabilityId: chosenSlotId,
        subject: 'DBMS',
        sessionDate: '2026-12-22',
        idempotencyKey: `tut_flow_${suffix}`
      }
    });
    assert.equal(book.status, 201);

    // 7. Double-booking the same slot on the same date is prevented (409)
    const doubleBook = await request('/api/tutor-bookings', {
      method: 'POST',
      token: sellerToken,
      body: {
        tutorId: newTutorId,
        availabilityId: chosenSlotId,
        subject: 'DBMS',
        sessionDate: '2026-12-22',
        idempotencyKey: `tut_flow_dup_${suffix}`
      }
    });
    assert.equal(doubleBook.status, 409);
  });
});
