const fs = require('fs');
const path = require('path');
const { pool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorMiddleware');
const { uploadsBaseDir, safeDeleteLocalFile } = require('../../middleware/uploadMiddleware');
const walletService = require('../wallet/walletService');
const disputeService = require('../payments/disputeService');
const { assertPositiveInt, requireNonEmptyString } = require('../../utils/validationUtils');
const { recordTransactionLog } = require('../../utils/transactionUtils');

const backendRoot = path.resolve(__dirname, '..', '..');

function parsePagination(query) {
  const rawPage = Number(query.page || 1);
  const rawLimit = Number(query.limit || 20);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 20;
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function parseUsnParam(raw) {
  const usn = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4,15}$/.test(usn)) {
    throw new AppError('Invalid USN format', 400, 'INVALID_USN');
  }
  return usn;
}

function resolveSafeUploadPath(fileUrl, storageKey) {
  const candidate = fileUrl || (storageKey ? `/uploads/${storageKey}` : '');
  if (!candidate || typeof candidate !== 'string' || candidate.includes('..')) {
    throw new AppError('Invalid file path', 400, 'INVALID_FILE_PATH');
  }
  const normalized = candidate.replace(/^\/+/, '');
  const resolved = path.resolve(backendRoot, normalized);
  if (!resolved.startsWith(uploadsBaseDir + path.sep)) {
    throw new AppError('Access denied: file path outside uploads directory', 400, 'PATH_TRAVERSAL_BLOCKED');
  }
  return resolved;
}

