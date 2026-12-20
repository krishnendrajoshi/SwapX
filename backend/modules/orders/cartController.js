const { pool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorMiddleware');

async function buildCartResponse(buyerUsn, connOrPool = pool) {
  const [rows] = await connOrPool.execute(
    `SELECT ci.cart_item_id, ci.product_id, ci.quantity, ci.seller_usn,
            p.product_name AS title, p.listed_price AS price, p.stock, p.image_url AS imageUrl,
            p.product_status, u.name AS sellerName, COALESCE(sp.upi_id, u.upi_id) AS sellerUpiId
     FROM cart_items ci
     JOIN products p ON p.product_id = ci.product_id
     JOIN users u ON u.usn = ci.seller_usn
     LEFT JOIN seller_profiles sp ON sp.usn = ci.seller_usn
     WHERE ci.buyer_usn = ?
     ORDER BY ci.created_at ASC`,
    [buyerUsn]
  );

  if (!rows.length) {
    return {
      sellerId: null,
      sellerUsn: null,
      sellerName: null,
      sellerUpiId: null,
      items: [],
      totalAmount: 0,
      itemCount: 0
    };
  }

  let totalAmount = 0;
  let itemCount = 0;
  const items = rows.map((r) => {
    const unitPrice = Number(r.price);
    const qty = Number(r.quantity);
    const subtotal = Number((unitPrice * qty).toFixed(2));
    totalAmount += subtotal;
    itemCount += qty;
    return {
      productId: r.product_id,
      title: r.title,
      price: unitPrice,
      stock: Number(r.stock),
      quantity: qty,
      subtotal,
      imageUrl: r.imageUrl
    };
  });

  return {
    sellerId: rows[0].seller_usn,
    sellerUsn: rows[0].seller_usn,
    sellerName: rows[0].sellerName,
    sellerUpiId: rows[0].sellerUpiId || null,
    items,
    totalAmount: Number(totalAmount.toFixed(2)),
    itemCount
  };
}

async function getCart(req, res, next) {
  try {
    const cart = await buildCartResponse(req.user.usn);
    return res.json({ success: true, ...cart });
  } catch (err) {
    return next(err);
  }
}

async function addToCart(req, res, next) {
  try {
    const buyerUsn = req.user.usn;
    const productId = Number(req.body.productId || req.body.product_id);
    const quantity = Number(req.body.quantity || 1);
    const clearExisting = Boolean(req.body.clearExisting);

    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      return res.status(400).json({ success: false, error: 'Valid productId and quantity >= 1 required' });
    }

    const cart = await withTransaction(async (conn) => {
      const [prodRows] = await conn.execute(
        `SELECT p.*, u.name AS seller_name
         FROM products p
         JOIN users u ON u.usn = p.seller_usn
         WHERE p.product_id = ? FOR UPDATE`,
        [productId]
      );
      if (!prodRows.length) throw new AppError('Product not found', 404);
      const product = prodRows[0];

      if (product.seller_usn === buyerUsn) {
        throw new AppError('You cannot add your own product to your cart', 400);
      }
      if ((product.moderation_status || 'ACTIVE') !== 'ACTIVE') {
        throw new AppError('This product has been hidden or removed by an administrator and cannot be purchased.', 409);
      }
      if (product.product_status !== 'AVAILABLE' || Number(product.stock) < quantity) {
        throw new AppError('Product is out of stock or unavailable', 409);
      }

      const [existingCart] = await conn.execute(
        `SELECT ci.seller_usn, u.name AS seller_name
         FROM cart_items ci
         JOIN users u ON u.usn = ci.seller_usn
         WHERE ci.buyer_usn = ?
         LIMIT 1`,
        [buyerUsn]
      );

      if (existingCart.length && existingCart[0].seller_usn !== product.seller_usn) {
        if (!clearExisting) {
          const err = new AppError('Cart contains items from another seller', 409, 'DIFFERENT_SELLER');
          err.extra = {
            existingSellerName: existingCart[0].seller_name,
            newSellerName: product.seller_name
          };
          throw err;
        }
        await conn.execute(`DELETE FROM cart_items WHERE buyer_usn = ?`, [buyerUsn]);
      }

      const [sameItem] = await conn.execute(
        `SELECT quantity FROM cart_items WHERE buyer_usn = ? AND product_id = ?`,
        [buyerUsn, productId]
      );
      const newQty = (sameItem.length ? Number(sameItem[0].quantity) : 0) + quantity;
      if (newQty > Number(product.stock)) {
        throw new AppError(`Only ${product.stock} available in stock`, 400);
      }

      await conn.execute(
        `INSERT INTO cart_items (buyer_usn, product_id, seller_usn, quantity)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE quantity = ?`,
        [buyerUsn, productId, product.seller_usn, newQty, newQty]
      );

      return buildCartResponse(buyerUsn, conn);
    });

    return res.json({ success: true, ...cart });
  } catch (err) {
    return next(err);
  }
}

async function updateCartItem(req, res, next) {
  try {
    const buyerUsn = req.user.usn;
    const productId = Number(req.params.productId);
    const quantity = Number(req.body.quantity);
    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity < 1) {
      return res.status(400).json({ success: false, error: 'Invalid productId or quantity (must be >= 1)' });
    }

    const cart = await withTransaction(async (conn) => {
      const [prodRows] = await conn.execute(
        `SELECT stock, product_status, moderation_status FROM products WHERE product_id = ? FOR UPDATE`,
        [productId]
      );
      if (!prodRows.length) throw new AppError('Product not found', 404);
      const product = prodRows[0];
      if ((product.moderation_status || 'ACTIVE') !== 'ACTIVE') {
        throw new AppError('This product has been hidden or removed by an administrator and cannot be purchased.', 409);
      }
      if (product.product_status !== 'AVAILABLE') {
        throw new AppError('Product is no longer available', 409);
      }
      if (quantity > Number(product.stock)) {
        throw new AppError(`Only ${product.stock} available in stock`, 400);
      }
      const [upd] = await conn.execute(
        `UPDATE cart_items SET quantity = ? WHERE buyer_usn = ? AND product_id = ?`,
        [quantity, buyerUsn, productId]
      );
      if (!upd.affectedRows) {
        throw new AppError('Item not found in cart', 404);
      }
      return buildCartResponse(buyerUsn, conn);
    });

    return res.json({ success: true, ...cart });
  } catch (err) {
    return next(err);
  }
}

async function removeCartItem(req, res, next) {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid productId' });
    }
    await pool.execute(`DELETE FROM cart_items WHERE buyer_usn = ? AND product_id = ?`, [req.user.usn, productId]);
    const cart = await buildCartResponse(req.user.usn);
    return res.json({ success: true, ...cart });
  } catch (err) {
    return next(err);
  }
}

async function clearCart(req, res, next) {
  try {
    await pool.execute(`DELETE FROM cart_items WHERE buyer_usn = ?`, [req.user.usn]);
    const cart = await buildCartResponse(req.user.usn);
    return res.json({ success: true, ...cart });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  buildCartResponse,
  getCart,
  addToCart,
  updateCartItem,
  removeCartItem,
  clearCart
};
