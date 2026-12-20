const { pool, withTransaction } = require('../../config/db');
const { safeDeleteLocalFile, recordFileMetadata } = require('../../middleware/uploadMiddleware');

const VALID_PRODUCT_TYPES = new Set(['SELL', 'LEND']);
const VALID_PRODUCT_STATUSES = new Set(['AVAILABLE', 'RESERVED', 'SOLD', 'LENT']);
const BLOCKED_DELETE_STATUSES = new Set(['RESERVED', 'SOLD', 'LENT']);

/**
 * Clean API adapter mapping Product ZIP DB columns to both canonical & frontend-expected fields.
 */
function formatProduct(row) {
  if (!row) return null;
  const moderationStatus = row.moderation_status || 'ACTIVE';
  const isActive = row.product_status === 'AVAILABLE' && Number(row.stock ?? 1) > 0 && moderationStatus === 'ACTIVE';
  return {
    // Canonical Product ZIP fields
    product_id: row.product_id,
    seller_usn: row.seller_usn,
    product_name: row.product_name,
    category: row.category,
    product_type: row.product_type,
    listed_price: Number(row.listed_price),
    stock: Number(row.stock ?? 1),
    product_status: row.product_status,
    moderation_status: moderationStatus,
    moderation_reason: row.moderation_reason || null,
    product_description: row.product_description,
    image_url: row.image_url,
    notes_pdf_url: row.notes_pdf_url,
    created_at: row.created_at,
    seller_name: row.seller_name || null,
    seller_dept: row.seller_dept || null,
    seller_sem: row.seller_sem || null,
    seller_trust_score: row.seller_trust_score !== undefined ? Number(row.seller_trust_score) : undefined,
    // Frontend adapter aliases (Part 6)
    id: row.product_id,
    title: row.product_name,
    price: Number(row.listed_price),
    description: row.product_description || '',
    status: isActive
      ? 'AVAILABLE'
      : (row.product_status === 'AVAILABLE' && Number(row.stock ?? 0) <= 0 ? 'OUT_OF_STOCK' : row.product_status),
    isPurchasable: isActive,
    seller_id: row.seller_usn
  };
}

const cleanupRequestFiles = async (files) => {
  if (!files) return;
  const targets = [];
  if (files.image && files.image[0]) targets.push(files.image[0].path);
  if (files.notesPdf && files.notesPdf[0]) targets.push(files.notesPdf[0].path);
  await Promise.all(targets.map(safeDeleteLocalFile));
};

const getUploadedFiles = (files) => {
  const imageFile = files && files.image && files.image[0];
  const pdfFile = files && files.notesPdf && files.notesPdf[0];
  return {
    imageFile,
    pdfFile,
    imageUrl: imageFile ? `/uploads/images/${imageFile.filename}` : null,
    notesPdfUrl: pdfFile ? `/uploads/pdfs/${pdfFile.filename}` : null
  };
};