async function recordAdminAudit(conn, {
  adminUsn,
  action,
  targetType,
  targetId,
  reason = null,
  details = null,
  ipAddress = null
}) {
  await conn.execute(
    `INSERT INTO admin_audit_logs (admin_usn, action, target_type, target_id, reason, details, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      adminUsn,
      action,
      targetType,
      String(targetId),
      reason,
      details ? JSON.stringify(details) : null,
      ipAddress
    ]
  );

  await recordTransactionLog(conn, {
    usn: targetType === 'USER' ? String(targetId) : null,
    actorUsn: adminUsn,
    actionType: `ADMIN_${action}`,
    entityType: targetType.toLowerCase(),
    entityId: String(targetId),
    details: { reason, ...(details || {}) },
    ipAddress
  });
}

// ─── Overview ──────────────────────────────────────────────────────────────────
async function getOverview(req, res, next) {
  try {
    const [[userStats]] = await pool.execute(
      `SELECT COUNT(*) AS totalUsers,
              SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS activeUsers,
              SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END) AS suspendedUsers
       FROM users`
    );
    const [[productStats]] = await pool.execute(
      `SELECT COUNT(*) AS totalProducts,
              SUM(CASE WHEN moderation_status = 'ACTIVE' THEN 1 ELSE 0 END) AS activeProducts,
              SUM(CASE WHEN moderation_status IN ('HIDDEN', 'REMOVED') THEN 1 ELSE 0 END) AS moderatedProducts
       FROM products`
    );
    const [[orderStats]] = await pool.execute(
      `SELECT COUNT(*) AS totalOrders,
              SUM(CASE WHEN order_status = 'DISPUTED' THEN 1 ELSE 0 END) AS disputedOrders
       FROM orders`
    );
    const [[tutorStats]] = await pool.execute(
      `SELECT COUNT(*) AS totalTutors,
              SUM(CASE WHEN status = 'ACTIVE' AND moderation_status = 'ACTIVE' THEN 1 ELSE 0 END) AS activeTutors
       FROM tutor_listings`
    );
    const [[fileStats]] = await pool.execute(`SELECT COUNT(*) AS totalFiles FROM file_uploads`);
    const [[walletStats]] = await pool.execute(`SELECT COUNT(*) AS totalWallets FROM jpvm_wallets`);
    const [[disputeStats]] = await pool.execute(
      `SELECT COUNT(*) AS openDisputes FROM disputes WHERE dispute_status IN ('OPEN', 'UNDER_REVIEW')`
    );

    const [recentActions] = await pool.execute(
      `SELECT a.*, u.name AS admin_name
       FROM admin_audit_logs a
       LEFT JOIN users u ON u.usn = a.admin_usn
       ORDER BY a.created_at DESC
       LIMIT 8`
    );

    return res.json({
      success: true,
      data: {
        users: {
          total: Number(userStats.totalUsers || 0),
          active: Number(userStats.activeUsers || 0),
          suspended: Number(userStats.suspendedUsers || 0)
        },
        products: {
          total: Number(productStats.totalProducts || 0),
          active: Number(productStats.activeProducts || 0),
          moderated: Number(productStats.moderatedProducts || 0)
        },
        orders: {
          total: Number(orderStats.totalOrders || 0),
          disputed: Number(orderStats.disputedOrders || 0)
        },
        tutors: {
          total: Number(tutorStats.totalTutors || 0),
          active: Number(tutorStats.activeTutors || 0)
        },
        files: Number(fileStats.totalFiles || 0),
        wallets: Number(walletStats.totalWallets || 0),
        openDisputes: Number(disputeStats.openDisputes || 0),
        recentActions
      }
    });
  } catch (err) {
    return next(err);
  }
}

// ─── User Management ───────────────────────────────────────────────────────────
async function listUsers(req, res, next) {
  try {
    const { search, status, role } = req.query;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      conditions.push('(u.usn LIKE ? OR u.name LIKE ? OR u.email LIKE ?)');
      params.push(term, term, term);
    }
    const cleanStatus = String(status || 'ALL').toUpperCase();
    if (cleanStatus === 'ACTIVE') {
      conditions.push('u.is_active = 1');
    } else if (cleanStatus === 'SUSPENDED') {
      conditions.push('u.is_active = 0');
    }

    const cleanRole = String(role || 'ALL').toUpperCase();
    if (cleanRole === 'BUYER') conditions.push('u.is_buyer = 1');
    else if (cleanRole === 'SELLER') conditions.push('u.is_seller = 1');
    else if (cleanRole === 'TUTOR') conditions.push('u.is_tutor = 1');
    else if (cleanRole === 'ADMIN') conditions.push('u.is_admin = 1');

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const [[countRow]] = await pool.execute(
      `SELECT COUNT(*) AS total FROM users u ${whereClause}`,
      params
    );
    const total = Number(countRow.total || 0);

    const [rows] = await pool.execute(
      `SELECT u.usn, u.id, u.email, u.name, u.semester, u.dept,
              u.is_buyer, u.is_seller, u.is_tutor, u.is_admin,
              u.trust_score, u.is_active, u.suspended_reason, u.suspended_at, u.created_at
       FROM users u
       ${whereClause}
       ORDER BY u.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    return res.json({
      success: true,
      data: rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    return next(err);
  }
}

async function getUserDetails(req, res, next) {
  try {
    const usn = parseUsnParam(req.params.usn);
    const [rows] = await pool.execute(
      `SELECT u.usn, u.id, u.email, u.name, u.semester, u.dept, u.dob,
              u.is_buyer, u.is_seller, u.is_tutor, u.is_admin, u.upi_id,
              u.profile_image, u.trust_score, u.is_active,
              u.suspended_reason, u.suspended_at, u.suspended_by, u.created_at, u.updated_at,
              sp.mobile AS seller_mobile, sp.address AS seller_address, sp.status AS seller_status
       FROM users u
       LEFT JOIN seller_profiles sp ON sp.usn = u.usn
       WHERE u.usn = ?
       LIMIT 1`,
      [usn]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const [walletRows] = await pool.execute(
      `SELECT available_balance, locked_balance, starter_grant_claimed, updated_at
       FROM jpvm_wallets WHERE usn = ? LIMIT 1`,
      [usn]
    );

    const [products] = await pool.execute(
      `SELECT product_id, product_name, category, product_type, listed_price, stock, product_status, moderation_status, created_at
       FROM products WHERE seller_usn = ? ORDER BY created_at DESC LIMIT 50`,
      [usn]
    );

    const [orders] = await pool.execute(
      `SELECT order_id, buyer_usn, seller_usn, total_amount, payment_method, payment_status, order_status, created_at
       FROM orders WHERE buyer_usn = ? OR seller_usn = ? ORDER BY created_at DESC LIMIT 50`,
      [usn, usn]
    );

    const [tutorListings] = await pool.execute(
      `SELECT tutor_id, subjects, tokens_per_session, status, moderation_status, created_at
       FROM tutor_listings WHERE tutor_usn = ? ORDER BY created_at DESC`,
      [usn]
    );

    const [recentActivity] = await pool.execute(
      `SELECT log_id, action_type, entity_type, entity_id, created_at
       FROM transaction_logs WHERE usn = ? OR actor_usn = ? ORDER BY created_at DESC LIMIT 25`,
      [usn, usn]
    );

    return res.json({
      success: true,
      data: {
        user: rows[0],
        wallet: walletRows[0] || { available_balance: 0, locked_balance: 0, starter_grant_claimed: 0 },
        products,
        orders,
        tutorListings,
        recentActivity
      }
    });
  } catch (err) {
    return next(err);
  }
}

async function suspendUser(req, res, next) {
  try {
    const targetUsn = parseUsnParam(req.params.usn);
    const reason = requireNonEmptyString(req.body?.reason, 'reason', 500);

    if (targetUsn === req.user.usn) {
      return res.status(400).json({ success: false, error: 'Administrators cannot suspend or block their own account.' });
    }

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT usn, is_admin, is_active FROM users WHERE usn = ? FOR UPDATE`,
        [targetUsn]
      );
      if (!rows.length) return null;
      const target = rows[0];

      if (target.is_admin) {
        const [[adminCount]] = await conn.execute(
          `SELECT COUNT(*) AS cnt FROM users WHERE is_admin = 1 AND is_active = 1`
        );
        if (Number(adminCount.cnt) <= 1) {
          throw new AppError('Cannot suspend the last active administrator account.', 409, 'LAST_ADMIN_PROTECTED');
        }
      }

      await conn.execute(
        `UPDATE users
         SET is_active = 0, suspended_reason = ?, suspended_at = NOW(), suspended_by = ?
         WHERE usn = ?`,
        [reason, req.user.usn, targetUsn]
      );

      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: 'USER_SUSPENDED',
        targetType: 'USER',
        targetId: targetUsn,
        reason,
        details: { previousActive: Boolean(target.is_active) },
        ipAddress: req.ip
      });

      return { usn: targetUsn, is_active: 0, suspended_reason: reason };
    });

    if (!updated) return res.status(404).json({ success: false, error: 'User not found' });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return next(err);
  }
}

async function reactivateUser(req, res, next) {
  try {
    const targetUsn = parseUsnParam(req.params.usn);
    const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : 'Reactivated by administrator';

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT usn, is_active FROM users WHERE usn = ? FOR UPDATE`,
        [targetUsn]
      );
      if (!rows.length) return null;

      await conn.execute(
        `UPDATE users
         SET is_active = 1, suspended_reason = NULL, suspended_at = NULL, suspended_by = NULL
         WHERE usn = ?`,
        [targetUsn]
      );

      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: 'USER_REACTIVATED',
        targetType: 'USER',
        targetId: targetUsn,
        reason,
        details: { previousActive: Boolean(rows[0].is_active) },
        ipAddress: req.ip
      });

      return { usn: targetUsn, is_active: 1 };
    });

    if (!updated) return res.status(404).json({ success: false, error: 'User not found' });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return next(err);
  }
}

