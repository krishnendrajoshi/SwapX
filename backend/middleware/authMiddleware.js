const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');
const { AppError } = require('./errorMiddleware');

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is not configured');
  }
  return secret;
}

/**
 * Canonical Login-issued JWT signing (Part 4).
 * Includes USN, email, id, and capability flags.
 */
function signAuthToken(user) {
  return jwt.sign(
    {
      usn: user.usn,
      email: user.email,
      id: user.id,
      name: user.name,
      isBuyer: Boolean(user.is_buyer),
      isSeller: Boolean(user.is_seller),
      isTutor: Boolean(user.is_tutor),
      isAdmin: Boolean(user.is_admin)
    },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

/**
 * Verifies the Login-issued JWT and attaches trusted DB user state to req.user.
 */
async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Not logged in. Authorization token missing.' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ success: false, error: 'Not logged in. Authorization token missing.' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret());
  } catch (err) {
    return res.status(401).json({ success: false, error: 'Session expired or invalid. Please log in again.' });
  }

  const usn = decoded.usn;
  if (!usn) {
    return res.status(401).json({ success: false, error: 'Invalid token claims: missing USN.' });
  }

  try {
    const [rows] = await pool.execute(
      `SELECT u.id, u.usn, u.email, u.name, u.semester, u.dept, u.dob,
              u.is_buyer, u.is_seller, u.is_tutor, u.is_admin, u.upi_id,
              u.profile_image, u.trust_score, u.is_active,
              sp.status AS seller_status, sp.mobile AS seller_mobile,
              sp.address AS seller_address, sp.upi_id AS seller_upi_id
       FROM users u
       LEFT JOIN seller_profiles sp ON sp.usn = u.usn
       WHERE u.usn = ?
       LIMIT 1`,
      [usn]
    );

    if (!rows.length) {
      return res.status(401).json({ success: false, error: 'Account not found.' });
    }

    const u = rows[0];
    if (!u.is_active) {
      return res.status(403).json({ success: false, error: 'Account is deactivated.' });
    }

    req.user = {
      id: u.id,
      usn: u.usn,
      email: u.email,
      name: u.name,
      semester: u.semester,
      dept: u.dept,
      dob: u.dob,
      isBuyer: Boolean(u.is_buyer),
      isSeller: Boolean(u.is_seller) && u.seller_status !== 'SUSPENDED',
      isTutor: Boolean(u.is_tutor),
      isAdmin: Boolean(u.is_admin),
      upiId: u.seller_upi_id || u.upi_id || null,
      profileImage: u.profile_image || null,
      trustScore: Number(u.trust_score || 0),
      hasSellerProfile: Boolean(u.seller_status === 'ACTIVE')
    };
    req.userId = u.id;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Enforces verified seller onboarding in DB (Part 5).
 */
function requireSeller(req, res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required', 401));
  }
  if (!req.user.isSeller || !req.user.hasSellerProfile) {
    return next(new AppError('Seller onboarding required. Complete your seller profile with a valid UPI ID first.', 403, 'SELLER_REQUIRED'));
  }
  return next();
}

function requireTutor(req, res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required', 401));
  }
  if (!req.user.isTutor) {
    return next(new AppError('Tutor profile required. Activate tutor capability first.', 403, 'TUTOR_REQUIRED'));
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required', 401));
  }
  if (!req.user.isAdmin) {
    return next(new AppError('Forbidden: administrator access required', 403, 'ADMIN_REQUIRED'));
  }
  return next();
}

module.exports = {
  signAuthToken,
  requireAuth,
  requireSeller,
  requireTutor,
  requireAdmin
};
