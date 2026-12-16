const express = require('express');
const { requireAuth, requireSeller } = require('../../middleware/authMiddleware');
const { uploadProductFiles } = require('../../middleware/uploadMiddleware');
const {
  createProduct,
  getProducts,
  getMyListings,
  getProductById,
  updateProduct,
  deleteProduct
} = require('./productController');

const router = express.Router();

router.post('/', requireAuth, requireSeller, uploadProductFiles, createProduct);
router.get('/', getProducts);
router.get('/my-listings', requireAuth, requireSeller, getMyListings);
router.get('/:id', getProductById);
router.put('/:id', requireAuth, requireSeller, uploadProductFiles, updateProduct);
router.delete('/:id', requireAuth, requireSeller, deleteProduct);

module.exports = router;