async function deleteUser(req, res, next) {
  try {
    const targetUsn = parseUsnParam(req.params.usn);
    const reason = req.body?.reason
      ? String(req.body.reason).trim().slice(0, 500)
      : 'Permanent account deletion by administrator';

    if (targetUsn === req.user.usn) {
      return res.status(400).json({ success: false, error: 'Administrators cannot delete their own account.' });
    }

    const result = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT usn, is_admin, profile_image FROM users WHERE usn = ? FOR UPDATE`,
        [targetUsn]
      );
      if (!rows.length) return null;
      const target = rows[0];

      if (target.is_admin) {
        const [[adminCount]] = await conn.execute(
          `SELECT COUNT(*) AS cnt FROM users WHERE is_admin = 1`
        );
        if (Number(adminCount.cnt) <= 1) {
          throw new AppError('Cannot delete the last administrator account.', 409, 'LAST_ADMIN_PROTECTED');
        }
      }

      // Check financial, order, dispute, and booking records
      const [[orderCount]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM orders WHERE buyer_usn = ? OR seller_usn = ?`,
        [targetUsn, targetUsn]
      );
      const [[disputeCount]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM disputes WHERE raised_by_usn = ? OR against_usn = ? OR resolved_by_usn = ?`,
        [targetUsn, targetUsn, targetUsn]
      );
      const [[paymentCount]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM payment_records WHERE buyer_usn = ? OR payee_usn = ?`,
        [targetUsn, targetUsn]
      );
      const [[purchaseCount]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM jpvm_purchases WHERE usn = ?`,
        [targetUsn]
      );
      const [[bookingCount]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM tutor_bookings WHERE student_usn = ? OR tutor_usn = ?`,
        [targetUsn, targetUsn]
      );
      const [[nonStarterTxCount]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM jpvm_transactions
         WHERE (sender_usn = ? OR receiver_usn = ?) AND transaction_type != 'STARTER_GRANT'`,
        [targetUsn, targetUsn]
      );
      const [walletRows] = await conn.execute(
        `SELECT available_balance, locked_balance FROM jpvm_wallets WHERE usn = ? FOR UPDATE`,
        [targetUsn]
      );
      const wallet = walletRows[0];
      const hasWalletBalance = wallet && (Number(wallet.available_balance) > 0 || Number(wallet.locked_balance) > 0);

      if (
        Number(orderCount.cnt) > 0 ||
        Number(disputeCount.cnt) > 0 ||
        Number(paymentCount.cnt) > 0 ||
        Number(purchaseCount.cnt) > 0 ||
        Number(bookingCount.cnt) > 0 ||
        Number(nonStarterTxCount.cnt) > 0 ||
        hasWalletBalance
      ) {
        throw new AppError(
          'Cannot permanently delete user with existing orders, transactions, disputes, bookings, or non-zero wallet balance. Suspend or anonymize the account instead.',
          409,
          'CANNOT_DELETE_HAS_RECORDS'
        );
      }

      // Safe to delete: clean up 0-balance wallet & starter grant log, then delete user
      await conn.execute(`DELETE FROM jpvm_transactions WHERE receiver_usn = ? AND transaction_type = 'STARTER_GRANT'`, [targetUsn]);
      await conn.execute(`DELETE FROM jpvm_wallets WHERE usn = ?`, [targetUsn]);
      await conn.execute(`DELETE FROM users WHERE usn = ?`, [targetUsn]);

      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: 'USER_DELETED',
        targetType: 'USER',
        targetId: targetUsn,
        reason,
        details: { profileImage: target.profile_image || null },
        ipAddress: req.ip
      });

      return { usn: targetUsn, deleted: true, profileImage: target.profile_image || null };
    });

    if (!result) return res.status(404).json({ success: false, error: 'User not found' });
    if (result.profileImage) await safeDeleteLocalFile(result.profileImage);
    return res.json({ success: true, data: { usn: result.usn, deleted: true } });
  } catch (err) {
    return next(err);
  }
}

async function anonymizeUser(req, res, next) {
  try {
    const targetUsn = parseUsnParam(req.params.usn);
    const reason = requireNonEmptyString(req.body?.reason || 'Anonymized by administrator to preserve financial history', 'reason', 500);

    if (targetUsn === req.user.usn) {
      return res.status(400).json({ success: false, error: 'Administrators cannot anonymize their own account.' });
    }

    const result = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT usn, is_admin, profile_image FROM users WHERE usn = ? FOR UPDATE`,
        [targetUsn]
      );
      if (!rows.length) return null;
      if (rows[0].is_admin) {
        throw new AppError('Administrator accounts cannot be anonymized.', 409, 'ADMIN_PROTECTED');
      }

      const anonEmail = `deleted_${targetUsn.toLowerCase()}@anonymized.local`;
      await conn.execute(
        `UPDATE users
         SET name = 'Deleted User', email = ?, is_active = 0, upi_id = NULL, profile_image = NULL,
             suspended_reason = ?, suspended_at = NOW(), suspended_by = ?
         WHERE usn = ?`,
        [anonEmail, reason, req.user.usn, targetUsn]
      );
      await conn.execute(`UPDATE tutor_listings SET moderation_status = 'REMOVED', moderation_reason = ? WHERE tutor_usn = ?`, [reason, targetUsn]);
      await conn.execute(`UPDATE products SET moderation_status = 'REMOVED', moderation_reason = ? WHERE seller_usn = ?`, [reason, targetUsn]);

      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: 'USER_ANONYMIZED',
        targetType: 'USER',
        targetId: targetUsn,
        reason,
        ipAddress: req.ip
      });

      return { usn: targetUsn, anonymized: true, profileImage: rows[0].profile_image || null };
    });

    if (!result) return res.status(404).json({ success: false, error: 'User not found' });
    if (result.profileImage) await safeDeleteLocalFile(result.profileImage);
    return res.json({ success: true, data: { usn: result.usn, anonymized: true } });
  } catch (err) {
    return next(err);
  }
}

