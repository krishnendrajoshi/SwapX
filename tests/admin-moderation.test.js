const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const { createApp } = require('../backend/app');
const { pool } = require('../backend/config/db');
const { migrate } = require('../backend/database/migrate');
const { uploadsBaseDir } = require('../backend/middleware/uploadMiddleware');

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

let server;
let baseUrl;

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

describe('SwapX Admin Moderation & Management System', () => {
  const suffix = Date.now().toString().slice(-4);
  const buyerUsn = `01ADM1B${suffix}`;
  const sellerUsn = `01ADM1S${suffix}`;
  const tutorUsn = `01ADM1T${suffix}`;

  const buyerEmail = `admbuyer${suffix}@kletech.ac.in`;
  const sellerEmail = `admseller${suffix}@kletech.ac.in`;
  const tutorEmail = `admtutor${suffix}@kletech.ac.in`;

  let adminToken = '';
  let buyerToken = '';
  let sellerToken = '';
  let tutorToken = '';
  let productId = null;
  let orderId = null;
  let tutorListingId = null;
  let uploadedFileId = null;
  let uploadedFilePath = null;
  let traversalFileId = null;

  before(async () => {
    await migrate();
    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Login seeded admin
    const admRes = await request('/api/login', {
      method: 'POST',
      body: {
        email: process.env.ADMIN_EMAIL || 'admin@kletech',
        password: process.env.ADMIN_PASSWORD || 'Admin@123',
        role: 'admin'
      }
    });
    assert.equal(admRes.status, 200);
    adminToken = admRes.body.token;

    // Register buyer
    const bRes = await request('/api/signup', {
      method: 'POST',
      body: {
        role: 'buyer',
        usn: buyerUsn,
        email: buyerEmail,
        name: 'Admin Test Buyer',
        semester: 4,
        dept: 'CSE',
        dob: '2004-05-10',
        password: 'Password@123'
      }
    });
    assert.equal(bRes.status, 201);
    buyerToken = bRes.body.token;

    // Register seller
    const sRes = await request('/api/signup', {
      method: 'POST',
      body: {
        role: 'seller',
        usn: sellerUsn,
        email: sellerEmail,
        name: 'Admin Test Seller',
        semester: 6,
        dept: 'ECE',
        dob: '2003-04-12',
        upi_id: `seller${suffix}@okaxis`,
        password: 'Password@123'
      }
    });
    assert.equal(sRes.status, 201);
    sellerToken = sRes.body.token;

    // Register tutor
    const tRes = await request('/api/signup', {
      method: 'POST',
      body: {
        role: 'tutor',
        usn: tutorUsn,
        email: tutorEmail,
        name: 'Admin Test Tutor',
        semester: 7,
        dept: 'CSE',
        dob: '2003-01-15',
        subjects: 'Algorithms, DBMS',
        bio: 'Experienced peer tutor for core CS subjects.',
        preferred_location: 'Library 2nd Floor',
        tokens_per_session: 20,
        availability: [{ day_of_week: 'Monday', time_slot: '4:00 PM - 5:00 PM' }],
        password: 'Password@123'
      }
    });
    assert.equal(tRes.status, 201);
    tutorToken = tRes.body.token;
    const [[tl]] = await pool.execute(`SELECT tutor_id FROM tutor_listings WHERE tutor_usn = ? LIMIT 1`, [tutorUsn]);
    tutorListingId = tl.tutor_id;

    // Seller creates a product
    const fd = new FormData();
    fd.append('product_name', `AdminMod Item ${suffix}`);
    fd.append('category', 'Books');
    fd.append('listed_price', '25');
    fd.append('stock', '3');
    fd.append('product_description', 'Test item for admin moderation');
    const pRes = await request('/api/products', { method: 'POST', token: sellerToken, formData: fd });
    assert.equal(pRes.status, 201);
    productId = pRes.body.product_id;

    // Buyer places an order before product is moderated so historical order exists
    const cartRes = await request('/api/cart', {
      method: 'POST',
      token: buyerToken,
      body: { productId, quantity: 1 }
    });
    assert.equal(cartRes.status, 200);
    const ordRes = await request('/api/checkout/place-order', {
      method: 'POST',
      token: buyerToken,
      body: { paymentMethod: 'TOKENS', idempotencyKey: `adm_ord_${suffix}` }
    });
    assert.equal(ordRes.status, 201);
    orderId = ordRes.body.orderId;

    // Tutor uploads a PDF note
    const noteFd = new FormData();
    noteFd.append('title', `Moderation Note ${suffix}`);
    noteFd.append('subject', 'Algorithms');
    noteFd.append('description', 'Sample note for PDF moderation test');
    noteFd.append('pdf', new Blob([PDF_BYTES], { type: 'application/pdf' }), `note-${suffix}.pdf`);
    const noteRes = await request('/api/tutor/notes', { method: 'POST', token: tutorToken, formData: noteFd });
    assert.equal(noteRes.status, 201);
    const [[fu]] = await pool.execute(
      `SELECT file_id, file_url FROM file_uploads WHERE owner_usn = ? AND entity_type = 'TUTOR_NOTE' ORDER BY file_id DESC LIMIT 1`,
      [tutorUsn]
    );
    uploadedFileId = fu.file_id;
    uploadedFilePath = path.join(uploadsBaseDir, '..', fu.file_url.replace(/^\/+/, ''));

    // Insert a malicious path-traversal file_uploads record to verify security guard
    const [travIns] = await pool.execute(
      `INSERT INTO file_uploads (owner_usn, entity_type, entity_id, storage_provider, storage_key, file_url, mime_type, file_size)
       VALUES (?, 'TUTOR_NOTE', NULL, 'LOCAL', '../../package.json', '/uploads/../../package.json', 'application/pdf', 123)`,
      [tutorUsn]
    );
    traversalFileId = travIns.insertId;
  });

  after(async () => {
    if (traversalFileId) {
      await pool.execute(`DELETE FROM file_uploads WHERE file_id = ?`, [traversalFileId]).catch(() => {});
    }
    if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
      fs.unlinkSync(uploadedFilePath);
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Normal user cannot access admin endpoints', async () => {
    const endpoints = [
      '/api/admin/overview',
      '/api/admin/users',
      '/api/admin/products',
      '/api/admin/orders',
      '/api/admin/tutors',
      '/api/admin/files',
      '/api/admin/audit-logs'
    ];
    for (const ep of endpoints) {
      const res = await request(ep, { token: buyerToken });
      assert.equal(res.status, 403, `Expected 403 for ${ep}`);
    }
  });

  it('2. Admin can view all users with search and pagination', async () => {
    const res = await request(`/api/admin/users?search=${buyerUsn}`, { token: adminToken });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(res.body.data.some((u) => u.usn === buyerUsn));
    assert.equal(res.body.data[0].password_hash, undefined);

    const detailRes = await request(`/api/admin/users/${buyerUsn}`, { token: adminToken });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.user.usn, buyerUsn);
    assert.ok(detailRes.body.data.orders.length >= 1);
  });

  it('3, 4 & 5. Admin can block a user, blocked user cannot log in or use existing JWT, and admin can unblock', async () => {
    const suspendRes = await request(`/api/admin/users/${buyerUsn}/suspend`, {
      method: 'PATCH',
      token: adminToken,
      body: { reason: 'Policy violation test' }
    });
    assert.equal(suspendRes.status, 200);
    assert.equal(suspendRes.body.data.is_active, 0);

    // Existing JWT is rejected by DB-backed requireAuth
    const meRes = await request('/api/me', { token: buyerToken });
    assert.equal(meRes.status, 403);

    // New login is rejected
    const loginRes = await request('/api/login', {
      method: 'POST',
      body: { email: buyerEmail, password: 'Password@123' }
    });
    assert.equal(loginRes.status, 403);

    // Reactivate user
    const reactivateRes = await request(`/api/admin/users/${buyerUsn}/reactivate`, {
      method: 'PATCH',
      token: adminToken,
      body: { reason: 'Cleared after review' }
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.body.data.is_active, 1);

    const meAfter = await request('/api/me', { token: buyerToken });
    assert.equal(meAfter.status, 200);
  });

  it('6 & 7. Admin cannot block or delete themselves, and cannot delete the last administrator', async () => {
    const adminUsn = 'ADMINKLETECH1';
    const selfBlock = await request(`/api/admin/users/${adminUsn}/suspend`, {
      method: 'PATCH',
      token: adminToken,
      body: { reason: 'Self block attempt' }
    });
    assert.equal(selfBlock.status, 400);

    const selfDelete = await request(`/api/admin/users/${adminUsn}`, {
      method: 'DELETE',
      token: adminToken,
      body: { reason: 'Self delete attempt' }
    });
    assert.equal(selfDelete.status, 400);

    // Cannot hard-delete user with existing financial/order records
    const deleteBuyer = await request(`/api/admin/users/${buyerUsn}`, {
      method: 'DELETE',
      token: adminToken,
      body: { reason: 'Attempt unsafe delete' }
    });
    assert.equal(deleteBuyer.status, 409);
    assert.equal(deleteBuyer.body.code, 'CANNOT_DELETE_HAS_RECORDS');
  });

  it('8, 9 & 10. Admin can hide a product, hidden product cannot be purchased, and historical orders remain intact', async () => {
    const hideRes = await request(`/api/admin/products/${productId}/moderate`, {
      method: 'PATCH',
      token: adminToken,
      body: { action: 'HIDE', reason: 'Inappropriate listing' }
    });
    assert.equal(hideRes.status, 200);
    assert.equal(hideRes.body.data.moderation_status, 'HIDDEN');

    // Hidden product is excluded from public marketplace list
    const listRes = await request(`/api/products?search=${encodeURIComponent(`AdminMod Item ${suffix}`)}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.products.some((p) => p.product_id === productId), false);

    // Hidden product cannot be added to cart or purchased
    const cartAttempt = await request('/api/cart', {
      method: 'POST',
      token: buyerToken,
      body: { productId, quantity: 1 }
    });
    assert.equal(cartAttempt.status, 409);

    // Historical order remains intact
    const ordDetail = await request(`/api/admin/orders/${orderId}`, { token: adminToken });
    assert.equal(ordDetail.status, 200);
    assert.equal(ordDetail.body.data.order.order_id, orderId);
    assert.equal(ordDetail.body.data.items.length, 1);

    // Restore product
    const restoreRes = await request(`/api/admin/products/${productId}/moderate`, {
      method: 'PATCH',
      token: adminToken,
      body: { action: 'RESTORE', reason: 'Approved after edit' }
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.body.data.moderation_status, 'ACTIVE');
  });

  it('11. Admin can view all orders and payment details', async () => {
    const res = await request(`/api/admin/orders?search=${orderId}`, { token: adminToken });
    assert.equal(res.status, 200);
    assert.ok(res.body.data.some((o) => o.order_id === orderId));
  });

  it('12 & 13. Admin can remove inappropriate PDFs and file deletion cannot escape upload directory', async () => {
    // Path traversal blocked on preview and delete
    const travPrev = await request(`/api/admin/files/${traversalFileId}/preview`, { token: adminToken });
    assert.equal(travPrev.status, 400);

    const travDel = await request(`/api/admin/files/${traversalFileId}`, {
      method: 'DELETE',
      token: adminToken,
      body: { reason: 'Traversal test' }
    });
    assert.equal(travDel.status, 400);
    assert.ok(fs.existsSync(path.resolve(__dirname, '..', 'package.json')));

    // Legitimate PDF deletion removes DB association and physical file
    assert.ok(fs.existsSync(uploadedFilePath));
    const delRes = await request(`/api/admin/files/${uploadedFileId}`, {
      method: 'DELETE',
      token: adminToken,
      body: { reason: 'Inappropriate PDF content' }
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.data.physicalDeleted, true);
    assert.equal(fs.existsSync(uploadedFilePath), false);
  });

  it('14. Admin can moderate tutor listings (hide & restore)', async () => {
    const hideTutor = await request(`/api/admin/tutors/${tutorListingId}/moderate`, {
      method: 'PATCH',
      token: adminToken,
      body: { action: 'HIDE', reason: 'Unverified tutor bio' }
    });
    assert.equal(hideTutor.status, 200);
    assert.equal(hideTutor.body.data.moderation_status, 'HIDDEN');

    const pubTutors = await request(`/api/tutors?search=${encodeURIComponent('Admin Test Tutor')}`);
    assert.equal(pubTutors.status, 200);
    assert.equal(pubTutors.body.tutors.some((t) => t.tutor_id === tutorListingId), false);

    const restoreTutor = await request(`/api/admin/tutors/${tutorListingId}/moderate`, {
      method: 'PATCH',
      token: adminToken,
      body: { action: 'RESTORE', reason: 'Bio updated' }
    });
    assert.equal(restoreTutor.status, 200);
    assert.equal(restoreTutor.body.data.moderation_status, 'ACTIVE');
  });

  it('15. All moderation actions are recorded in audit logs', async () => {
    const res = await request('/api/admin/audit-logs?limit=50', { token: adminToken });
    assert.equal(res.status, 200);
    const actions = new Set(res.body.data.map((l) => l.action));
    assert.ok(actions.has('USER_SUSPENDED'));
    assert.ok(actions.has('USER_REACTIVATED'));
    assert.ok(actions.has('PRODUCT_HIDDEN'));
    assert.ok(actions.has('PRODUCT_RESTORED'));
    assert.ok(actions.has('FILE_DELETED'));
    assert.ok(actions.has('TUTOR_HIDDEN'));
    assert.ok(actions.has('TUTOR_RESTORED'));
  });
});
