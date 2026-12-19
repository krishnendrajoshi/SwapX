const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../../config/db');
const { signAuthToken } = require('../../middleware/authMiddleware');
const { safeDeleteLocalFile, recordFileMetadata } = require('../../middleware/uploadMiddleware');
const { EMAIL_REGEX, USN_REGEX, UPI_REGEX } = require('../../utils/validationUtils');
const { grantStarterTokensOnce } = require('../wallet/walletService');

const DEPTS = ['CSE', 'ECE', 'EEE', 'ME', 'CV', 'BT', 'Other'];

function validDob(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T00:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  return d < new Date() && d.getUTCFullYear() >= 1950;
}

function checkSignup(b) {
  const role = b.role || 'buyer';
  if (!['buyer', 'seller', 'tutor'].includes(role)) return 'Invalid role';
  if (!EMAIL_REGEX.test((b.email || '').trim())) return 'Use your college email ending in @kletech.ac.in';
  if (!(b.name || '').trim()) return 'Name is required';
  if (!USN_REGEX.test((b.usn || '').trim().toUpperCase())) return 'Enter a valid USN (10-15 letters/digits)';
  const sem = Number(b.semester);
  if (!Number.isInteger(sem) || sem < 1 || sem > 8) return 'Select a semester (1-8)';
  if (!DEPTS.includes(b.dept)) return 'Select a department';
  if (!validDob(b.dob)) return 'Enter a valid date of birth';
  if (!b.password || b.password.length < 8) return 'Password must be at least 8 characters';
  if (role === 'seller' && !UPI_REGEX.test((b.upi_id || '').trim())) {
    return 'Enter a valid UPI ID (like name@bank)';
  }
  if (role === 'tutor') {
    if (!(b.subjects || '').trim()) return 'Enter at least one subject you can teach.';
    if (!(b.bio || '').trim() || b.bio.trim().length < 10) return 'Enter a tutor bio (at least 10 characters).';
    if (!(b.preferred_location || '').trim()) return 'Enter your preferred offline campus location.';
    const tokens = Number(b.tokens_per_session);
    if (!Number.isInteger(tokens) || tokens < 1) return 'Enter a valid token charge per session.';
    if (!Array.isArray(b.availability) || b.availability.length === 0) {
      return 'Add at least one available day and time slot.';
    }
  }
  return null;
}

function publicUser(u, sellerProfile = null) {
  return {
    id: u.id,
    usn: u.usn,
    name: u.name,
    email: u.email,
    semester: u.semester,
    dept: u.dept,
    dob: u.dob,
    isBuyer: Boolean(u.is_buyer),
    isSeller: Boolean(u.is_seller),
    isTutor: Boolean(u.is_tutor),
    isAdmin: Boolean(u.is_admin),
    upiId: (sellerProfile && sellerProfile.upi_id) || u.upi_id || null,
    profileImage: u.profile_image || null,
    trustScore: Number(u.trust_score || 0),
    sellerProfile: sellerProfile || null
  };
}

