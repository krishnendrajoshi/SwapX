const express = require('express');
const { requireAuth, requireAdmin } = require('../../middleware/authMiddleware');
const adminController = require('./adminController');

const router = express.Router();

// All admin routes strictly enforce authentication and administrator role
router.use(requireAuth);
router.use(requireAdmin);

// Overview
router.get('/overview', adminController.getOverview);

// User Management
router.get('/users', adminController.listUsers);
router.get('/users/:usn', adminController.getUserDetails);
router.patch('/users/:usn/suspend', adminController.suspendUser);
router.patch('/users/:usn/reactivate', adminController.reactivateUser);
router.post('/users/:usn/anonymize', adminController.anonymizeUser);
router.delete('/users/:usn', adminController.deleteUser);

// Legacy student endpoints preserved for backwards compatibility
router.get('/students', adminController.listStudentsLegacy);
router.patch('/students/:usn/trust-score', adminController.updateTrustScore);

// Product Management
router.get('/products', adminController.listProducts);
router.get('/products/:id', adminController.getProductDetails);
router.patch('/products/:id/moderate', adminController.moderateProduct);

// Order Monitoring (read-only oversight; no generic hard-delete)
router.get('/orders', adminController.listOrders);
router.get('/orders/:id', adminController.getOrderDetails);

// PDF & File Management
router.get('/files', adminController.listFiles);
router.get('/files/:id/preview', adminController.previewFile);
router.delete('/files/:id', adminController.deleteFile);

// Tutor Management
router.get('/tutors', adminController.listTutors);
router.get('/tutors/:id', adminController.getTutorDetails);
router.patch('/tutors/:id/moderate', adminController.moderateTutor);

// Wallets, Transactions, Disputes & Audit Logs
router.get('/wallets', adminController.listWallets);
router.get('/transactions', adminController.listTransactions);
router.get('/disputes', adminController.listDisputes);
router.post('/disputes/:disputeId/resolve', adminController.resolveDispute);
router.get('/logs', adminController.listLegacyLogs);
router.get('/audit-logs', adminController.listAuditLogs);

module.exports = router;