const parsePositiveId = (rawId) => {
  if (!/^\d+$/.test(String(rawId))) return null;
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseNonNegativePrice = (rawPrice) => {
  if (rawPrice === undefined || rawPrice === null || String(rawPrice).trim() === '') return null;
  const num = Number(rawPrice);
  if (!Number.isFinite(num) || num < 0) return null;
  return Number(num.toFixed(2));
};

const parseStock = (rawStock, fallback = 1) => {
  if (rawStock === undefined || rawStock === null || String(rawStock).trim() === '') return fallback;
  const num = Number(rawStock);
  if (!Number.isInteger(num) || num < 0) return null;
  return num;
};

const createProduct = async (req, res) => {
  try {
    const sellerUsn = req.user.usn;
    const body = req.body || {};

    // Accept both Product ZIP fields (product_name, listed_price) and Frontend fields (title, price)
    const rawName = body.product_name !== undefined ? body.product_name : body.title;
    const rawPrice = body.listed_price !== undefined ? body.listed_price : body.price;
    const rawDesc = body.product_description !== undefined ? body.product_description : body.description;
    const rawType = body.product_type !== undefined ? body.product_type : 'SELL';
    const parsedStock = parseStock(body.stock, 1);

    const trimmedName = typeof rawName === 'string' ? rawName.trim() : '';
    const trimmedCategory = typeof body.category === 'string' ? body.category.trim() : '';
    const normalizedType = typeof rawType === 'string' ? rawType.trim().toUpperCase() : 'SELL';
    const parsedPrice = parseNonNegativePrice(rawPrice);

    if (!trimmedName || !trimmedCategory || !VALID_PRODUCT_TYPES.has(normalizedType) || parsedPrice === null || parsedStock === null || parsedStock < 1) {
      await cleanupRequestFiles(req.files);
      return res.status(400).json({
        success: false,
        error: 'Invalid input. Required: title/product_name, category, non-negative price, and stock >= 1.'
      });
    }

    const { imageFile, pdfFile, imageUrl, notesPdfUrl } = getUploadedFiles(req.files);
    const description = typeof rawDesc === 'string' && rawDesc.trim() !== '' ? rawDesc.trim() : null;

    const createdRow = await withTransaction(async (conn) => {
      const [insertResult] = await conn.execute(
        `INSERT INTO products
          (seller_usn, product_name, category, product_type, listed_price, stock, product_description, image_url, notes_pdf_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sellerUsn, trimmedName, trimmedCategory, normalizedType, parsedPrice, parsedStock, description, imageUrl, notesPdfUrl]
      );

      const productId = insertResult.insertId;

      if (imageFile) {
        await recordFileMetadata(conn, {
          ownerUsn: sellerUsn,
          entityType: 'PRODUCT_IMAGE',
          entityId: productId,
          storageKey: `images/${imageFile.filename}`,
          fileUrl: imageUrl,
          mimeType: imageFile.mimetype,
          fileSize: imageFile.size
        });
      }
      if (pdfFile) {
        await recordFileMetadata(conn, {
          ownerUsn: sellerUsn,
          entityType: 'PRODUCT_PDF',
          entityId: productId,
          storageKey: `pdfs/${pdfFile.filename}`,
          fileUrl: notesPdfUrl,
          mimeType: pdfFile.mimetype,
          fileSize: pdfFile.size
        });
      }

      const [rows] = await conn.execute(
        `SELECT p.*, u.name AS seller_name, u.dept AS seller_dept, u.semester AS seller_sem, u.trust_score AS seller_trust_score
         FROM products p
         JOIN users u ON u.usn = p.seller_usn
         WHERE p.product_id = ?`,
        [productId]
      );
      return rows[0];
    });

    const formatted = formatProduct(createdRow);
    return res.status(201).json({ ...formatted, product: formatted });
  } catch (err) {
    await cleanupRequestFiles(req.files);
    console.error('Error creating product:', err);
    return res.status(500).json({ success: false, error: 'Failed to create product.' });
  }
};

const getProducts = async (req, res) => {
  try {
    const { category, type, status, search } = req.query;
    const conditions = ["p.moderation_status = 'ACTIVE'", 'u.is_active = 1'];
    const params = [];

    if (typeof category === 'string' && category.trim() !== '' && category.trim() !== 'All') {
      conditions.push('p.category = ?');
      params.push(category.trim());
    }
    if (typeof type === 'string' && type.trim() !== '') {
      conditions.push('p.product_type = ?');
      params.push(type.trim().toUpperCase());
    }

    const normalizedStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
    if (!normalizedStatus) {
      conditions.push('p.product_status = ?');
      params.push('AVAILABLE');
    } else if (normalizedStatus !== 'ALL') {
      conditions.push('p.product_status = ?');
      params.push(normalizedStatus);
    }

    if (typeof search === 'string' && search.trim() !== '') {
      const term = `%${search.trim()}%`;
      conditions.push('(p.product_name LIKE ? OR p.product_description LIKE ? OR u.name LIKE ?)');
      params.push(term, term, term);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [rows] = await pool.execute(
      `SELECT p.*, u.name AS seller_name, u.dept AS seller_dept, u.semester AS seller_sem, u.trust_score AS seller_trust_score
       FROM products p
       INNER JOIN users u ON p.seller_usn = u.usn
       ${whereClause}
       ORDER BY p.created_at DESC`,
      params
    );

    const formatted = rows.map(formatProduct);
    return res.status(200).json({ success: true, products: formatted, data: formatted });
  } catch (err) {
    console.error('Error fetching products:', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch products.' });
  }
};

const getMyListings = async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT p.*, u.name AS seller_name, u.dept AS seller_dept, u.semester AS seller_sem, u.trust_score AS seller_trust_score
       FROM products p
       INNER JOIN users u ON p.seller_usn = u.usn
       WHERE p.seller_usn = ?
       ORDER BY p.created_at DESC`,
      [req.user.usn]
    );
    const formatted = rows.map(formatProduct);
    return res.status(200).json({ success: true, products: formatted });
  } catch (err) {
    console.error('Error fetching user listings:', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch your listings.' });
  }
};

const getProductById = async (req, res) => {
  try {
    const productId = parsePositiveId(req.params.id);
    if (!productId) {
      return res.status(400).json({ success: false, error: 'Invalid product ID.' });
    }

    const [rows] = await pool.execute(
      `SELECT p.*, u.name AS seller_name, u.dept AS seller_dept, u.semester AS seller_sem, u.trust_score AS seller_trust_score
       FROM products p
       INNER JOIN users u ON p.seller_usn = u.usn
       WHERE p.product_id = ?`,
      [productId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Product not found.' });
    }

    const formatted = formatProduct(rows[0]);
    return res.status(200).json({ ...formatted, product: formatted });
  } catch (err) {
    console.error('Error fetching product by ID:', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch product details.' });
  }
};

const updateProduct = async (req, res) => {
  try {
    const productId = parsePositiveId(req.params.id);
    if (!productId) {
      await cleanupRequestFiles(req.files);
      return res.status(400).json({ success: false, error: 'Invalid product ID.' });
    }

    const [existingRows] = await pool.execute('SELECT * FROM products WHERE product_id = ?', [productId]);
    if (existingRows.length === 0) {
      await cleanupRequestFiles(req.files);
      return res.status(404).json({ success: false, error: 'Product not found.' });
    }

    const existing = existingRows[0];
    if (existing.seller_usn !== req.user.usn) {
      await cleanupRequestFiles(req.files);
      return res.status(403).json({ success: false, error: 'Forbidden. You do not own this product.' });
    }

    const body = req.body || {};
    const rawName = body.product_name !== undefined ? body.product_name : body.title;
    const rawPrice = body.listed_price !== undefined ? body.listed_price : body.price;
    const rawDesc = body.product_description !== undefined ? body.product_description : body.description;

    const updatedName = rawName !== undefined
      ? (typeof rawName === 'string' ? rawName.trim() : '')
      : existing.product_name;
    const updatedCategory = body.category !== undefined
      ? (typeof body.category === 'string' ? body.category.trim() : '')
      : existing.category;
    const updatedType = body.product_type !== undefined
      ? (typeof body.product_type === 'string' ? body.product_type.trim().toUpperCase() : '')
      : existing.product_type;
    const updatedStatus = body.product_status !== undefined
      ? (typeof body.product_status === 'string' ? body.product_status.trim().toUpperCase() : '')
      : existing.product_status;
    const updatedPrice = rawPrice !== undefined
      ? parseNonNegativePrice(rawPrice)
      : Number(existing.listed_price);
    const updatedStock = body.stock !== undefined
      ? parseStock(body.stock, existing.stock)
      : Number(existing.stock);

    if (
      !updatedName ||
      !updatedCategory ||
      !VALID_PRODUCT_TYPES.has(updatedType) ||
      !VALID_PRODUCT_STATUSES.has(updatedStatus) ||
      updatedPrice === null ||
      updatedStock === null
    ) {
      await cleanupRequestFiles(req.files);
      return res.status(400).json({ success: false, error: 'Invalid update values.' });
    }

    if (existing.product_status === 'RESERVED' && updatedStatus === 'AVAILABLE') {
      const [confirmedOffers] = await pool.execute(
        `SELECT offer_id FROM product_offers WHERE product_id = ? AND offer_status = 'CONFIRMED' LIMIT 1`,
        [productId]
      );
      if (confirmedOffers.length > 0) {
        await cleanupRequestFiles(req.files);
        return res.status(409).json({
          success: false,
          error: 'Cannot mark product AVAILABLE while an accepted offer is awaiting checkout.'
        });
      }
    }

    const updatedDescription = rawDesc !== undefined
      ? (typeof rawDesc === 'string' && rawDesc.trim() !== '' ? rawDesc.trim() : null)
      : existing.product_description;

    const { imageFile, pdfFile, imageUrl: newImageUrl, notesPdfUrl: newPdfUrl } = getUploadedFiles(req.files);
    const updatedImageUrl = newImageUrl !== null ? newImageUrl : existing.image_url;
    const updatedPdfUrl = newPdfUrl !== null ? newPdfUrl : existing.notes_pdf_url;

    await withTransaction(async (conn) => {
      await conn.execute(
        `UPDATE products
         SET product_name = ?, category = ?, product_type = ?, listed_price = ?, stock = ?,
             product_status = ?, product_description = ?, image_url = ?, notes_pdf_url = ?
         WHERE product_id = ? AND seller_usn = ?`,
        [
          updatedName, updatedCategory, updatedType, updatedPrice, updatedStock,
          updatedStatus, updatedDescription, updatedImageUrl, updatedPdfUrl,
          productId, req.user.usn
        ]
      );

      if (imageFile) {
        await recordFileMetadata(conn, {
          ownerUsn: req.user.usn,
          entityType: 'PRODUCT_IMAGE',
          entityId: productId,
          storageKey: `images/${imageFile.filename}`,
          fileUrl: newImageUrl,
          mimeType: imageFile.mimetype,
          fileSize: imageFile.size
        });
      }
      if (pdfFile) {
        await recordFileMetadata(conn, {
          ownerUsn: req.user.usn,
          entityType: 'PRODUCT_PDF',
          entityId: productId,
          storageKey: `pdfs/${pdfFile.filename}`,
          fileUrl: newPdfUrl,
          mimeType: pdfFile.mimetype,
          fileSize: pdfFile.size
        });
      }
    });

    if (newImageUrl && existing.image_url) await safeDeleteLocalFile(existing.image_url);
    if (newPdfUrl && existing.notes_pdf_url) await safeDeleteLocalFile(existing.notes_pdf_url);

    const [updatedRows] = await pool.execute(
      `SELECT p.*, u.name AS seller_name, u.dept AS seller_dept, u.semester AS seller_sem, u.trust_score AS seller_trust_score
       FROM products p
       JOIN users u ON u.usn = p.seller_usn
       WHERE p.product_id = ?`,
      [productId]
    );

    const formatted = formatProduct(updatedRows[0]);
    return res.status(200).json({ ...formatted, product: formatted });
  } catch (err) {
    await cleanupRequestFiles(req.files);
    console.error('Error updating product:', err);
    return res.status(500).json({ success: false, error: 'Failed to update product.' });
  }
};

const deleteProduct = async (req, res) => {
  try {
    const productId = parsePositiveId(req.params.id);
    if (!productId) {
      return res.status(400).json({ success: false, error: 'Invalid product ID.' });
    }

    const [existingRows] = await pool.execute(
      'SELECT product_id, seller_usn, product_status, image_url, notes_pdf_url FROM products WHERE product_id = ?',
      [productId]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ success: false, error: 'Product not found.' });
    }

    const existing = existingRows[0];
    if (existing.seller_usn !== req.user.usn) {
      return res.status(403).json({ success: false, error: 'Forbidden. You do not own this product.' });
    }
    if (BLOCKED_DELETE_STATUSES.has(existing.product_status)) {
      return res.status(409).json({
        success: false,
        error: `Cannot delete product while its status is ${existing.product_status}.`
      });
    }

    await pool.execute(
      'DELETE FROM products WHERE product_id = ? AND seller_usn = ?',
      [productId, req.user.usn]
    );

    await Promise.all([
      safeDeleteLocalFile(existing.image_url),
      safeDeleteLocalFile(existing.notes_pdf_url)
    ]);

    return res.status(200).json({ success: true, message: 'Product deleted successfully.' });
  } catch (err) {
    console.error('Error deleting product:', err);
    return res.status(500).json({ success: false, error: 'Failed to delete product.' });
  }
};

module.exports = {
  formatProduct,
  createProduct,
  getProducts,
  getMyListings,
  getProductById,
  updateProduct,
  deleteProduct
};
