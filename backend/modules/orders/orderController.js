const { v4: uuidv4 } = require('uuid');
const { pool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorMiddleware');
const { JPVM_TX_TYPES, TRANSACTION_STATUS, PAYMENT_METHODS } = require('../../config/paymentConfig');
const { recordTransactionLog } = require('../../utils/transactionUtils');
const { ensureWalletExists, getWalletSummary } = require('../wallet/walletService');
const { generateUpiQrDataUrl } = require('../payments/qrService');
const { buildCartResponse } = require('./cartController');

async function getCheckoutSummary(req, res, next) {
  try {
    const buyerUsn = req.user.usn;
    const cart = await buildCartResponse(buyerUsn);
    if (!cart.items.length) {
      return res.status(400).json({ success: false, error: 'Your cart is empty.' });
    }

    const wallet = await getWalletSummary(buyerUsn);
    const tokenCost = Math.ceil(Number(cart.totalAmount)); // 1 Token = ₹1 in marketplace cart checkout

    let upiUri = null;
    let qrDataUrl = null;
    if (cart.sellerUpiId) {
      const qr = await generateUpiQrDataUrl({
        upiId: cart.sellerUpiId,
        payeeName: cart.sellerName,
        amountInr: cart.totalAmount,
        note: `SwapX Order from ${cart.sellerName}`
      });
      upiUri = qr.upiUri;
      qrDataUrl = qr.qrDataUrl;
    }

    return res.json({
      success: true,
      sellerUsn: cart.sellerUsn,
      sellerName: cart.sellerName,
      sellerUpiId: cart.sellerUpiId,
      items: cart.items,
      totalAmount: cart.totalAmount,
      tokenBalance: wallet.availableBalance,
      tokenCost,
      upiUri,
      qrDataUrl
    });
  } catch (err) {
    return next(err);
  }
}

async function placeOrder(req, res, next) {
  try {
    const buyerUsn = req.user.usn;
    const { paymentMethod, upiRef, idempotencyKey } = req.body || {};
    const method = String(paymentMethod || '').toUpperCase();
    if (!['TOKENS', 'UPI', 'COD'].includes(method)) {
      return res.status(400).json({ success: false, error: 'Invalid paymentMethod. Must be TOKENS, UPI, or COD.' });
    }

    const key = idempotencyKey && String(idempotencyKey).trim()
      ? String(idempotencyKey).trim().slice(0, 128)
      : `ord_${buyerUsn}_${uuidv4()}`;

    const result = await withTransaction(async (conn) => {
      // Idempotency check
      const [existingOrder] = await conn.execute(
        `SELECT * FROM orders WHERE idempotency_key = ? LIMIT 1`,
        [key]
      );
      if (existingOrder.length) {
        return {
          orderId: existingOrder[0].order_id,
          paymentStatus: existingOrder[0].payment_status,
          orderStatus: existingOrder[0].order_status,
          idempotentReplay: true
        };
      }

      const [cartRows] = await conn.execute(
        `SELECT ci.product_id, ci.quantity, ci.seller_usn,
                p.product_name, p.listed_price, p.stock, p.product_status,
                COALESCE(sp.upi_id, u.upi_id) AS seller_upi
         FROM cart_items ci
         JOIN products p ON p.product_id = ci.product_id
         JOIN users u ON u.usn = ci.seller_usn
         LEFT JOIN seller_profiles sp ON sp.usn = ci.seller_usn
         WHERE ci.buyer_usn = ?
         FOR UPDATE`,
        [buyerUsn]
      );

      if (!cartRows.length) {
        throw new AppError('Your cart is empty.', 400);
      }

      const sellerUsn = cartRows[0].seller_usn;
      if (sellerUsn === buyerUsn) {
        throw new AppError('You cannot purchase your own listing.', 400);
      }

      let totalAmount = 0;
      for (const item of cartRows) {
        if (item.seller_usn !== sellerUsn) {
          throw new AppError('Single-seller cart policy violated.', 400);
        }
        if (item.product_status !== 'AVAILABLE' || Number(item.stock) < Number(item.quantity)) {
          throw new AppError(`Insufficient stock for ${item.product_name}`, 409);
        }
        totalAmount += Number(item.listed_price) * Number(item.quantity);
      }
      totalAmount = Number(totalAmount.toFixed(2));
      const cleanUpiRef = upiRef ? String(upiRef).trim().slice(0, 128) : null;

      let paymentStatus = 'PENDING';
      let orderStatus = 'PAYMENT_PENDING';

      if (method === 'TOKENS') {
        const tokenCost = Math.ceil(totalAmount);
        await ensureWalletExists(conn, buyerUsn);
        await ensureWalletExists(conn, sellerUsn);

        const ordered = [buyerUsn, sellerUsn].sort();
        await conn.execute(`SELECT usn FROM jpvm_wallets WHERE usn IN (?, ?) ORDER BY usn ASC FOR UPDATE`, ordered);

        const [buyerWallet] = await conn.execute(`SELECT available_balance FROM jpvm_wallets WHERE usn = ?`, [buyerUsn]);
        if (Number(buyerWallet[0].available_balance) < tokenCost) {
          throw new AppError('Insufficient token balance.', 400, 'INSUFFICIENT_BALANCE');
        }

        await conn.execute(`UPDATE jpvm_wallets SET available_balance = available_balance - ? WHERE usn = ?`, [tokenCost, buyerUsn]);
        await conn.execute(`UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE usn = ?`, [tokenCost, sellerUsn]);

        paymentStatus = 'VERIFIED';
        orderStatus = 'HANDOVER_PENDING';
      } else if (method === 'UPI') {
        if (!cartRows[0].seller_upi) {
          throw new AppError('Seller has not configured a UPI ID.', 400);
        }
        paymentStatus = cleanUpiRef ? 'VERIFICATION_PENDING' : 'PENDING';
        orderStatus = 'PAYMENT_PENDING';
      } else if (method === 'COD') {
        paymentStatus = 'PENDING';
        orderStatus = 'HANDOVER_PENDING';
      }

      const [orderIns] = await conn.execute(
        `INSERT INTO orders
          (buyer_usn, seller_usn, total_amount, payment_method, payment_status, order_status, upi_ref, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [buyerUsn, sellerUsn, totalAmount, method, paymentStatus, orderStatus, cleanUpiRef, key]
      );
      const orderId = orderIns.insertId;

      for (const item of cartRows) {
        const subtotal = Number((Number(item.listed_price) * Number(item.quantity)).toFixed(2));
        await conn.execute(
          `INSERT INTO order_items (order_id, product_id, title, unit_price, quantity, subtotal)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [orderId, item.product_id, item.product_name, item.listed_price, item.quantity, subtotal]
        );
        const newStock = Number(item.stock) - Number(item.quantity);
        await conn.execute(
          `UPDATE products
           SET stock = ?, product_status = CASE WHEN ? <= 0 THEN 'SOLD' ELSE product_status END
           WHERE product_id = ?`,
          [newStock, newStock, item.product_id]
        );
      }

      if (method === 'TOKENS') {
        const tokenCost = Math.ceil(totalAmount);
        await conn.execute(
          `INSERT INTO jpvm_transactions
            (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, order_id, idempotency_key, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            buyerUsn,
            sellerUsn,
            JPVM_TX_TYPES.TRANSFER,
            tokenCost,
            TRANSACTION_STATUS.COMPLETED,
            orderId,
            `ORD_TOK_${key}`,
            `Order #${orderId} paid with ${tokenCost} tokens`
          ]
        );
        await conn.execute(
          `INSERT INTO payment_records
            (buyer_usn, payee_usn, order_id, payment_method, payment_amount, token_amount, payment_reference, payment_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [buyerUsn, sellerUsn, orderId, PAYMENT_METHODS.JPVM, totalAmount, tokenCost, `SWPX-TOK-${orderId}-${Date.now()}`, 'PAYMENT_COMPLETED']
        );
      } else {
        await conn.execute(
          `INSERT INTO payment_records
            (buyer_usn, payee_usn, order_id, payment_method, payment_amount, payment_reference, upi_id, provider_reference, payment_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            buyerUsn,
            sellerUsn,
            orderId,
            method,
            totalAmount,
            `SWPX-${method}-${orderId}-${Date.now()}`,
            cartRows[0].seller_upi || null,
            cleanUpiRef,
            paymentStatus === 'VERIFICATION_PENDING' ? 'PAYMENT_VERIFICATION_PENDING' : 'PAYMENT_PENDING'
          ]
        );
      }

      await conn.execute(`DELETE FROM cart_items WHERE buyer_usn = ?`, [buyerUsn]);

      await recordTransactionLog(conn, {
        usn: buyerUsn,
        actorUsn: buyerUsn,
        actionType: 'ORDER_PLACED',
        entityType: 'orders',
        entityId: orderId,
        amountInr: totalAmount,
        details: { paymentMethod: method, paymentStatus, orderStatus },
        ipAddress: req.ip
      });

      return { orderId, paymentStatus, orderStatus, idempotentReplay: false };
    });

    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
}