async function listStudentsLegacy(req, res, next) {
  try {
    const [rows] = await pool.execute(
      `SELECT usn, id, email, name, semester, dept, is_buyer, is_seller, is_tutor, is_admin, trust_score, is_active, created_at
       FROM users ORDER BY created_at DESC`
    );
    return res.json({ success: true, data: rows });
  } catch (err) {
    return next(err);
  }
}

async function updateTrustScore(req, res, next) {
  try {
    const targetUsn = parseUsnParam(req.params.usn);
    const score = Number(req.body.trustScore);
    if (!Number.isInteger(score) || score < -1000 || score > 10000) {
      return res.status(400).json({ success: false, error: 'Invalid trustScore integer' });
    }

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT usn, trust_score FROM users WHERE usn = ? FOR UPDATE`, [targetUsn]);
      if (!rows.length) return null;
      await conn.execute(`UPDATE users SET trust_score = ? WHERE usn = ?`, [score, targetUsn]);
      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: 'TRUST_SCORE_UPDATED',
        targetType: 'USER',
        targetId: targetUsn,
        reason: `Trust score updated from ${rows[0].trust_score} to ${score}`,
        details: { oldScore: rows[0].trust_score, newScore: score },
        ipAddress: req.ip
      });
      return { usn: targetUsn, trust_score: score };
    });

    if (!updated) return res.status(404).json({ success: false, error: 'Student not found' });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return next(err);
  }
}

// ─── Product Management ────────────────────────────────────────────────────────
async function listProducts(req, res, next) {
  try {
    const { search, category, status, moderationStatus } = req.query;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      conditions.push('(p.product_name LIKE ? OR p.seller_usn LIKE ? OR u.name LIKE ? OR CAST(p.product_id AS CHAR) = ?)');
      params.push(term, term, term, String(search).trim());
    }
    if (category && category !== 'ALL') {
      conditions.push('p.category = ?');
      params.push(String(category).trim());
    }
    if (status && status !== 'ALL') {
      conditions.push('p.product_status = ?');
      params.push(String(status).trim().toUpperCase());
    }
    if (moderationStatus && moderationStatus !== 'ALL') {
      conditions.push('p.moderation_status = ?');
      params.push(String(moderationStatus).trim().toUpperCase());
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[countRow]] = await pool.execute(
      `SELECT COUNT(*) AS total FROM products p JOIN users u ON u.usn = p.seller_usn ${whereClause}`,
      params
    );
    const total = Number(countRow.total || 0);

    const [rows] = await pool.execute(
      `SELECT p.*, u.name AS seller_name, u.email AS seller_email, u.dept AS seller_dept, u.is_active AS seller_active
       FROM products p
       JOIN users u ON u.usn = p.seller_usn
       ${whereClause}
       ORDER BY p.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    return res.json({
      success: true,
      data: rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    return next(err);
  }
}

async function getProductDetails(req, res, next) {
  try {
    const productId = assertPositiveInt(req.params.id, 'productId');
    const [rows] = await pool.execute(
      `SELECT p.*, u.name AS seller_name, u.email AS seller_email, u.dept AS seller_dept, u.semester AS seller_sem, u.is_active AS seller_active
       FROM products p
       JOIN users u ON u.usn = p.seller_usn
       WHERE p.product_id = ?
       LIMIT 1`,
      [productId]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, error: 'Product not found' });
    }
    const [[orderCount]] = await pool.execute(
      `SELECT COUNT(DISTINCT order_id) AS cnt FROM order_items WHERE product_id = ?`,
      [productId]
    );
    const [[offerCount]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM product_offers WHERE product_id = ?`,
      [productId]
    );

    return res.json({
      success: true,
      data: {
        product: rows[0],
        orderCount: Number(orderCount.cnt || 0),
        offerCount: Number(offerCount.cnt || 0)
      }
    });
  } catch (err) {
    return next(err);
  }
}

async function moderateProduct(req, res, next) {
  try {
    const productId = assertPositiveInt(req.params.id, 'productId');
    const action = String(req.body?.action || '').trim().toUpperCase();
    if (!['HIDE', 'REMOVE', 'RESTORE'].includes(action)) {
      return res.status(400).json({ success: false, error: 'action must be HIDE, REMOVE, or RESTORE' });
    }

    const reason = action === 'RESTORE'
      ? (req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : 'Restored by administrator')
      : requireNonEmptyString(req.body?.reason, 'reason', 500);

    const nextModStatus = action === 'HIDE' ? 'HIDDEN' : (action === 'REMOVE' ? 'REMOVED' : 'ACTIVE');

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT product_id, product_name, seller_usn, moderation_status FROM products WHERE product_id = ? FOR UPDATE`,
        [productId]
      );
      if (!rows.length) return null;

      await conn.execute(
        `UPDATE products
         SET moderation_status = ?, moderation_reason = ?, moderated_by = ?, moderated_at = NOW()
         WHERE product_id = ?`,
        [nextModStatus, action === 'RESTORE' ? null : reason, req.user.usn, productId]
      );

      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: `PRODUCT_${action === 'HIDE' ? 'HIDDEN' : (action === 'REMOVE' ? 'REMOVED' : 'RESTORED')}`,
        targetType: 'PRODUCT',
        targetId: productId,
        reason,
        details: {
          productName: rows[0].product_name,
          sellerUsn: rows[0].seller_usn,
          previousModerationStatus: rows[0].moderation_status,
          newModerationStatus: nextModStatus
        },
        ipAddress: req.ip
      });

      return { product_id: productId, moderation_status: nextModStatus, moderation_reason: action === 'RESTORE' ? null : reason };
    });

    if (!updated) return res.status(404).json({ success: false, error: 'Product not found' });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return next(err);
  }
}

