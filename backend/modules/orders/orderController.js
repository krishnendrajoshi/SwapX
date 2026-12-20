const { v4: uuidv4 } = require('uuid');
const { pool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorMiddleware');
const { JPVM_TX_TYPES, TRANSACTION_STATUS, PAYMENT_METHODS, getPaymentConfig } = require('../../config/paymentConfig');
const { recordTransactionLog } = require('../../utils/transactionUtils');
const { ensureWalletExists, getWalletSummary } = require('../wallet/walletService');
const { generateUpiQrDataUrl } = require('../payments/qrService');
const { buildCartResponse } = require('./cartController');

async function buildOfferCheckoutData(connOrPool, buyerUsn, offerId) {
  const numericOfferId = Number(offerId);
  if (!Number.isInteger(numericOfferId) || numericOfferId <= 0) {
    throw new AppError('Invalid offerId.', 400);
  }
  const [rows] = await connOrPool.execute(
    `SELECT o.*, p.product_name, p.listed_price, p.stock, p.product_status, p.moderation_status, p.image_url,
            u.name AS seller_name, COALESCE(sp.upi_id, u.upi_id) AS seller_upi
     FROM product_offers o
     JOIN products p ON p.product_id = o.product_id
     JOIN users u ON u.usn = o.seller_usn
     LEFT JOIN seller_profiles sp ON sp.usn = o.seller_usn
     WHERE o.offer_id = ?
     LIMIT 1`,
    [numericOfferId]
  );
  if (!rows.length) {
    throw new AppError('Accepted offer not found.', 404);
  }
  const offer = rows[0];
  if (offer.buyer_usn !== buyerUsn) {
    throw new AppError('Forbidden. This accepted offer belongs to another buyer.', 403);
  }
  if (offer.seller_usn === buyerUsn) {
    throw new AppError('You cannot purchase your own listing.', 400);
  }
  if (offer.offer_status !== 'CONFIRMED') {
    throw new AppError(`This offer cannot be checked out (status: ${offer.offer_status}).`, 409);
  }
  if ((offer.moderation_status || 'ACTIVE') !== 'ACTIVE') {
    throw new AppError('This product has been hidden or removed by an administrator and cannot be purchased.', 409);
  }
  if (offer.product_status === 'SOLD' || Number(offer.stock) < 1) {
    throw new AppError('This product is no longer available.', 409);
  }

  const agreedPrice = Number(Number(offer.order_value).toFixed(2));
  return {
    offerId: offer.offer_id,
    sellerUsn: offer.seller_usn,
    sellerName: offer.seller_name,
    sellerUpiId: offer.seller_upi || null,
    totalAmount: agreedPrice,
    items: [
      {
        product_id: offer.product_id,
        product_name: offer.product_name,
        listed_price: agreedPrice,
        original_price: Number(offer.listed_price),
        quantity: 1,
        subtotal: agreedPrice,
        image_url: offer.image_url || null
      }
    ]
  };
}

async function getCheckoutSummary(req, res, next) {
  try {
    const buyerUsn = req.user.usn;
    const offerId = req.params.offerId || req.query.offerId;
    const checkoutSource = offerId
      ? await buildOfferCheckoutData(pool, buyerUsn, offerId)
      : await buildCartResponse(buyerUsn);

    if (!checkoutSource.items.length) {
      return res.status(400).json({ success: false, error: 'Your cart is empty.' });
    }

    const wallet = await getWalletSummary(buyerUsn);
    const { jpvm } = getPaymentConfig();
    const tokenCost = Math.ceil(Number(checkoutSource.totalAmount) * jpvm.tokensPerInr);

    let upiUri = null;
    let qrDataUrl = null;
    if (checkoutSource.sellerUpiId) {
      const qr = await generateUpiQrDataUrl({
        upiId: checkoutSource.sellerUpiId,
        payeeName: checkoutSource.sellerName,
        amountInr: checkoutSource.totalAmount,
        note: offerId
          ? `SwapX Accepted Offer #${offerId}`
          : `SwapX Order from ${checkoutSource.sellerName}`
      });
      upiUri = qr.upiUri;
      qrDataUrl = qr.qrDataUrl;
    }

    return res.json({
      success: true,
      offerId: offerId ? Number(offerId) : null,
      sellerUsn: checkoutSource.sellerUsn,
      sellerName: checkoutSource.sellerName,
      sellerUpiId: checkoutSource.sellerUpiId,
      items: checkoutSource.items,
      totalAmount: checkoutSource.totalAmount,
      tokenBalance: wallet.availableBalance,
      tokenCost,
      tokensPerInr: jpvm.tokensPerInr,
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
    const { paymentMethod, upiRef, idempotencyKey, offerId } = req.body || {};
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
          totalAmount: Number(existingOrder[0].total_amount),
          idempotentReplay: true
        };
      }

      let sellerUsn = null;
      let sellerUpi = null;
      let totalAmount = 0;
      let lineItems = [];
      let lockedOfferId = null;

      if (offerId) {
        const numericOfferId = Number(offerId);
        if (!Number.isInteger(numericOfferId) || numericOfferId <= 0) {
          throw new AppError('Invalid offerId.', 400);
        }
        const [offerRows] = await conn.execute(
          `SELECT o.*, p.product_name, p.listed_price, p.stock, p.product_status, p.moderation_status,
                  COALESCE(sp.upi_id, u.upi_id) AS seller_upi
           FROM product_offers o
           JOIN products p ON p.product_id = o.product_id
           JOIN users u ON u.usn = o.seller_usn
           LEFT JOIN seller_profiles sp ON sp.usn = o.seller_usn
           WHERE o.offer_id = ?
           FOR UPDATE`,
          [numericOfferId]
        );
        if (!offerRows.length) {
          throw new AppError('Accepted offer not found.', 404);
        }
        const offer = offerRows[0];
        if (offer.buyer_usn !== buyerUsn) {
          throw new AppError('Forbidden. You cannot checkout another buyer\'s accepted offer.', 403);
        }
        if (offer.seller_usn === buyerUsn) {
          throw new AppError('You cannot purchase your own listing.', 400);
        }
        if (offer.offer_status !== 'CONFIRMED') {
          throw new AppError(`Offer cannot be used for checkout (status: ${offer.offer_status}).`, 409);
        }
        if ((offer.moderation_status || 'ACTIVE') !== 'ACTIVE') {
          throw new AppError(`Product ${offer.product_name} has been hidden or removed by an administrator.`, 409);
        }
        if (offer.product_status === 'SOLD' || Number(offer.stock) < 1) {
          throw new AppError(`Product ${offer.product_name} is no longer available.`, 409);
        }

        lockedOfferId = offer.offer_id;
        sellerUsn = offer.seller_usn;
        sellerUpi = offer.seller_upi || null;
        totalAmount = Number(Number(offer.order_value).toFixed(2));
        lineItems = [
          {
            product_id: offer.product_id,
            product_name: offer.product_name,
            unit_price: totalAmount,
            quantity: 1,
            stock: Number(offer.stock)
          }
        ];
      } else {
        const [cartRows] = await conn.execute(
          `SELECT ci.product_id, ci.quantity, ci.seller_usn,
                  p.product_name, p.listed_price, p.stock, p.product_status, p.moderation_status,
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

        sellerUsn = cartRows[0].seller_usn;
        sellerUpi = cartRows[0].seller_upi || null;
        if (sellerUsn === buyerUsn) {
          throw new AppError('You cannot purchase your own listing.', 400);
        }

        for (const item of cartRows) {
          if (item.seller_usn !== sellerUsn) {
            throw new AppError('Single-seller cart policy violated.', 400);
          }
          if ((item.moderation_status || 'ACTIVE') !== 'ACTIVE') {
            throw new AppError(`Product ${item.product_name} has been hidden or removed by an administrator.`, 409);
          }
          if (item.product_status !== 'AVAILABLE' || Number(item.stock) < Number(item.quantity)) {
            throw new AppError(`Insufficient stock for ${item.product_name}`, 409);
          }
          totalAmount += Number(item.listed_price) * Number(item.quantity);
          lineItems.push({
            product_id: item.product_id,
            product_name: item.product_name,
            unit_price: Number(item.listed_price),
            quantity: Number(item.quantity),
            stock: Number(item.stock)
          });
        }
        totalAmount = Number(totalAmount.toFixed(2));
      }

      const cleanUpiRef = upiRef ? String(upiRef).trim().slice(0, 128) : null;
      const { jpvm } = getPaymentConfig();
      const tokenCost = Math.ceil(totalAmount * jpvm.tokensPerInr);

      let paymentStatus = 'PENDING';
      let orderStatus = 'PAYMENT_PENDING';

      if (method === 'TOKENS') {
        await ensureWalletExists(conn, buyerUsn);
        await ensureWalletExists(conn, sellerUsn);

        const ordered = [buyerUsn, sellerUsn].sort();
        await conn.execute(`SELECT usn FROM jpvm_wallets WHERE usn IN (?, ?) ORDER BY usn ASC FOR UPDATE`, ordered);

        const [buyerWallet] = await conn.execute(`SELECT available_balance FROM jpvm_wallets WHERE usn = ?`, [buyerUsn]);
        if (Number(buyerWallet[0].available_balance) < tokenCost) {
          throw new AppError('Insufficient token balance.', 400, 'INSUFFICIENT_BALANCE');
        }

        // Lock tokens in buyer's locked_balance; do NOT credit seller until buyer marks received
        await conn.execute(
          `UPDATE jpvm_wallets
           SET available_balance = available_balance - ?, locked_balance = locked_balance + ?
           WHERE usn = ?`,
          [tokenCost, tokenCost, buyerUsn]
        );

        paymentStatus = 'VERIFIED';
        orderStatus = 'HANDOVER_PENDING';
      } else if (method === 'UPI') {
        if (!sellerUpi) {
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
          (buyer_usn, seller_usn, offer_id, total_amount, payment_method, payment_status, order_status, upi_ref, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [buyerUsn, sellerUsn, lockedOfferId, totalAmount, method, paymentStatus, orderStatus, cleanUpiRef, key]
      );
      const orderId = orderIns.insertId;

      for (const item of lineItems) {
        const subtotal = Number((Number(item.unit_price) * Number(item.quantity)).toFixed(2));
        await conn.execute(
          `INSERT INTO order_items (order_id, product_id, title, unit_price, quantity, subtotal)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [orderId, item.product_id, item.product_name, item.unit_price, item.quantity, subtotal]
        );
        const newStock = Number(item.stock) - Number(item.quantity);
        await conn.execute(
          `UPDATE products
           SET stock = ?,
               product_status = CASE
                 WHEN ? <= 0 THEN 'SOLD'
                 WHEN ? IS NOT NULL THEN 'AVAILABLE'
                 ELSE product_status
               END
           WHERE product_id = ?`,
          [newStock, newStock, lockedOfferId, item.product_id]
        );
      }

      if (lockedOfferId) {
        await conn.execute(
          `UPDATE product_offers SET offer_status = 'COMPLETED' WHERE offer_id = ?`,
          [lockedOfferId]
        );
      } else {
        await conn.execute(`DELETE FROM cart_items WHERE buyer_usn = ?`, [buyerUsn]);
      }

      if (method === 'TOKENS') {
        await conn.execute(
          `INSERT INTO jpvm_transactions
            (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, order_id, idempotency_key, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            buyerUsn,
            sellerUsn,
            JPVM_TX_TYPES.LOCK,
            tokenCost,
            TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION,
            orderId,
            `ORD_TOK_${key}`,
            `Order #${orderId} tokens locked (${tokenCost} T) awaiting buyer receipt confirmation`
          ]
        );
        await conn.execute(
          `INSERT INTO payment_records
            (buyer_usn, payee_usn, order_id, payment_method, payment_amount, token_amount, payment_reference, payment_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [buyerUsn, sellerUsn, orderId, PAYMENT_METHODS.JPVM, totalAmount, tokenCost, `SWPX-TOK-${orderId}-${Date.now()}`, TRANSACTION_STATUS.AWAITING_BUYER_CONFIRMATION]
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
            sellerUpi || null,
            cleanUpiRef,
            paymentStatus === 'VERIFICATION_PENDING' ? 'PAYMENT_VERIFICATION_PENDING' : 'PAYMENT_PENDING'
          ]
        );
      }

      await recordTransactionLog(conn, {
        usn: buyerUsn,
        actorUsn: buyerUsn,
        actionType: 'ORDER_PLACED',
        entityType: 'orders',
        entityId: orderId,
        amountInr: totalAmount,
        details: { paymentMethod: method, paymentStatus, orderStatus, offerId: lockedOfferId },
        ipAddress: req.ip
      });

      return { orderId, paymentStatus, orderStatus, totalAmount, offerId: lockedOfferId, idempotentReplay: false };
    });

    return res.status(result.idempotentReplay ? 200 : 201).json({ success: true, ...result });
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
      const [items] = await pool.execute(
        `SELECT oi.*, p.image_url
         FROM order_items oi
         LEFT JOIN products p ON p.product_id = oi.product_id
         WHERE oi.order_id IN (${placeholders})`,
        ids
      );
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

    const [items] = await pool.execute(
      `SELECT oi.*, p.image_url
       FROM order_items oi
       LEFT JOIN products p ON p.product_id = oi.product_id
       WHERE oi.order_id = ?`,
      [orderId]
    );
    order.id = order.order_id;
    order.items = items;
    return res.json({ success: true, order });
  } catch (err) {
    return next(err);
  }
}

async function settleJpvmOrderReceipt(conn, { order, actorUsn, ipAddress }) {
  if (order.buyer_usn !== actorUsn) {
    throw new AppError('Only the buyer of this order can mark it as received.', 403, 'BUYER_ONLY');
  }
  if (['COMPLETED', 'CANCELLED', 'REFUNDED', 'DISPUTED'].includes(order.order_status)) {
    throw new AppError(`Cannot mark order as received in status ${order.order_status}`, 409);
  }
  if (order.payment_status !== 'VERIFIED') {
    throw new AppError('Payment must be verified before confirming receipt.', 409);
  }

  const [txRows] = await conn.execute(
    `SELECT * FROM jpvm_transactions WHERE order_id = ? AND transaction_type = 'LOCK' FOR UPDATE`,
    [order.order_id]
  );
  if (!txRows.length) {
    throw new AppError('Locked JPVM transaction not found for this order.', 409);
  }
  const tx = txRows[0];
  if (tx.transaction_status === 'DISPUTED') {
    throw new AppError('Order is under dispute and cannot be settled until resolved.', 409);
  }
  if (!['AWAITING_BUYER_CONFIRMATION', 'AWAITING_DELIVERY'].includes(tx.transaction_status)) {
    throw new AppError(`Order settlement already processed (status: ${tx.transaction_status}).`, 409);
  }

  const tokenCost = Number(tx.token_amount);
  const ordered = [order.buyer_usn, order.seller_usn].sort();
  await conn.execute(`SELECT usn FROM jpvm_wallets WHERE usn IN (?, ?) ORDER BY usn ASC FOR UPDATE`, ordered);

  const [buyerWallet] = await conn.execute(`SELECT locked_balance FROM jpvm_wallets WHERE usn = ?`, [order.buyer_usn]);
  if (!buyerWallet.length || Number(buyerWallet[0].locked_balance) < tokenCost) {
    throw new AppError('Insufficient locked balance for settlement.', 409);
  }

  await conn.execute(
    `UPDATE jpvm_wallets SET locked_balance = locked_balance - ? WHERE usn = ?`,
    [tokenCost, order.buyer_usn]
  );
  await conn.execute(
    `UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE usn = ?`,
    [tokenCost, order.seller_usn]
  );

  await conn.execute(
    `UPDATE jpvm_transactions
     SET transaction_status = 'COMPLETED', notes = ?
     WHERE transaction_id = ?`,
    [`Order #${order.order_id} settled (${tokenCost} T released to seller on buyer receipt)`, tx.transaction_id]
  );

  await conn.execute(
    `UPDATE payment_records
     SET payment_status = 'COMPLETED'
     WHERE order_id = ? AND payment_method = 'JPVM'`,
    [order.order_id]
  );

  await conn.execute(
    `UPDATE orders
     SET buyer_handover_confirmed = 1, order_status = 'COMPLETED'
     WHERE order_id = ?`,
    [order.order_id]
  );

  await conn.execute(`UPDATE users SET trust_score = trust_score + 10 WHERE usn IN (?, ?)`, [order.buyer_usn, order.seller_usn]);

  await recordTransactionLog(conn, {
    usn: order.seller_usn,
    actorUsn,
    actionType: 'JPVM_ORDER_SETTLED',
    entityType: 'orders',
    entityId: order.order_id,
    amountTokens: tokenCost,
    details: { transactionId: tx.transaction_id },
    ipAddress
  });

  const [fresh] = await conn.execute(`SELECT * FROM orders WHERE order_id = ?`, [order.order_id]);
  return fresh[0];
}

async function markOrderReceived(req, res, next) {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid order ID' });
    }

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT * FROM orders WHERE order_id = ? FOR UPDATE`, [orderId]);
      if (!rows.length) throw new AppError('Order not found', 404);
      const order = rows[0];
      if (order.payment_method !== 'TOKENS') {
        throw new AppError('Mark as Received is for JPVM token orders. Use handover confirmation for UPI/COD.', 400);
      }
      return settleJpvmOrderReceipt(conn, { order, actorUsn: req.user.usn, ipAddress: req.ip });
    });

    return res.json({ success: true, order: updated });
  } catch (err) {
    return next(err);
  }
}

async function cancelOrder(req, res, next) {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid order ID' });
    }

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT * FROM orders WHERE order_id = ? FOR UPDATE`, [orderId]);
      if (!rows.length) throw new AppError('Order not found', 404);
      const order = rows[0];

      if (order.buyer_usn !== req.user.usn && order.seller_usn !== req.user.usn) {
        throw new AppError('Forbidden', 403);
      }
      if (!['CREATED', 'PAYMENT_PENDING', 'HANDOVER_PENDING'].includes(order.order_status)) {
        throw new AppError(`Cannot cancel order in status ${order.order_status}`, 409);
      }

      let nextOrderStatus = 'CANCELLED';
      let nextPaymentStatus = order.payment_status;

      if (order.payment_method === 'TOKENS') {
        const [txRows] = await conn.execute(
          `SELECT * FROM jpvm_transactions WHERE order_id = ? AND transaction_type = 'LOCK' FOR UPDATE`,
          [orderId]
        );
        if (txRows.length) {
          const tx = txRows[0];
          if (tx.transaction_status === 'DISPUTED') {
            throw new AppError('Cannot cancel a disputed order. Resolve the dispute first.', 409);
          }
          if (['AWAITING_BUYER_CONFIRMATION', 'AWAITING_DELIVERY'].includes(tx.transaction_status)) {
            const tokenCost = Number(tx.token_amount);
            await conn.execute(`SELECT usn FROM jpvm_wallets WHERE usn = ? FOR UPDATE`, [order.buyer_usn]);
            const [bw] = await conn.execute(`SELECT locked_balance FROM jpvm_wallets WHERE usn = ?`, [order.buyer_usn]);
            if (Number(bw[0].locked_balance) < tokenCost) {
              throw new AppError('Locked token balance mismatch.', 409);
            }
            await conn.execute(
              `UPDATE jpvm_wallets SET locked_balance = locked_balance - ?, available_balance = available_balance + ? WHERE usn = ?`,
              [tokenCost, tokenCost, order.buyer_usn]
            );
            await conn.execute(
              `UPDATE jpvm_transactions SET transaction_status = 'REFUNDED', notes = ? WHERE transaction_id = ?`,
              [`Order #${orderId} cancelled — ${tokenCost} T refunded to buyer`, tx.transaction_id]
            );
            await conn.execute(
              `UPDATE payment_records SET payment_status = 'REFUNDED' WHERE order_id = ? AND payment_method = 'JPVM'`,
              [orderId]
            );
            nextOrderStatus = 'REFUNDED';
            nextPaymentStatus = 'REFUNDED';
          }
        }
      } else {
        await conn.execute(
          `UPDATE payment_records SET payment_status = 'CANCELLED' WHERE order_id = ?`,
          [orderId]
        );
      }

      // Restore product stock
      const [items] = await conn.execute(`SELECT product_id, quantity FROM order_items WHERE order_id = ?`, [orderId]);
      for (const it of items) {
        if (it.product_id) {
          await conn.execute(
            `UPDATE products
             SET stock = stock + ?, product_status = 'AVAILABLE'
             WHERE product_id = ?`,
            [it.quantity, it.product_id]
          );
        }
      }

      await conn.execute(
        `UPDATE orders SET order_status = ?, payment_status = ? WHERE order_id = ?`,
        [nextOrderStatus, nextPaymentStatus, orderId]
      );

      await recordTransactionLog(conn, {
        usn: order.buyer_usn,
        actorUsn: req.user.usn,
        actionType: 'ORDER_CANCELLED',
        entityType: 'orders',
        entityId: orderId,
        details: { paymentMethod: order.payment_method, nextOrderStatus },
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

/**
 * Campus handover confirmation (Part 9).
 * For JPVM TOKENS orders, buyer's confirmation settles the order directly.
 * For UPI/COD, preserves dual-party handover confirmation.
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

      if (order.payment_method === 'TOKENS') {
        return settleJpvmOrderReceipt(conn, { order, actorUsn: req.user.usn, ipAddress: req.ip });
      }

      const isBuyer = order.buyer_usn === req.user.usn;
      const isSeller = order.seller_usn === req.user.usn;
      if (!isBuyer && !isSeller) throw new AppError('Forbidden', 403);

      if (['CANCELLED', 'REFUNDED', 'COMPLETED', 'DISPUTED'].includes(order.order_status)) {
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
  confirmHandover,
  markOrderReceived,
  cancelOrder
};