async function getMyOrders(req, res, next) {
  try {
    const [orders] = await pool.execute(
      `SELECT o.*, s.name AS seller_name
       FROM orders o
       JOIN users s ON s.usn = o.seller_usn
       WHERE o.buyer_usn = ?
       ORDER BY o.created_at DESC`,
      [req.user.usn]
    );

    if (orders.length > 0) {
      const ids = orders.map((o) => o.order_id);
      const placeholders = ids.map(() => '?').join(',');
      const [items] = await pool.execute(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`, ids);
      const map = new Map();
      for (const it of items) {
        if (!map.has(it.order_id)) map.set(it.order_id, []);
        map.get(it.order_id).push(it);
      }
      for (const o of orders) {
        o.id = o.order_id;
        o.items = map.get(o.order_id) || [];
      }
    }

    return res.json({ success: true, orders });
  } catch (err) {
    return next(err);
  }
}

async function getOrderById(req, res, next) {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid order ID' });
    }
    const [rows] = await pool.execute(
      `SELECT o.*, s.name AS seller_name, b.name AS buyer_name
       FROM orders o
       JOIN users s ON s.usn = o.seller_usn
       JOIN users b ON b.usn = o.buyer_usn
       WHERE o.order_id = ?`,
      [orderId]
    );
    if (!rows.length) return res.status(404).json({ success: false, error: 'Order not found' });

    const order = rows[0];
    if (!req.user.isAdmin && order.buyer_usn !== req.user.usn && order.seller_usn !== req.user.usn) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const [items] = await pool.execute(`SELECT * FROM order_items WHERE order_id = ?`, [orderId]);
    order.id = order.order_id;
    order.items = items;
    return res.json({ success: true, order });
  } catch (err) {
    return next(err);
  }
}

/**
 * Campus handover confirmation (Part 9).
 * Prevents unilateral completion if payment is not verified.
 */
async function confirmHandover(req, res, next) {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid order ID' });
    }

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT * FROM orders WHERE order_id = ? FOR UPDATE`, [orderId]);
      if (!rows.length) throw new AppError('Order not found', 404);
      const order = rows[0];

      const isBuyer = order.buyer_usn === req.user.usn;
      const isSeller = order.seller_usn === req.user.usn;
      if (!isBuyer && !isSeller) throw new AppError('Forbidden', 403);

      if (['CANCELLED', 'REFUNDED', 'COMPLETED'].includes(order.order_status)) {
        throw new AppError(`Cannot confirm handover in status ${order.order_status}`, 409);
      }

      if (order.payment_status !== 'VERIFIED' && order.payment_method !== 'COD') {
        throw new AppError('Payment must be verified before confirming handover completion.', 409);
      }

      const buyerConfirmed = isBuyer ? 1 : Number(order.buyer_handover_confirmed);
      const sellerConfirmed = isSeller ? 1 : Number(order.seller_handover_confirmed);

      let nextStatus = 'HANDOVER_PENDING';
      let nextPaymentStatus = order.payment_status;

      if (buyerConfirmed && sellerConfirmed) {
        nextStatus = 'COMPLETED';
        if (order.payment_method === 'COD') {
          nextPaymentStatus = 'VERIFIED';
        }
        // Legitimate trust-score update on completed order
        await conn.execute(`UPDATE users SET trust_score = trust_score + 10 WHERE usn IN (?, ?)`, [order.buyer_usn, order.seller_usn]);
      } else {
        nextStatus = 'HANDOVER_CONFIRMED';
      }

      await conn.execute(
        `UPDATE orders
         SET buyer_handover_confirmed = ?, seller_handover_confirmed = ?,
             order_status = ?, payment_status = ?
         WHERE order_id = ?`,
        [buyerConfirmed, sellerConfirmed, nextStatus, nextPaymentStatus, orderId]
      );

      await recordTransactionLog(conn, {
        usn: order.buyer_usn,
        actorUsn: req.user.usn,
        actionType: nextStatus === 'COMPLETED' ? 'ORDER_COMPLETED' : 'HANDOVER_CONFIRMED_BY_PARTY',
        entityType: 'orders',
        entityId: orderId,
        details: { buyerConfirmed, sellerConfirmed, nextStatus },
        ipAddress: req.ip
      });

      const [fresh] = await conn.execute(`SELECT * FROM orders WHERE order_id = ?`, [orderId]);
      return fresh[0];
    });

    return res.json({ success: true, order: updated });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getCheckoutSummary,
  placeOrder,
  getMyOrders,
  getOrderById,
  confirmHandover
};