// ─── Order Monitoring ──────────────────────────────────────────────────────────
async function listOrders(req, res, next) {
  try {
    const { search, paymentMethod, paymentStatus, orderStatus, disputedOnly } = req.query;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      conditions.push('(o.buyer_usn LIKE ? OR o.seller_usn LIKE ? OR ub.name LIKE ? OR us.name LIKE ? OR CAST(o.order_id AS CHAR) = ?)');
      params.push(term, term, term, term, String(search).trim());
    }
    if (paymentMethod && paymentMethod !== 'ALL') {
      conditions.push('o.payment_method = ?');
      params.push(String(paymentMethod).trim().toUpperCase());
    }
    if (paymentStatus && paymentStatus !== 'ALL') {
      conditions.push('o.payment_status = ?');
      params.push(String(paymentStatus).trim().toUpperCase());
    }
    if (orderStatus && orderStatus !== 'ALL') {
      conditions.push('o.order_status = ?');
      params.push(String(orderStatus).trim().toUpperCase());
    }
    if (String(disputedOnly) === 'true') {
      conditions.push("o.order_status = 'DISPUTED'");
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[countRow]] = await pool.execute(
      `SELECT COUNT(*) AS total
       FROM orders o
       JOIN users ub ON ub.usn = o.buyer_usn
       JOIN users us ON us.usn = o.seller_usn
       ${whereClause}`,
      params
    );
    const total = Number(countRow.total || 0);

    const [rows] = await pool.execute(
      `SELECT o.*,
              ub.name AS buyer_name, ub.email AS buyer_email,
              us.name AS seller_name, us.email AS seller_email,
              (SELECT GROUP_CONCAT(CONCAT(oi.title, ' x', oi.quantity) SEPARATOR ', ')
               FROM order_items oi WHERE oi.order_id = o.order_id) AS items_summary
       FROM orders o
       JOIN users ub ON ub.usn = o.buyer_usn
       JOIN users us ON us.usn = o.seller_usn
       ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    return res.json({
      success: true,
      data: rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    return next(err);
  }
}

async function getOrderDetails(req, res, next) {
  try {
    const orderId = assertPositiveInt(req.params.id, 'orderId');
    const [orderRows] = await pool.execute(
      `SELECT o.*,
              ub.name AS buyer_name, ub.email AS buyer_email, ub.dept AS buyer_dept,
              us.name AS seller_name, us.email AS seller_email, us.dept AS seller_dept
       FROM orders o
       JOIN users ub ON ub.usn = o.buyer_usn
       JOIN users us ON us.usn = o.seller_usn
       WHERE o.order_id = ?
       LIMIT 1`,
      [orderId]
    );
    if (!orderRows.length) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }

    const [items] = await pool.execute(
      `SELECT oi.*, p.moderation_status, p.product_status, p.image_url
       FROM order_items oi
       LEFT JOIN products p ON p.product_id = oi.product_id
       WHERE oi.order_id = ?`,
      [orderId]
    );
    const [paymentRecords] = await pool.execute(
      `SELECT * FROM payment_records WHERE order_id = ? ORDER BY created_at DESC`,
      [orderId]
    );
    const [jpvmTransactions] = await pool.execute(
      `SELECT * FROM jpvm_transactions WHERE order_id = ? ORDER BY created_at DESC`,
      [orderId]
    );
    const [disputes] = await pool.execute(
      `SELECT d.*
       FROM disputes d
       JOIN jpvm_transactions t ON t.transaction_id = d.transaction_id
       WHERE t.order_id = ?`,
      [orderId]
    );

    return res.json({
      success: true,
      data: {
        order: orderRows[0],
        items,
        paymentRecords,
        jpvmTransactions,
        disputes
      }
    });
  } catch (err) {
    return next(err);
  }
}

// ─── PDF & File Management ─────────────────────────────────────────────────────
async function listFiles(req, res, next) {
  try {
    const { search, type } = req.query;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      conditions.push('(f.storage_key LIKE ? OR f.file_url LIKE ? OR f.owner_usn LIKE ? OR u.name LIKE ?)');
      params.push(term, term, term, term);
    }
    if (type && type !== 'ALL') {
      conditions.push('f.entity_type = ?');
      params.push(String(type).trim().toUpperCase());
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[countRow]] = await pool.execute(
      `SELECT COUNT(*) AS total FROM file_uploads f LEFT JOIN users u ON u.usn = f.owner_usn ${whereClause}`,
      params
    );
    const total = Number(countRow.total || 0);

    const [rows] = await pool.execute(
      `SELECT f.*,
              u.name AS owner_name, u.email AS owner_email, u.is_active AS owner_active,
              p.product_name AS product_name,
              tn.title AS tutor_note_title, tn.subject AS tutor_note_subject
       FROM file_uploads f
       LEFT JOIN users u ON u.usn = f.owner_usn
       LEFT JOIN products p ON f.entity_type IN ('PRODUCT_IMAGE', 'PRODUCT_PDF') AND p.product_id = f.entity_id
       LEFT JOIN tutor_notes tn ON f.entity_type = 'TUTOR_NOTE' AND tn.note_id = f.entity_id
       ${whereClause}
       ORDER BY f.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    return res.json({
      success: true,
      data: rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    return next(err);
  }
}

async function previewFile(req, res, next) {
  try {
    const fileId = assertPositiveInt(req.params.id, 'fileId');
    const [rows] = await pool.execute(`SELECT * FROM file_uploads WHERE file_id = ? LIMIT 1`, [fileId]);
    if (!rows.length) {
      return res.status(404).json({ success: false, error: 'File record not found' });
    }
    const file = rows[0];
    const resolvedPath = resolveSafeUploadPath(file.file_url, file.storage_key);
    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).json({ success: false, error: 'Physical file not found on disk' });
    }

    res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${path.basename(resolvedPath)}"`);
    return res.sendFile(resolvedPath);
  } catch (err) {
    return next(err);
  }
}