async function signup(req, res) {
  try {
    const b = req.body || {};
    const role = b.role || 'buyer';
    const err = checkSignup({ ...b, role });
    if (err) return res.status(400).json({ success: false, error: err });

    const usn = b.usn.trim().toUpperCase();
    const email = b.email.trim().toLowerCase();
    const name = b.name.trim();
    const upiId = b.upi_id && UPI_REGEX.test(b.upi_id.trim()) ? b.upi_id.trim() : null;

    const [dupe] = await pool.execute(
      'SELECT usn, email FROM users WHERE usn = ? OR email = ?',
      [usn, email]
    );
    if (dupe.length) {
      const msg = dupe[0].usn === usn
        ? 'This USN is already registered. Log in instead (you can add other capabilities after logging in).'
        : 'This email is already registered.';
      return res.status(409).json({ success: false, error: msg });
    }

    const hash = await bcrypt.hash(b.password, 10);

    const created = await withTransaction(async (conn) => {
      // Every user is a buyer by default (Part 4).
      const isBuyer = 1;
      const isSeller = role === 'seller' ? 1 : 0;
      const isTutor = role === 'tutor' ? 1 : 0;

      await conn.execute(
        `INSERT INTO users
          (usn, email, name, semester, dept, dob, password_hash, is_buyer, is_seller, is_tutor, is_admin, upi_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [usn, email, name, Number(b.semester), b.dept, b.dob, hash, isBuyer, isSeller, isTutor, upiId]
      );

      // Provision wallet + 50-token starter grant once
      await grantStarterTokensOnce(conn, usn);

      // Seller onboarding profile
      if (isSeller && upiId) {
        await conn.execute(
          `INSERT INTO seller_profiles (usn, mobile, address, upi_id, status)
           VALUES (?, ?, ?, ?, 'ACTIVE')`,
          [usn, b.mobile ? String(b.mobile).trim() : null, b.address ? String(b.address).trim() : null, upiId]
        );
        await conn.execute(
          `INSERT INTO user_payment_details (usn, upi_id, payee_name)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE upi_id = VALUES(upi_id), payee_name = VALUES(payee_name)`,
          [usn, upiId, name]
        );
      }

      // Tutor listing + availability
      if (isTutor) {
        const subjectsArr = String(b.subjects)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const [tutorRes] = await conn.execute(
          `INSERT INTO tutor_listings
            (tutor_usn, subjects, bio, experience, preferred_location, session_duration_minutes, tokens_per_session, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
          [
            usn,
            JSON.stringify(subjectsArr),
            b.bio.trim(),
            b.experience ? b.experience.trim() : null,
            b.preferred_location.trim(),
            Number(b.session_duration_minutes || 60),
            Number(b.tokens_per_session)
          ]
        );
        const tutorId = tutorRes.insertId;
        for (const slot of b.availability) {
          if (slot && slot.day_of_week && slot.time_slot) {
            await conn.execute(
              `INSERT INTO tutor_availability (tutor_id, day_of_week, time_slot, is_active)
               VALUES (?, ?, ?, 1)`,
              [tutorId, String(slot.day_of_week).trim(), String(slot.time_slot).trim()]
            );
          }
        }
      }

      const [rows] = await conn.execute('SELECT * FROM users WHERE usn = ?', [usn]);
      return rows[0];
    });

    const token = signAuthToken(created);
    return res.status(201).json({
      success: true,
      token,
      user: publicUser(created)
    });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, error: 'USN or email already registered.' });
    }
    console.error('Signup error:', e);
    return res.status(500).json({ success: false, error: 'Server error during signup' });
  }
}

/**
 * Email-based login (Part 4).
 */
async function login(req, res) {
  try {
    const { email, password, role } = req.body || {};
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !password) {
      return res.status(400).json({ success: false, error: 'Enter your college email and password' });
    }

    const [rows] = await pool.execute('SELECT * FROM users WHERE email = ? LIMIT 1', [cleanEmail]);
    const u = rows[0];
    if (!u || !(await bcrypt.compare(password, u.password_hash))) {
      return res.status(401).json({ success: false, error: 'Invalid email or password' });
    }
    if (!u.is_active) {
      return res.status(403).json({ success: false, error: 'Account is deactivated' });
    }

    const [sellerRows] = await pool.execute('SELECT * FROM seller_profiles WHERE usn = ?', [u.usn]);
    const sellerProfile = sellerRows[0] || null;

    let hasRole = true;
    if (role === 'admin') {
      if (!u.is_admin) {
        return res.status(403).json({ success: false, error: 'Administrator access required.' });
      }
      hasRole = true;
    } else if (role === 'seller') hasRole = Boolean(u.is_seller && sellerProfile);
    else if (role === 'tutor') hasRole = Boolean(u.is_tutor);
    else if (role === 'buyer') hasRole = Boolean(u.is_buyer);

    const token = signAuthToken(u);
    return res.json({
      success: true,
      token,
      user: publicUser(u, sellerProfile),
      hasRole
    });
  } catch (e) {
    console.error('Login error:', e);
    return res.status(500).json({ success: false, error: 'Server error during login' });
  }
}

