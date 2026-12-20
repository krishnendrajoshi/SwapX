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
const BUYER_USN = `01FE26B${suffix.slice(0, 4)}`.slice(0, 11);
const SELLER_USN = `01FE26S${suffix.slice(0, 4)}`.slice(0, 11);
const BUYER_EMAIL = `buyer_${suffix}@kletech.ac.in`;
const SELLER_EMAIL = `seller_${suffix}@kletech.ac.in`;

let buyerToken;
let sellerToken;
let productId;
let offerProductId;
let tutorId1;
let tutorId2;
let availId1;
let orderId;
let upiOrderId;
let upiPaymentId;

async function req(p, { method = 'GET', token = null, body = null } = {}) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== null) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${p}`, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

describe('SwapX Unified End-to-End Integration Tests', () => {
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
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Clean up test records in reverse dependency order
    const testUsns = [BUYER_USN, SELLER_USN];
    const ph = testUsns.map(() => '?').join(',');
    await pool.execute(`DELETE FROM transaction_logs WHERE usn IN (${ph}) OR actor_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM product_messages WHERE sender_usn IN (${ph}) OR receiver_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM payment_records WHERE buyer_usn IN (${ph}) OR payee_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM jpvm_transactions WHERE sender_usn IN (${ph}) OR receiver_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM jpvm_purchases WHERE usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM tutor_bookings WHERE student_usn IN (${ph}) OR tutor_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM tutor_notes WHERE tutor_usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM tutor_listings WHERE tutor_usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM orders WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM cart_items WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM product_offers WHERE buyer_usn IN (${ph}) OR seller_usn IN (${ph})`, [...testUsns, ...testUsns]);
    await pool.execute(`DELETE FROM file_uploads WHERE owner_usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM products WHERE seller_usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM jpvm_wallets WHERE usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM user_payment_details WHERE usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM seller_profiles WHERE usn IN (${ph})`, testUsns);
    await pool.execute(`DELETE FROM users WHERE usn IN (${ph})`, testUsns);
    await pool.end();
  });

  describe('1. Frontend Serving', () => {
    it('serves index.html, login.html, and market.html', async () => {
      const r1 = await req('/');
      assert.equal(r1.status, 200);
      assert.match(r1.data, /SwapX/);

      const r2 = await req('/login.html');
      assert.equal(r2.status, 200);
      assert.match(r2.data, /emailInput|loginEmail/);

      const r3 = await req('/market.html');
      assert.equal(r3.status, 200);
      assert.match(r3.data, /Marketplace/);
    });
  });

  describe('2. Authentication & Starter Grant', () => {
    it('rejects non-kletech email registration', async () => {
      const r = await req('/api/signup', {
        method: 'POST',
        body: {
          role: 'buyer',
          email: 'bad@gmail.com',
          name: 'Bad User',
          usn: BUYER_USN,
          semester: 4,
          dept: 'CSE',
          dob: '2005-01-01',
          password: 'password123'
        }
      });
      assert.equal(r.status, 400);
    });

    it('registers buyer and grants 50 starter tokens once', async () => {
      const r = await req('/api/signup', {
        method: 'POST',
        body: {
          role: 'buyer',
          email: BUYER_EMAIL,
          name: 'Test Buyer',
          usn: BUYER_USN,
          semester: 4,
          dept: 'CSE',
          dob: '2005-02-10',
          password: 'password123'
        }
      });
      assert.equal(r.status, 201);
      assert.ok(r.data.token);
      assert.equal(r.data.user.usn, BUYER_USN);
      buyerToken = r.data.token;

      const w = await req('/api/wallet', { token: buyerToken });
      assert.equal(w.status, 200);
      assert.equal(w.data.wallet.balance, 50);
    });

    it('rejects duplicate USN and duplicate email', async () => {
      const dupUsn = await req('/api/signup', {
        method: 'POST',
        body: {
          role: 'buyer',
          email: `other_${suffix}@kletech.ac.in`,
          name: 'Dup USN',
          usn: BUYER_USN,
          semester: 4,
          dept: 'CSE',
          dob: '2005-02-10',
          password: 'password123'
        }
      });
      assert.equal(dupUsn.status, 409);

      const dupEmail = await req('/api/signup', {
        method: 'POST',
        body: {
          role: 'buyer',
          email: BUYER_EMAIL,
          name: 'Dup Email',
          usn: `01FE26X${suffix.slice(0, 4)}`.slice(0, 11),
          semester: 4,
          dept: 'CSE',
          dob: '2005-02-10',
          password: 'password123'
        }
      });
      assert.equal(dupEmail.status, 409);
    });

    it('logs in with valid email & password and rejects wrong password', async () => {
      const bad = await req('/api/login', {
        method: 'POST',
        body: { email: BUYER_EMAIL, password: 'wrongpassword' }
      });
      assert.equal(bad.status, 401);

      const ok = await req('/api/login', {
        method: 'POST',
        body: { email: BUYER_EMAIL, password: 'password123', role: 'buyer' }
      });
      assert.equal(ok.status, 200);
      assert.ok(ok.data.token);
      assert.equal(ok.data.user.email, BUYER_EMAIL);
    });

    it('protects /api/me and rejects invalid token', async () => {
      const noTok = await req('/api/me');
      assert.equal(noTok.status, 401);

      const badTok = await req('/api/me', { token: 'invalid.jwt.token' });
      assert.equal(badTok.status, 401);

      const ok = await req('/api/me', { token: buyerToken });
      assert.equal(ok.status, 200);
      assert.equal(ok.data.user.usn, BUYER_USN);
    });
  });

  describe('3. Seller Onboarding & Products & Offers', () => {
    it('prevents buyer without seller onboarding from creating a product', async () => {
      const r = await req('/api/products', {
        method: 'POST',
        token: buyerToken,
        body: { title: 'Unauthorized Item', price: 100, stock: 1, category: 'Books', description: 'Test' }
      });
      assert.equal(r.status, 403);
    });

    it('registers second user and completes seller onboarding', async () => {
      const reg = await req('/api/signup', {
        method: 'POST',
        body: {
          role: 'buyer',
          email: SELLER_EMAIL,
          name: 'Test Seller',
          usn: SELLER_USN,
          semester: 6,
          dept: 'ECE',
          dob: '2004-05-15',
          password: 'password123'
        }
      });
      assert.equal(reg.status, 201);
      sellerToken = reg.data.token;

      const onb = await req('/api/seller/onboard', {
        method: 'POST',
        token: sellerToken,
        body: { upi_id: 'testseller@okicici', mobile: '9876543210', address: 'Hostel Block B' }
      });
      assert.equal(onb.status, 200);
      assert.equal(onb.data.profile.upi_id, 'testseller@okicici');
    });

    it('creates, lists, views, and updates seller products with ownership enforcement', async () => {
      const fd = new FormData();
      fd.append('title', 'Engineering Drafter');
      fd.append('price', '25');
      fd.append('stock', '2');
      fd.append('category', 'Tools');
      fd.append('description', 'Good condition mini drafter');
      // 1x1 PNG
      const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      fd.append('image', new Blob([pngBytes], { type: 'image/png' }), 'drafter.png');

      const createRes = await req('/api/products', { method: 'POST', token: sellerToken, body: fd });
      assert.equal(createRes.status, 201);
      productId = createRes.data.id;
      assert.ok(productId > 0);
      assert.equal(createRes.data.seller_usn, SELLER_USN);
      assert.match(createRes.data.image_url, /^\/uploads\/images\//);

      const listRes = await req('/api/products');
      assert.equal(listRes.status, 200);
      assert.ok(listRes.data.products.some((p) => p.id === productId));

      const detailRes = await req(`/api/products/${productId}`);
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.data.product.title, 'Engineering Drafter');

      // Buyer cannot update seller's product even if buyer onboards as seller
      await req('/api/seller/onboard', {
        method: 'POST',
        token: buyerToken,
        body: { upi_id: 'buyer@okaxis' }
      });
      const hijack = await req(`/api/products/${productId}`, {
        method: 'PUT',
        token: buyerToken,
        body: { title: 'Hijacked' }
      });
      assert.equal(hijack.status, 403);

      const ownUpdate = await req(`/api/products/${productId}`, {
        method: 'PUT',
        token: sellerToken,
        body: { price: 20 }
      });
      assert.equal(ownUpdate.status, 200);
      assert.equal(ownUpdate.data.price, 20);
    });

    it('supports offer submission, counter-offer, and accept', async () => {
      const create2 = await req('/api/products', {
        method: 'POST',
        token: sellerToken,
        body: { title: 'DBMS Textbook', price: 300, stock: 1, category: 'Books', description: 'Navathe' }
      });
      assert.equal(create2.status, 201);
      offerProductId = create2.data.id;

      const offer = await req('/api/offers', {
        method: 'POST',
        token: buyerToken,
        body: { product_id: offerProductId, offered_price: 220 }
      });
      assert.equal(offer.status, 201);
      const offerId = offer.data.offer_id;

      const counter = await req(`/api/offers/${offerId}/counter`, {
        method: 'PATCH',
        token: sellerToken,
        body: { counter_price: 250 }
      });
      assert.equal(counter.status, 200);

      const accept = await req(`/api/offers/${offerId}/accept`, {
        method: 'PATCH',
        token: buyerToken
      });
      assert.equal(accept.status, 200);
      assert.equal(accept.data.locked_price, 250);
    });
  });

  describe('4. Cart, Checkout, UPI QR, Orders & Campus Handover', () => {
    it('adds to cart, checks out with TOKENS, and completes campus handover with trust score update', async () => {
      const add = await req('/api/cart/items', {
        method: 'POST',
        token: buyerToken,
        body: { productId, quantity: 1 }
      });
      assert.equal(add.status, 200);
      assert.equal(add.data.itemCount, 1);

      const co = await req('/api/checkout', { token: buyerToken });
      assert.equal(co.status, 200);
      assert.equal(co.data.tokenBalance, 50);
      assert.equal(co.data.tokenCost, 20);
      assert.match(co.data.qrDataUrl, /^data:image\/png;base64,/);

      const place = await req('/api/checkout/place-order', {
        method: 'POST',
        token: buyerToken,
        body: { paymentMethod: 'TOKENS', idempotencyKey: `ord_tok_${suffix}` }
      });
      assert.equal(place.status, 201);
      assert.equal(place.data.paymentStatus, 'VERIFIED');
      orderId = place.data.orderId;

      // Buyer available balance should now be 30, locked balance 20; seller available balance still 50
      const wBuyer = await req('/api/wallet', { token: buyerToken });
      assert.equal(wBuyer.data.wallet.balance, 30);
      assert.equal(wBuyer.data.wallet.lockedBalance, 20);
      const wSellerBefore = await req('/api/wallet', { token: sellerToken });
      assert.equal(wSellerBefore.data.wallet.balance, 50);

      // Seller cannot mark received on behalf of buyer
      const sellerTry = await req(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: sellerToken });
      assert.equal(sellerTry.status, 403);

      // Buyer alone marks received -> settles tokens to seller and completes order
      const h1 = await req(`/api/orders/${orderId}/mark-received`, { method: 'POST', token: buyerToken });
      assert.equal(h1.status, 200);
      assert.equal(h1.data.order.order_status, 'COMPLETED');

      const wBuyerAfter = await req('/api/wallet', { token: buyerToken });
      assert.equal(wBuyerAfter.data.wallet.lockedBalance, 0);
      const wSellerAfter = await req('/api/wallet', { token: sellerToken });
      assert.equal(wSellerAfter.data.wallet.balance, 70);

      const meBuyer = await req('/api/me', { token: buyerToken });
      assert.equal(meBuyer.data.user.trustScore, 10);
    });

    it('keeps UPI payments pending until seller verifies, and prevents buyer self-confirmation', async () => {
      await req('/api/cart/items', {
        method: 'POST',
        token: buyerToken,
        body: { productId, quantity: 1 }
      });
      const placeUpi = await req('/api/checkout/place-order', {
        method: 'POST',
        token: buyerToken,
        body: { paymentMethod: 'UPI', upiRef: 'UTR123456', idempotencyKey: `ord_upi_${suffix}` }
      });
      assert.equal(placeUpi.status, 201);
      assert.equal(placeUpi.data.paymentStatus, 'VERIFICATION_PENDING');
      upiOrderId = placeUpi.data.orderId;

      const qrRes = await req('/api/payment/upi/generate-qr', {
        method: 'POST',
        token: buyerToken,
        body: { orderId: upiOrderId }
      });
      assert.equal(qrRes.status, 200);
      assert.match(qrRes.data.data.qrDataUrl, /^data:image\/png;base64,/);
      upiPaymentId = qrRes.data.data.paymentId;

      // Buyer cannot confirm own UPI payment
      const buyerConfirm = await req(`/api/payment/upi/${upiPaymentId}/confirm`, {
        method: 'POST',
        token: buyerToken
      });
      assert.equal(buyerConfirm.status, 403);

      // Buyer cannot confirm handover before payment is verified
      const prematureHandover = await req(`/api/orders/${upiOrderId}/confirm-handover`, {
        method: 'POST',
        token: buyerToken
      });
      assert.equal(prematureHandover.status, 409);

      // Seller verifies payment
      const sellerVerify = await req(`/api/seller/orders/${upiOrderId}/verify-payment`, {
        method: 'POST',
        token: sellerToken
      });
      assert.equal(sellerVerify.status, 200);
      assert.equal(sellerVerify.data.order.payment_status, 'VERIFIED');
    });
  });

  describe('5. Tutoring Multiple Listings & Double-Booking Prevention', () => {
    it('allows multiple tutor listings under one USN, books slot, prevents double booking, and transfers tokens on completion', async () => {
      const l1 = await req('/api/tutors/listings', {
        method: 'POST',
        token: sellerToken,
        body: {
          subjects: ['Data Structures', 'Algorithms'],
          bio: 'Experienced DSA mentor for 2nd year students.',
          preferred_location: 'Library Study Room 1',
          tokens_per_session: 15,
          availability: [{ day_of_week: 'Monday', time_slot: '4:00 PM - 5:00 PM' }]
        }
      });
      assert.equal(l1.status, 201);
      tutorId1 = l1.data.listing.id;

      const l2 = await req('/api/tutors/listings', {
        method: 'POST',
        token: sellerToken,
        body: {
          subjects: ['DBMS'],
          bio: 'SQL and normalization practical sessions.',
          preferred_location: 'CS Block Lab 2',
          tokens_per_session: 20,
          availability: [{ day_of_week: 'Tuesday', time_slot: '5:00 PM - 6:00 PM' }]
        }
      });
      assert.equal(l2.status, 201);
      tutorId2 = l2.data.listing.id;
      assert.notEqual(tutorId1, tutorId2);

      const detail = await req(`/api/tutors/${tutorId1}`);
      assert.equal(detail.status, 200);
      availId1 = detail.data.tutor.availability[0].id;

      const book = await req('/api/tutor-bookings', {
        method: 'POST',
        token: buyerToken,
        body: {
          tutorId: tutorId1,
          availabilityId: availId1,
          subject: 'Data Structures',
          sessionDate: '2026-12-21',
          idempotencyKey: `tb_${suffix}_1`
        }
      });
      assert.equal(book.status, 201);
      const bookingId = book.data.booking.booking_id;

      // Double booking same slot + date must fail with 409
      const dbl = await req('/api/tutor-bookings', {
        method: 'POST',
        token: buyerToken,
        body: {
          tutorId: tutorId1,
          availabilityId: availId1,
          subject: 'Data Structures',
          sessionDate: '2026-12-21',
          idempotencyKey: `tb_${suffix}_2`
        }
      });
      assert.equal(dbl.status, 409);

      // Accept and complete booking
      const acc = await req(`/api/tutor-bookings/${bookingId}/accept`, { method: 'POST', token: sellerToken });
      assert.equal(acc.status, 200);

      const comp = await req(`/api/tutor-bookings/${bookingId}/complete`, { method: 'POST', token: sellerToken });
      assert.equal(comp.status, 200);

      // Seller started with 50 + 20 (from token order) + 15 (from completed tutoring) = 85
      const wSeller = await req('/api/wallet', { token: sellerToken });
      assert.equal(wSeller.data.wallet.balance, 85);
    });
  });

  describe('6. JPVM Transfer, Idempotency & Admin RBAC', () => {
    it('transfers tokens atomically, rejects insufficient balance, and blocks non-admin access', async () => {
      const txKey = `xfer_${suffix}`;
      const xfer = await req('/api/jpvm/transfer', {
        method: 'POST',
        token: buyerToken,
        body: { receiverUsn: SELLER_USN, tokenAmount: 5, idempotencyKey: txKey }
      });
      assert.equal(xfer.status, 200);
      assert.equal(xfer.data.data.idempotentReplay, false);

      // Replay with same idempotencyKey does not double-debit
      const replay = await req('/api/jpvm/transfer', {
        method: 'POST',
        token: buyerToken,
        body: { receiverUsn: SELLER_USN, tokenAmount: 5, idempotencyKey: txKey }
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.data.data.idempotentReplay, true);

      // Insufficient balance rejected
      const tooMuch = await req('/api/jpvm/transfer', {
        method: 'POST',
        token: buyerToken,
        body: { receiverUsn: SELLER_USN, tokenAmount: 99999 }
      });
      assert.equal(tooMuch.status, 400);

      // Non-admin blocked from /api/admin/wallets
      const adminBlock = await req('/api/admin/wallets', { token: buyerToken });
      assert.equal(adminBlock.status, 403);
    });
  });
});