async function deleteFile(req, res, next) {
  try {
    const fileId = assertPositiveInt(req.params.id, 'fileId');
    const reason = requireNonEmptyString(req.body?.reason, 'reason', 500);

    const outcome = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT * FROM file_uploads WHERE file_id = ? FOR UPDATE`, [fileId]);
      if (!rows.length) return null;
      const file = rows[0];

      // Validate path strictly inside uploadsBaseDir before any DB/disk mutation
      const resolvedPath = resolveSafeUploadPath(file.file_url, file.storage_key);

      // Remove specific DB association
      if (file.entity_type === 'PRODUCT_IMAGE') {
        if (file.entity_id) {
          await conn.execute(`UPDATE products SET image_url = NULL WHERE product_id = ? AND image_url = ?`, [file.entity_id, file.file_url]);
        } else {
          await conn.execute(`UPDATE products SET image_url = NULL WHERE image_url = ?`, [file.file_url]);
        }
      } else if (file.entity_type === 'PRODUCT_PDF') {
        if (file.entity_id) {
          await conn.execute(`UPDATE products SET notes_pdf_url = NULL WHERE product_id = ? AND notes_pdf_url = ?`, [file.entity_id, file.file_url]);
        } else {
          await conn.execute(`UPDATE products SET notes_pdf_url = NULL WHERE notes_pdf_url = ?`, [file.file_url]);
        }
      } else if (file.entity_type === 'TUTOR_NOTE') {
        if (file.entity_id) {
          await conn.execute(`DELETE FROM tutor_notes WHERE note_id = ?`, [file.entity_id]);
        } else {
          await conn.execute(`DELETE FROM tutor_notes WHERE file_url = ? AND tutor_usn = ?`, [file.file_url, file.owner_usn]);
        }
      } else if (file.entity_type === 'PROFILE_IMAGE') {
        await conn.execute(`UPDATE users SET profile_image = NULL WHERE usn = ? AND profile_image = ?`, [file.owner_usn, file.file_url]);
      }

      await conn.execute(`DELETE FROM file_uploads WHERE file_id = ?`, [fileId]);

      // Check if physical file is still referenced anywhere else
      const [[otherUploads]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM file_uploads WHERE file_url = ?`, [file.file_url]);
      const [[otherProducts]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM products WHERE image_url = ? OR notes_pdf_url = ?`,
        [file.file_url, file.file_url]
      );
      const [[otherNotes]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM tutor_notes WHERE file_url = ?`, [file.file_url]);
      const [[otherUsers]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM users WHERE profile_image = ?`, [file.file_url]);

      const stillReferenced =
        Number(otherUploads.cnt) > 0 ||
        Number(otherProducts.cnt) > 0 ||
        Number(otherNotes.cnt) > 0 ||
        Number(otherUsers.cnt) > 0;

      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: file.entity_type === 'PRODUCT_IMAGE' ? 'PRODUCT_IMAGE_REMOVED' : 'FILE_DELETED',
        targetType: 'FILE',
        targetId: fileId,
        reason,
        details: {
          ownerUsn: file.owner_usn,
          entityType: file.entity_type,
          entityId: file.entity_id,
          fileUrl: file.file_url,
          physicalDeleted: !stillReferenced
        },
        ipAddress: req.ip
      });

      return { fileId, resolvedPath, stillReferenced };
    });

    if (!outcome) return res.status(404).json({ success: false, error: 'File record not found' });

    if (!outcome.stillReferenced) {
      await safeDeleteLocalFile(outcome.resolvedPath);
    }

    return res.json({
      success: true,
      data: { fileId: outcome.fileId, physicalDeleted: !outcome.stillReferenced }
    });
  } catch (err) {
    return next(err);
  }
}

// ─── Tutor Management ──────────────────────────────────────────────────────────
async function listTutors(req, res, next) {
  try {
    const { search, moderationStatus, accountStatus } = req.query;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      conditions.push('(tl.tutor_usn LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR tl.subjects LIKE ? OR tl.bio LIKE ?)');
      params.push(term, term, term, term, term);
    }
    if (moderationStatus && moderationStatus !== 'ALL') {
      conditions.push('tl.moderation_status = ?');
      params.push(String(moderationStatus).trim().toUpperCase());
    }
    if (accountStatus === 'ACTIVE') {
      conditions.push('u.is_active = 1');
    } else if (accountStatus === 'SUSPENDED') {
      conditions.push('u.is_active = 0');
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[countRow]] = await pool.execute(
      `SELECT COUNT(*) AS total FROM tutor_listings tl JOIN users u ON u.usn = tl.tutor_usn ${whereClause}`,
      params
    );
    const total = Number(countRow.total || 0);

    const [rows] = await pool.execute(
      `SELECT tl.*, u.name, u.email, u.dept, u.semester, u.is_active,
              (SELECT COUNT(*) FROM tutor_bookings tb WHERE tb.tutor_id = tl.tutor_id) AS booking_count,
              (SELECT COUNT(*) FROM tutor_availability ta WHERE ta.tutor_id = tl.tutor_id AND ta.is_active = 1) AS slot_count,
              (SELECT COUNT(*) FROM tutor_notes tn WHERE tn.tutor_usn = tl.tutor_usn) AS notes_count
       FROM tutor_listings tl
       JOIN users u ON u.usn = tl.tutor_usn
       ${whereClause}
       ORDER BY tl.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    return res.json({
      success: true,
      data: rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    return next(err);
  }
}

async function getTutorDetails(req, res, next) {
  try {
    const tutorId = assertPositiveInt(req.params.id, 'tutorId');
    const [rows] = await pool.execute(
      `SELECT tl.*, u.name, u.email, u.dept, u.semester, u.is_active, u.suspended_reason
       FROM tutor_listings tl
       JOIN users u ON u.usn = tl.tutor_usn
       WHERE tl.tutor_id = ?
       LIMIT 1`,
      [tutorId]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, error: 'Tutor listing not found' });
    }
    const tutor = rows[0];

    const [availability] = await pool.execute(
      `SELECT * FROM tutor_availability WHERE tutor_id = ? ORDER BY availability_id ASC`,
      [tutorId]
    );
    const [bookings] = await pool.execute(
      `SELECT tb.*, u.name AS student_name
       FROM tutor_bookings tb
       JOIN users u ON u.usn = tb.student_usn
       WHERE tb.tutor_id = ?
       ORDER BY tb.created_at DESC
       LIMIT 30`,
      [tutorId]
    );
    const [notes] = await pool.execute(
      `SELECT tn.*, fu.file_id
       FROM tutor_notes tn
       LEFT JOIN file_uploads fu ON fu.entity_type = 'TUTOR_NOTE' AND fu.entity_id = tn.note_id
       WHERE tn.tutor_usn = ?
       ORDER BY tn.created_at DESC`,
      [tutor.tutor_usn]
    );

    return res.json({
      success: true,
      data: { tutor, availability, bookings, notes }
    });
  } catch (err) {
    return next(err);
  }
}

