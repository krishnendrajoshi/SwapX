const { pool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorMiddleware');

const parsePositiveId = (rawId) => {
  if (!/^\d+$/.test(String(rawId))) return null;
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parsePositivePrice = (rawPrice) => {
  if (rawPrice === undefined || rawPrice === null || String(rawPrice).trim() === '') return null;
  const num = Number(rawPrice);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Number(num.toFixed(2));
};

const getUserRoleForOffer = (offer, userUsn) => {
  if (offer.buyer_usn === userUsn) return 'BUYER';
  if (offer.seller_usn === userUsn) return 'SELLER';
  return null;
};

const submitOffer = async (req, res, next) => {
  try {
    const buyerUsn = req.user.usn;
    const productId = parsePositiveId(req.body.product_id);
    const offeredPrice = parsePositivePrice(req.body.offered_price);

    if (!productId || offeredPrice === null) {
      return res.status(400).json({ error: 'Invalid input. Provide product_id and offered_price > 0.' });
    }

    const [productRows] = await pool.execute('SELECT * FROM products WHERE product_id = ?', [productId]);
    if (productRows.length === 0) return res.status(404).json({ error: 'Product not found.' });

    const product = productRows[0];
    if ((product.moderation_status || 'ACTIVE') !== 'ACTIVE') {
      return res.status(409).json({ error: 'This product has been hidden or removed by an administrator.' });
    }
    if (product.product_status !== 'AVAILABLE' || Number(product.stock) < 1) {
      return res.status(400).json({ error: `Cannot place offer. Product is currently ${product.product_status}.` });
    }
    if (product.seller_usn === buyerUsn) {
      return res.status(400).json({ error: 'You cannot make an offer on your own item.' });
    }

    const [existingOffers] = await pool.execute(
      `SELECT offer_id FROM product_offers WHERE buyer_usn = ? AND product_id = ? AND offer_status = 'PENDING' LIMIT 1`,
      [buyerUsn, productId]
    );
    if (existingOffers.length > 0) {
      return res.status(409).json({ error: 'You already have an active offer on this item.' });
    }

    const [insertResult] = await pool.execute(
      `INSERT INTO product_offers
        (product_id, buyer_usn, seller_usn, negotiated_price, order_value, last_offered_by, offer_status)
       VALUES (?, ?, ?, ?, ?, 'BUYER', 'PENDING')`,
      [productId, buyerUsn, product.seller_usn, offeredPrice, offeredPrice]
    );

    const [createdRows] = await pool.execute('SELECT * FROM product_offers WHERE offer_id = ?', [insertResult.insertId]);
    return res.status(201).json({ ...createdRows[0], order_id: createdRows[0].offer_id });
  } catch (err) {
    return next(err);
  }
};

const directBuy = async (req, res, next) => {
  try {
    const buyerUsn = req.user.usn;
    const productId = parsePositiveId(req.body.product_id);
    if (!productId) return res.status(400).json({ error: 'Invalid product_id.' });

    const result = await withTransaction(async (conn) => {
      const [productRows] = await conn.execute('SELECT * FROM products WHERE product_id = ? FOR UPDATE', [productId]);
      if (productRows.length === 0) throw new AppError('Product not found.', 404);

      const product = productRows[0];
      if ((product.moderation_status || 'ACTIVE') !== 'ACTIVE') {
        throw new AppError('This product has been hidden or removed by an administrator.', 409);
      }
      if (product.product_status !== 'AVAILABLE' || Number(product.stock) < 1) {
        throw new AppError(`Product is already ${product.product_status}.`, 409);
      }
      if (product.seller_usn === buyerUsn) {
        throw new AppError('You cannot buy your own item.', 400);
      }

      const [insertResult] = await conn.execute(
        `INSERT INTO product_offers
          (product_id, buyer_usn, seller_usn, negotiated_price, order_value, last_offered_by, offer_status)
         VALUES (?, ?, ?, NULL, ?, 'BUYER', 'CONFIRMED')`,
        [productId, buyerUsn, product.seller_usn, product.listed_price]
      );

      await conn.execute("UPDATE products SET product_status = 'RESERVED' WHERE product_id = ?", [productId]);
      await conn.execute(
        "UPDATE product_offers SET offer_status = 'CANCELLED' WHERE product_id = ? AND offer_id != ? AND offer_status = 'PENDING'",
        [productId, insertResult.insertId]
      );

      return {
        message: 'Direct purchase confirmed. Proceed to payment.',
        offer_id: insertResult.insertId,
        order_id: insertResult.insertId,
        product_id: productId,
        order_value: Number(product.listed_price),
        order_status: 'CONFIRMED'
      };
    });

    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
};

const getMyOffers = async (req, res, next) => {
  try {
    const userUsn = req.user.usn;
    const [rows] = await pool.execute(
      `SELECT o.*, o.offer_id AS order_id, o.offer_status AS order_status,
              p.product_name, p.listed_price, p.product_type, p.product_status, p.image_url,
              buyer.name AS buyer_name, seller.name AS seller_name
       FROM product_offers o
       INNER JOIN products p ON o.product_id = p.product_id
       INNER JOIN users buyer ON o.buyer_usn = buyer.usn
       INNER JOIN users seller ON o.seller_usn = seller.usn
       WHERE o.buyer_usn = ? OR o.seller_usn = ?
       ORDER BY o.created_at DESC`,
      [userUsn, userUsn]
    );

    const enriched = rows.map((row) => {
      const userRole = getUserRoleForOffer(row, userUsn);
      const isMyTurn = row.offer_status === 'PENDING' && row.last_offered_by !== userRole;
      const actionActor = row.last_offered_by === 'BUYER' ? row.buyer_name : row.seller_name;
      let summary_message = `${actionActor} proposed ₹${Number(row.order_value).toFixed(2)} for ${row.product_name}`;
      if (row.offer_status === 'CONFIRMED') {
        summary_message = `Accepted at ₹${Number(row.order_value).toFixed(2)} — ready for checkout`;
      } else if (row.offer_status === 'COMPLETED') {
        summary_message = `Completed at ₹${Number(row.order_value).toFixed(2)}`;
      } else if (row.offer_status === 'CANCELLED') {
        summary_message = `Offer declined or cancelled`;
      }
      return { ...row, user_role: userRole, is_my_turn: isMyTurn, summary_message };
    });

    return res.status(200).json(enriched);
  } catch (err) {
    return next(err);
  }
};

const counterOffer = async (req, res, next) => {
  try {
    const offerId = parsePositiveId(req.params.orderId);
    const counterPrice = parsePositivePrice(req.body.counter_price);
    if (!offerId || counterPrice === null) {
      return res.status(400).json({ error: 'Invalid input. Provide a valid orderId and counter_price > 0.' });
    }

    const [rows] = await pool.execute('SELECT * FROM product_offers WHERE offer_id = ?', [offerId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Offer not found.' });

    const offer = rows[0];
    const userRole = getUserRoleForOffer(offer, req.user.usn);
    if (!userRole) return res.status(403).json({ error: 'Forbidden. You are not part of this offer.' });
    if (offer.offer_status !== 'PENDING') {
      return res.status(400).json({ error: `Cannot counter an offer with status ${offer.offer_status}.` });
    }
    if (offer.last_offered_by === userRole) {
      return res.status(400).json({ error: 'Waiting for the other party to respond.' });
    }

    const nextOfferedBy = offer.last_offered_by === 'BUYER' ? 'SELLER' : 'BUYER';
    await pool.execute(
      `UPDATE product_offers SET negotiated_price = ?, order_value = ?, last_offered_by = ? WHERE offer_id = ?`,
      [counterPrice, counterPrice, nextOfferedBy, offerId]
    );

    const [updatedRows] = await pool.execute('SELECT * FROM product_offers WHERE offer_id = ?', [offerId]);
    return res.status(200).json({ ...updatedRows[0], order_id: updatedRows[0].offer_id });
  } catch (err) {
    return next(err);
  }
};

const acceptOffer = async (req, res, next) => {
  try {
    const offerId = parsePositiveId(req.params.orderId);
    if (!offerId) return res.status(400).json({ error: 'Invalid orderId.' });

    const result = await withTransaction(async (conn) => {
      const [offerRows] = await conn.execute('SELECT * FROM product_offers WHERE offer_id = ? FOR UPDATE', [offerId]);
      if (offerRows.length === 0) throw new AppError('Offer not found.', 404);

      const offer = offerRows[0];
      const userRole = getUserRoleForOffer(offer, req.user.usn);
      if (!userRole) throw new AppError('Forbidden. You are not part of this offer.', 403);
      if (offer.offer_status !== 'PENDING') {
        throw new AppError(`Cannot accept an offer with status ${offer.offer_status}.`, 400);
      }
      if (offer.last_offered_by === userRole) {
        throw new AppError('Waiting for the other party to respond.', 400);
      }

      const [productRows] = await conn.execute('SELECT * FROM products WHERE product_id = ? FOR UPDATE', [offer.product_id]);
      if (productRows.length === 0) throw new AppError('Associated product not found.', 404);

      const product = productRows[0];
      if ((product.moderation_status || 'ACTIVE') !== 'ACTIVE') {
        throw new AppError('This product has been hidden or removed by an administrator.', 409);
      }
      if (product.product_status !== 'AVAILABLE') {
        throw new AppError(`Product is no longer available (${product.product_status}).`, 409);
      }

      await conn.execute("UPDATE product_offers SET offer_status = 'CONFIRMED' WHERE offer_id = ?", [offerId]);
      await conn.execute("UPDATE products SET product_status = 'RESERVED' WHERE product_id = ?", [offer.product_id]);
      await conn.execute(
        "UPDATE product_offers SET offer_status = 'CANCELLED' WHERE product_id = ? AND offer_id != ? AND offer_status = 'PENDING'",
        [offer.product_id, offerId]
      );

      return {
        message: 'Offer accepted and price locked. Proceed to payment.',
        offer_id: offerId,
        order_id: offerId,
        locked_price: Number(offer.order_value),
        order_status: 'CONFIRMED'
      };
    });

    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
};

const rejectOffer = async (req, res, next) => {
  try {
    const offerId = parsePositiveId(req.params.orderId);
    if (!offerId) return res.status(400).json({ error: 'Invalid orderId.' });

    const [rows] = await pool.execute('SELECT * FROM product_offers WHERE offer_id = ?', [offerId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Offer not found.' });

    const offer = rows[0];
    const userRole = getUserRoleForOffer(offer, req.user.usn);
    if (!userRole) return res.status(403).json({ error: 'Forbidden. You are not part of this offer.' });
    if (offer.offer_status !== 'PENDING') {
      return res.status(400).json({ error: `Cannot reject/cancel an offer with status ${offer.offer_status}.` });
    }

    await pool.execute("UPDATE product_offers SET offer_status = 'CANCELLED' WHERE offer_id = ?", [offerId]);
    return res.status(200).json({
      message: 'Offer rejected/cancelled',
      offer_id: offerId,
      order_id: offerId,
      order_status: 'CANCELLED'
    });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  submitOffer,
  directBuy,
  getMyOffers,
  counterOffer,
  acceptOffer,
  rejectOffer
};
