const { pool, withTransaction } = require('../../config/db');
const { validateUpiId } = require('../../utils/validationUtils');
const { recordTransactionLog } = require('../../utils/transactionUtils');
const { formatProduct } = require('../products/productController');

async function getSellerProfile(req, res, next) {
  try {
    const [rows] = await pool.execute(
      `SELECT sp.*, u.email, u.name, u.trust_score
       FROM seller_profiles sp
       JOIN users u ON u.usn = sp.usn
       WHERE sp.usn = ?`,
      [req.user.usn]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, error: 'Seller profile not found. Complete seller onboarding first.' });
    }
    return res.json({ success: true, profile: rows[0] });
  } catch (err) {
    return next(err);
  }
}

async function onboardOrUpdateSeller(req, res, next) {
  try {
    const { mobile, address, upi_id } = req.body || {};
    const cleanUpi = validateUpiId(upi_id || req.body?.upiId);
    const cleanMobile = mobile ? String(mobile).trim().slice(0, 20) : null;
    const cleanAddress = address ? String(address).trim().slice(0, 255) : null;

    const profile = await withTransaction(async (conn) => {
      await conn.execute(
        `UPDATE users SET is_seller = 1, upi_id = ? WHERE usn = ?`,
        [cleanUpi, req.user.usn]
      );

      await conn.execute(
        `INSERT INTO seller_profiles (usn, mobile, address, upi_id, status)
         VALUES (?, ?, ?, ?, 'ACTIVE')
         ON DUPLICATE KEY UPDATE
           mobile = COALESCE(VALUES(mobile), mobile),
           address = COALESCE(VALUES(address), address),
           upi_id = VALUES(upi_id),
           status = 'ACTIVE'`,
        [req.user.usn, cleanMobile, cleanAddress, cleanUpi]
      );

      await conn.execute(
        `INSERT INTO user_payment_details (usn, upi_id, payee_name)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE upi_id = VALUES(upi_id), payee_name = VALUES(payee_name)`,
        [req.user.usn, cleanUpi, req.user.name]
      );

      await recordTransactionLog(conn, {
        usn: req.user.usn,
        actorUsn: req.user.usn,
        actionType: 'SELLER_ONBOARDED',
        entityType: 'seller_profiles',
        entityId: req.user.usn,
        details: { upiId: cleanUpi },
        ipAddress: req.ip
      });

      const [rows] = await conn.execute(
        `SELECT sp.*, u.email, u.name
         FROM seller_profiles sp
         JOIN users u ON u.usn = sp.usn
         WHERE sp.usn = ?`,
        [req.user.usn]
      );
      return rows[0];
    });

    return res.json({ success: true, profile });
  } catch (err) {
    return next(err);
  }
}

async function getSellerProducts(req, res, next) {
  try {
    const [rows] = await pool.execute(
      `SELECT p.*, u.name AS seller_name, u.dept AS seller_dept, u.semester AS seller_sem, u.trust_score AS seller_trust_score
       FROM products p
       JOIN users u ON u.usn = p.seller_usn
       WHERE p.seller_usn = ?
       ORDER BY p.created_at DESC`,
      [req.user.usn]
    );
    const formatted = rows.map(formatProduct);
    return res.json({ success: true, products: formatted });
  } catch (err) {
    return next(err);
  }
}

async function getSellerOrders(req, res, next) {
  try {
    const [orders] = await pool.execute(
      `SELECT o.*, b.name AS buyer_name, b.email AS buyer_email
       FROM orders o
       JOIN users b ON b.usn = o.buyer_usn
       WHERE o.seller_usn = ?
       ORDER BY o.created_at DESC`,
      [req.user.usn]
    );

    if (orders.length > 0) {
      const orderIds = orders.map((o) => o.order_id);
      const placeholders = orderIds.map(() => '?').join(',');
      const [items] = await pool.execute(
        `SELECT oi.*, p.image_url
         FROM order_items oi
         LEFT JOIN products p ON p.product_id = oi.product_id
         WHERE oi.order_id IN (${placeholders})`,
        orderIds
      );
      const itemMap = new Map();
      for (const it of items) {
        if (!itemMap.has(it.order_id)) itemMap.set(it.order_id, []);
        itemMap.get(it.order_id).push(it);
      }
      for (const o of orders) {
        o.id = o.order_id;
        o.items = itemMap.get(o.order_id) || [];
      }
    }

    return res.json({ success: true, orders });
  } catch (err) {
    return next(err);
  }
}

async function verifySellerOrderPayment(req, res, next) {
  try {
    const orderId = Number(req.params.orderId);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid orderId' });
    }

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT * FROM orders WHERE order_id = ? FOR UPDATE`,
        [orderId]
      );
      if (!rows.length) {
        return { status: 404, error: 'Order not found' };
      }
      const order = rows[0];
      if (order.seller_usn !== req.user.usn) {
        return { status: 403, error: 'Forbidden: you are not the seller for this order' };
      }
      if (order.order_status === 'CANCELLED' || order.order_status === 'REFUNDED') {
        return { status: 409, error: `Cannot verify payment for order in status ${order.order_status}` };
      }
      if (order.payment_status === 'VERIFIED') {
        return { status: 200, order };
      }

      const nextOrderStatus = order.buyer_handover_confirmed && order.seller_handover_confirmed
        ? 'COMPLETED'
        : 'HANDOVER_PENDING';

      await conn.execute(
        `UPDATE orders
         SET payment_status = 'VERIFIED',
             order_status = CASE WHEN order_status IN ('CREATED', 'PAYMENT_PENDING') THEN ? ELSE order_status END
         WHERE order_id = ?`,
        [nextOrderStatus, orderId]
      );

      await conn.execute(
        `UPDATE payment_records
         SET payment_status = 'PAYMENT_COMPLETED'
         WHERE order_id = ? AND payee_usn = ?`,
        [orderId, req.user.usn]
      );

      await recordTransactionLog(conn, {
        usn: order.buyer_usn,
        actorUsn: req.user.usn,
        actionType: 'SELLER_PAYMENT_VERIFIED',
        entityType: 'orders',
        entityId: orderId,
        amountInr: Number(order.total_amount),
        details: { paymentMethod: order.payment_method, upiRef: order.upi_ref },
        ipAddress: req.ip
      });

      const [fresh] = await conn.execute('SELECT * FROM orders WHERE order_id = ?', [orderId]);
      return { status: 200, order: fresh[0] };
    });

    if (updated.error) {
      return res.status(updated.status).json({ success: false, error: updated.error });
    }
    return res.json({ success: true, order: updated.order });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getSellerProfile,
  onboardOrUpdateSeller,
  getSellerProducts,
  getSellerOrders,
  verifySellerOrderPayment
};
