const express = require('express');
const { pool } = require('../../config/db');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

router.get('/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid product ID' });
    }

    const [prodRows] = await pool.execute('SELECT seller_usn FROM products WHERE product_id = ?', [productId]);
    if (!prodRows.length) return res.status(404).json({ success: false, error: 'Product not found' });

    const [rows] = await pool.execute(
      `SELECT m.*, u.name AS sender_name
       FROM product_messages m
       JOIN users u ON u.usn = m.sender_usn
       WHERE m.product_id = ?
         AND (m.sender_usn = ? OR m.receiver_usn = ?)
       ORDER BY m.created_at ASC, m.message_id ASC`,
      [productId, req.user.usn, req.user.usn]
    );

    const messages = rows.map((m) => ({
      ...m,
      sender_id: m.sender_usn
    }));
    return res.json({ success: true, messages });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const text = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!Number.isInteger(productId) || productId <= 0 || !text) {
      return res.status(400).json({ success: false, error: 'Product ID and message text are required' });
    }

    const [prodRows] = await pool.execute('SELECT seller_usn FROM products WHERE product_id = ?', [productId]);
    if (!prodRows.length) return res.status(404).json({ success: false, error: 'Product not found' });

    const sellerUsn = prodRows[0].seller_usn;
    const receiverUsn = req.body.receiver_usn && sellerUsn === req.user.usn
      ? String(req.body.receiver_usn).trim().toUpperCase()
      : sellerUsn;

    if (receiverUsn === req.user.usn) {
      return res.status(400).json({ success: false, error: 'Cannot send a message to yourself without a recipient.' });
    }

    const [ins] = await pool.execute(
      `INSERT INTO product_messages (product_id, sender_usn, receiver_usn, message)
       VALUES (?, ?, ?, ?)`,
      [productId, req.user.usn, receiverUsn, text.slice(0, 1000)]
    );

    return res.status(201).json({
      success: true,
      message: {
        message_id: ins.insertId,
        product_id: productId,
        sender_usn: req.user.usn,
        sender_id: req.user.usn,
        receiver_usn: receiverUsn,
        sender_name: req.user.name,
        message: text.slice(0, 1000)
      }
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