async function moderateTutor(req, res, next) {
  try {
    const tutorId = assertPositiveInt(req.params.id, 'tutorId');
    const action = String(req.body?.action || '').trim().toUpperCase();
    if (!['HIDE', 'REMOVE', 'RESTORE'].includes(action)) {
      return res.status(400).json({ success: false, error: 'action must be HIDE, REMOVE, or RESTORE' });
    }

    const reason = action === 'RESTORE'
      ? (req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : 'Restored by administrator')
      : requireNonEmptyString(req.body?.reason, 'reason', 500);

    const nextModStatus = action === 'HIDE' ? 'HIDDEN' : (action === 'REMOVE' ? 'REMOVED' : 'ACTIVE');

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT tutor_id, tutor_usn, moderation_status FROM tutor_listings WHERE tutor_id = ? FOR UPDATE`,
        [tutorId]
      );
      if (!rows.length) return null;

      await conn.execute(
        `UPDATE tutor_listings
         SET moderation_status = ?, moderation_reason = ?, moderated_by = ?, moderated_at = NOW()
         WHERE tutor_id = ?`,
        [nextModStatus, action === 'RESTORE' ? null : reason, req.user.usn, tutorId]
      );

      await recordAdminAudit(conn, {
        adminUsn: req.user.usn,
        action: `TUTOR_${action === 'HIDE' ? 'HIDDEN' : (action === 'REMOVE' ? 'REMOVED' : 'RESTORED')}`,
        targetType: 'TUTOR',
        targetId: tutorId,
        reason,
        details: {
          tutorUsn: rows[0].tutor_usn,
          previousModerationStatus: rows[0].moderation_status,
          newModerationStatus: nextModStatus
        },
        ipAddress: req.ip
      });

      return { tutor_id: tutorId, moderation_status: nextModStatus, moderation_reason: action === 'RESTORE' ? null : reason };
    });

    if (!updated) return res.status(404).json({ success: false, error: 'Tutor listing not found' });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return next(err);
  }
}

// ─── Wallets, Transactions, Disputes & Audit Logs ──────────────────────────────
async function listWallets(req, res, next) {
  try {
    const data = await walletService.getAllWalletsAdmin();
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listTransactions(req, res, next) {
  try {
    const [jpvmTransactions] = await pool.execute(
      `SELECT t.*, s.name AS sender_name, r.name AS receiver_name
       FROM jpvm_transactions t
       LEFT JOIN users s ON s.usn = t.sender_usn
       LEFT JOIN users r ON r.usn = t.receiver_usn
       ORDER BY t.created_at DESC LIMIT 200`
    );
    const [upiPayments] = await pool.execute(
      `SELECT pr.*, ub.name AS buyer_name, up.name AS payee_name
       FROM payment_records pr
       JOIN users ub ON ub.usn = pr.buyer_usn
       JOIN users up ON up.usn = pr.payee_usn
       ORDER BY pr.created_at DESC LIMIT 200`
    );
    return res.json({
      success: true,
      data: { jpvmTransactions, upiPayments, paymentRecords: upiPayments }
    });
  } catch (err) {
    return next(err);
  }
}

async function listDisputes(req, res, next) {
  try {
    const data = await disputeService.getAllDisputesAdmin();
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function resolveDispute(req, res, next) {
  try {
    const disputeId = assertPositiveInt(req.params.disputeId, 'disputeId');
    const data = await disputeService.resolveDispute({
      adminUsn: req.user.usn,
      disputeId,
      decision: req.body.decision,
      resolutionNote: req.body.resolutionNote,
      ipAddress: req.ip
    });

    await pool.execute(
      `INSERT INTO admin_audit_logs (admin_usn, action, target_type, target_id, reason, details, ip_address)
       VALUES (?, 'DISPUTE_RESOLVED', 'DISPUTE', ?, ?, ?, ?)`,
      [
        req.user.usn,
        String(disputeId),
        req.body.resolutionNote || `Resolved (${req.body.decision})`,
        JSON.stringify({ decision: req.body.decision }),
        req.ip
      ]
    );

    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listLegacyLogs(req, res, next) {
  try {
    const [logs] = await pool.execute(
      `SELECT l.*, u.name AS user_name, a.name AS actor_name
       FROM transaction_logs l
       LEFT JOIN users u ON u.usn = l.usn
       LEFT JOIN users a ON a.usn = l.actor_usn
       ORDER BY l.created_at DESC LIMIT 200`
    );
    return res.json({ success: true, data: logs });
  } catch (err) {
    return next(err);
  }
}

async function listAuditLogs(req, res, next) {
  try {
    const { search, targetType, action } = req.query;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      conditions.push('(a.admin_usn LIKE ? OR a.target_id LIKE ? OR a.reason LIKE ? OR a.action LIKE ?)');
      params.push(term, term, term, term);
    }
    if (targetType && targetType !== 'ALL') {
      conditions.push('a.target_type = ?');
      params.push(String(targetType).trim().toUpperCase());
    }
    if (action && action !== 'ALL') {
      conditions.push('a.action = ?');
      params.push(String(action).trim().toUpperCase());
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[countRow]] = await pool.execute(
      `SELECT COUNT(*) AS total FROM admin_audit_logs a ${whereClause}`,
      params
    );
    const total = Number(countRow.total || 0);

    const [rows] = await pool.execute(
      `SELECT a.*, u.name AS admin_name
       FROM admin_audit_logs a
       LEFT JOIN users u ON u.usn = a.admin_usn
       ${whereClause}
       ORDER BY a.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    return res.json({
      success: true,
      data: rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getOverview,
  listUsers,
  getUserDetails,
  suspendUser,
  reactivateUser,
  deleteUser,
  anonymizeUser,
  listStudentsLegacy,
  updateTrustScore,
  listProducts,
  getProductDetails,
  moderateProduct,
  listOrders,
  getOrderDetails,
  listFiles,
  previewFile,
  deleteFile,
  listTutors,
  getTutorDetails,
  moderateTutor,
  listWallets,
  listTransactions,
  listDisputes,
  resolveDispute,
  listLegacyLogs,
  listAuditLogs
};