async function getMe(req, res) {
  const [rows] = await pool.execute('SELECT * FROM users WHERE usn = ?', [req.user.usn]);
  if (!rows.length) return res.status(401).json({ success: false, error: 'User not found' });
  const [sellerRows] = await pool.execute('SELECT * FROM seller_profiles WHERE usn = ?', [req.user.usn]);
  return res.json({
    success: true,
    user: publicUser(rows[0], sellerRows[0] || null)
  });
}

async function addRole(req, res) {
  try {
    const { role, upi_id, mobile, address } = req.body || {};
    if (!['buyer', 'seller', 'tutor'].includes(role)) {
      return res.status(400).json({ success: false, error: 'Invalid role' });
    }

    if (role === 'seller' && !UPI_REGEX.test((upi_id || '').trim())) {
      return res.status(400).json({ success: false, error: 'Enter a valid UPI ID (like name@bank)' });
    }

    if (role === 'tutor') {
      const b = req.body || {};
      if (!(b.subjects || '').trim()) return res.status(400).json({ success: false, error: 'Subjects are required' });
      if (!(b.bio || '').trim() || b.bio.trim().length < 10) {
        return res.status(400).json({ success: false, error: 'Bio must be at least 10 characters' });
      }
      if (!(b.preferred_location || '').trim()) {
        return res.status(400).json({ success: false, error: 'Preferred location is required' });
      }
      const tokens = Number(b.tokens_per_session);
      if (!Number.isInteger(tokens) || tokens < 1) {
        return res.status(400).json({ success: false, error: 'Valid tokens per session required' });
      }
      if (!Array.isArray(b.availability) || b.availability.length === 0) {
        return res.status(400).json({ success: false, error: 'Add at least one availability slot' });
      }
    }

    const updated = await withTransaction(async (conn) => {
      if (role === 'buyer') {
        await conn.execute('UPDATE users SET is_buyer = 1 WHERE usn = ?', [req.user.usn]);
      } else if (role === 'seller') {
        const cleanUpi = upi_id.trim();
        await conn.execute('UPDATE users SET is_seller = 1, upi_id = ? WHERE usn = ?', [cleanUpi, req.user.usn]);
        await conn.execute(
          `INSERT INTO seller_profiles (usn, mobile, address, upi_id, status)
           VALUES (?, ?, ?, ?, 'ACTIVE')
           ON DUPLICATE KEY UPDATE
             mobile = COALESCE(VALUES(mobile), mobile),
             address = COALESCE(VALUES(address), address),
             upi_id = VALUES(upi_id),
             status = 'ACTIVE'`,
          [req.user.usn, mobile ? String(mobile).trim() : null, address ? String(address).trim() : null, cleanUpi]
        );
        await conn.execute(
          `INSERT INTO user_payment_details (usn, upi_id, payee_name)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE upi_id = VALUES(upi_id), payee_name = VALUES(payee_name)`,
          [req.user.usn, cleanUpi, req.user.name]
        );
      } else if (role === 'tutor') {
        const b = req.body;
        await conn.execute('UPDATE users SET is_tutor = 1 WHERE usn = ?', [req.user.usn]);
        const subjectsArr = String(b.subjects).split(',').map((s) => s.trim()).filter(Boolean);
        const [tutorRes] = await conn.execute(
          `INSERT INTO tutor_listings
            (tutor_usn, subjects, bio, experience, preferred_location, session_duration_minutes, tokens_per_session, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
          [
            req.user.usn,
            JSON.stringify(subjectsArr),
            b.bio.trim(),
            b.experience ? b.experience.trim() : null,
            b.preferred_location.trim(),
            Number(b.session_duration_minutes || 60),
            Number(b.tokens_per_session)
          ]
        );
        const tutorId = tutorRes.insertId;
        for (const slot of b.availability) {
          if (slot && slot.day_of_week && slot.time_slot) {
            await conn.execute(
              `INSERT INTO tutor_availability (tutor_id, day_of_week, time_slot, is_active)
               VALUES (?, ?, ?, 1)`,
              [tutorId, String(slot.day_of_week).trim(), String(slot.time_slot).trim()]
            );
          }
        }
      }

      const [rows] = await conn.execute('SELECT * FROM users WHERE usn = ?', [req.user.usn]);
      return rows[0];
    });

    const [sellerRows] = await pool.execute('SELECT * FROM seller_profiles WHERE usn = ?', [req.user.usn]);
    return res.json({
      success: true,
      token: signAuthToken(updated),
      user: publicUser(updated, sellerRows[0] || null)
    });
  } catch (e) {
    console.error('Add role error:', e);
    return res.status(500).json({ success: false, error: 'Failed to update role' });
  }
}

async function updateProfileImage(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Please select a JPG, PNG, or WebP image file.' });
    }

    const fileUrl = `/uploads/profiles/${req.file.filename}`;
    const [existingRows] = await pool.execute('SELECT profile_image FROM users WHERE usn = ? LIMIT 1', [req.user.usn]);
    const oldImage = existingRows[0]?.profile_image || null;

    await withTransaction(async (conn) => {
      await conn.execute('UPDATE users SET profile_image = ? WHERE usn = ?', [fileUrl, req.user.usn]);
      await recordFileMetadata(conn, {
        ownerUsn: req.user.usn,
        entityType: 'PROFILE_IMAGE',
        entityId: req.user.id,
        storageKey: `profiles/${req.file.filename}`,
        fileUrl,
        mimeType: req.file.mimetype,
        fileSize: req.file.size
      });
    });

    if (oldImage && oldImage !== fileUrl) {
      await safeDeleteLocalFile(oldImage);
    }

    const [rows] = await pool.execute('SELECT * FROM users WHERE usn = ?', [req.user.usn]);
    const [sellerRows] = await pool.execute('SELECT * FROM seller_profiles WHERE usn = ?', [req.user.usn]);
    return res.json({
      success: true,
      profileImage: fileUrl,
      user: publicUser(rows[0], sellerRows[0] || null)
    });
  } catch (e) {
    if (req.file) {
      await safeDeleteLocalFile(`/uploads/profiles/${req.file.filename}`);
    }
    console.error('Profile image upload error:', e);
    return res.status(500).json({ success: false, error: 'Failed to update profile picture' });
  }
}

async function removeProfileImage(req, res) {
  try {
    const [existingRows] = await pool.execute('SELECT profile_image FROM users WHERE usn = ? LIMIT 1', [req.user.usn]);
    const oldImage = existingRows[0]?.profile_image || null;

    await pool.execute('UPDATE users SET profile_image = NULL WHERE usn = ?', [req.user.usn]);
    if (oldImage) {
      await safeDeleteLocalFile(oldImage);
    }

    const [rows] = await pool.execute('SELECT * FROM users WHERE usn = ?', [req.user.usn]);
    const [sellerRows] = await pool.execute('SELECT * FROM seller_profiles WHERE usn = ?', [req.user.usn]);
    return res.json({
      success: true,
      profileImage: null,
      user: publicUser(rows[0], sellerRows[0] || null)
    });
  } catch (e) {
    console.error('Remove profile image error:', e);
    return res.status(500).json({ success: false, error: 'Failed to remove profile picture' });
  }
}

async function changePassword(req, res) {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 8) {
      return res.status(400).json({ success: false, error: 'Current password and a new password (min 8 chars) are required' });
    }
    const [rows] = await pool.execute('SELECT password_hash FROM users WHERE usn = ? LIMIT 1', [req.user.usn]);
    if (!rows.length || !(await bcrypt.compare(String(currentPassword), rows[0].password_hash))) {
      return res.status(401).json({ success: false, error: 'Current password is incorrect' });
    }
    const newHash = await bcrypt.hash(String(newPassword), 10);
    await pool.execute('UPDATE users SET password_hash = ? WHERE usn = ?', [newHash, req.user.usn]);
    return res.json({ success: true, message: 'Password updated successfully' });
  } catch (e) {
    console.error('Change password error:', e);
    return res.status(500).json({ success: false, error: 'Failed to update password' });
  }
}

module.exports = {
  signup,
  login,
  getMe,
  addRole,
  updateProfileImage,
  removeProfileImage,
  changePassword
};
