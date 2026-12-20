const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { pool, withTransaction } = require('../../config/db');
const { AppError } = require('../../middleware/errorMiddleware');
const { JPVM_TX_TYPES, TRANSACTION_STATUS } = require('../../config/paymentConfig');
const { safeDeleteLocalFile, recordFileMetadata, uploadsBaseDir } = require('../../middleware/uploadMiddleware');
const { recordTransactionLog } = require('../../utils/transactionUtils');
const { ensureWalletExists } = require('../wallet/walletService');

function parseSubjects(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch {}
  return String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
}

async function listTutors(req, res, next) {
  try {
    const { search, dept, semester } = req.query;
    const conditions = ["tl.status = 'ACTIVE'", "tl.moderation_status = 'ACTIVE'", 'u.is_active = 1'];
    const params = [];

    if (dept && dept !== 'All') {
      conditions.push('u.dept = ?');
      params.push(dept);
    }
    if (semester && semester !== 'All') {
      conditions.push('u.semester = ?');
      params.push(Number(semester));
    }
    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      conditions.push('(u.name LIKE ? OR tl.subjects LIKE ? OR tl.bio LIKE ?)');
      params.push(term, term, term);
    }

    const [rows] = await pool.execute(
      `SELECT tl.*, u.name, u.dept, u.semester, u.trust_score,
              (SELECT COUNT(*) FROM tutor_notes tn WHERE tn.tutor_usn = tl.tutor_usn) AS notesCount
       FROM tutor_listings tl
       JOIN users u ON u.usn = tl.tutor_usn
       WHERE ${conditions.join(' AND ')}
       ORDER BY tl.created_at DESC`,
      params
    );

    const tutors = rows.map((r) => ({
      ...r,
      id: r.tutor_id,
      usn: r.tutor_usn,
      subjects: parseSubjects(r.subjects),
      notesCount: Number(r.notesCount || 0)
    }));
    return res.json({ success: true, tutors });
  } catch (err) {
    return next(err);
  }
}

async function getTutorById(req, res, next) {
  try {
    const tutorId = Number(req.params.id);
    if (!Number.isInteger(tutorId) || tutorId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid tutor ID' });
    }

    const [rows] = await pool.execute(
      `SELECT tl.*, u.name, u.dept, u.semester, u.trust_score
       FROM tutor_listings tl
       JOIN users u ON u.usn = tl.tutor_usn
       WHERE tl.tutor_id = ?`,
      [tutorId]
    );
    if (!rows.length) return res.status(404).json({ success: false, error: 'Tutor listing not found' });

    const t = rows[0];
    const [notes] = await pool.execute(
      `SELECT note_id AS id, title, subject, description, file_url, file_size, created_at
       FROM tutor_notes WHERE tutor_usn = ? ORDER BY created_at DESC`,
      [t.tutor_usn]
    );
    const [availability] = await pool.execute(
      `SELECT availability_id AS id, day_of_week, time_slot
       FROM tutor_availability WHERE tutor_id = ? AND is_active = 1`,
      [tutorId]
    );

    return res.json({
      success: true,
      tutor: {
        ...t,
        id: t.tutor_id,
        usn: t.tutor_usn,
        subjects: parseSubjects(t.subjects),
        notes,
        availability
      }
    });
  } catch (err) {
    return next(err);
  }
}

async function getTutorSlots(req, res, next) {
  try {
    const tutorId = Number(req.params.id);
    const date = String(req.query.date || '').trim();
    if (!Number.isInteger(tutorId) || tutorId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ success: false, error: 'Valid tutorId and YYYY-MM-DD date required' });
    }

    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      return res.status(400).json({ success: false, error: 'Invalid calendar date' });
    }
    const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const targetDayFull = dayNames[parsedDate.getUTCDay()];
    const targetDayShort = targetDayFull.slice(0, 3);

    const [avail] = await pool.execute(
      `SELECT availability_id AS id, day_of_week, time_slot
       FROM tutor_availability WHERE tutor_id = ? AND is_active = 1`,
      [tutorId]
    );

    const matchingAvail = avail.filter((s) => {
      const d = String(s.day_of_week || '').trim().toLowerCase();
      return d === targetDayFull || d === targetDayShort || d.startsWith(targetDayShort);
    });

    const [booked] = await pool.execute(
      `SELECT availability_id FROM tutor_bookings
       WHERE tutor_id = ? AND session_date = ? AND booking_status IN ('PENDING', 'ACCEPTED', 'COMPLETED')`,
      [tutorId, date]
    );
    const bookedSet = new Set(booked.map((b) => b.availability_id));

    const slots = matchingAvail.map((s) => ({
      ...s,
      isBooked: bookedSet.has(s.id)
    }));
    return res.json({ success: true, slots });
  } catch (err) {
    return next(err);
  }
}

/**
 * Allows a seller/tutor to create additional tutor listings under the same USN (Part 7).
 */
async function createTutorListing(req, res, next) {
  try {
    const b = req.body || {};
    const subjectsArr = parseSubjects(b.subjects);
    const bio = String(b.bio || '').trim();
    const loc = String(b.preferred_location || '').trim();
    const tokens = Number(b.tokens_per_session);
    const duration = Number(b.session_duration_minutes || 60);
    const availability = Array.isArray(b.availability) ? b.availability : [];

    if (!subjectsArr.length || bio.length < 10 || !loc || !Number.isInteger(tokens) || tokens < 1 || !availability.length) {
      return res.status(400).json({
        success: false,
        error: 'Required: subjects, bio (>=10 chars), preferred_location, tokens_per_session >= 1, and availability slots.'
      });
    }

    const listing = await withTransaction(async (conn) => {
      await conn.execute(`UPDATE users SET is_tutor = 1 WHERE usn = ?`, [req.user.usn]);
      const [ins] = await conn.execute(
        `INSERT INTO tutor_listings
          (tutor_usn, subjects, bio, experience, preferred_location, session_duration_minutes, tokens_per_session, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
        [req.user.usn, JSON.stringify(subjectsArr), bio, b.experience ? String(b.experience).trim() : null, loc, duration, tokens]
      );
      const tutorId = ins.insertId;
      for (const s of availability) {
        if (s && s.day_of_week && s.time_slot) {
          await conn.execute(
            `INSERT INTO tutor_availability (tutor_id, day_of_week, time_slot, is_active) VALUES (?, ?, ?, 1)`,
            [tutorId, String(s.day_of_week).trim(), String(s.time_slot).trim()]
          );
        }
      }
      const [rows] = await conn.execute(`SELECT * FROM tutor_listings WHERE tutor_id = ?`, [tutorId]);
      return rows[0];
    });

    return res.status(201).json({ success: true, listing: { ...listing, id: listing.tutor_id, subjects: parseSubjects(listing.subjects) } });
  } catch (err) {
    return next(err);
  }
}

async function createBooking(req, res, next) {
  try {
    const studentUsn = req.user.usn;
    const { tutorId, availabilityId, subject, sessionDate, idempotencyKey } = req.body || {};
    const tId = Number(tutorId);
    const aId = Number(availabilityId);
    const cleanSubject = String(subject || '').trim();
    const cleanDate = String(sessionDate || '').trim();

    if (!Number.isInteger(tId) || tId <= 0 || !Number.isInteger(aId) || aId <= 0 || !cleanSubject || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return res.status(400).json({ success: false, error: 'Valid tutorId, availabilityId, subject, and sessionDate required.' });
    }

    const key = idempotencyKey && String(idempotencyKey).trim()
      ? String(idempotencyKey).trim().slice(0, 128)
      : `tb_${studentUsn}_${uuidv4()}`;

    const booking = await withTransaction(async (conn) => {
      const [existingKey] = await conn.execute(`SELECT * FROM tutor_bookings WHERE idempotency_key = ? LIMIT 1`, [key]);
      if (existingKey.length) return { booking: existingKey[0], idempotentReplay: true };

      const [tRows] = await conn.execute(
        `SELECT tl.* FROM tutor_listings tl
         JOIN users u ON u.usn = tl.tutor_usn
         WHERE tl.tutor_id = ? AND tl.status = 'ACTIVE' AND tl.moderation_status = 'ACTIVE' AND u.is_active = 1
         FOR UPDATE`,
        [tId]
      );
      if (!tRows.length) throw new AppError('Tutor listing not found or inactive', 404);
      const tutor = tRows[0];

      if (tutor.tutor_usn === studentUsn) {
        throw new AppError('You cannot book your own tutoring session', 400);
      }

      const [aRows] = await conn.execute(
        `SELECT * FROM tutor_availability WHERE availability_id = ? AND tutor_id = ? AND is_active = 1`,
        [aId, tId]
      );
      if (!aRows.length) throw new AppError('Selected time slot is invalid or inactive', 404);

      const activeSlotKey = `${aId}_${cleanDate}`;
      const [slotCheck] = await conn.execute(
        `SELECT booking_id FROM tutor_bookings WHERE active_slot_key = ? FOR UPDATE`,
        [activeSlotKey]
      );
      if (slotCheck.length) {
        throw new AppError('This slot is already booked for the selected date.', 409, 'SLOT_ALREADY_BOOKED');
      }

      const fee = Number(tutor.tokens_per_session);
      await ensureWalletExists(conn, studentUsn);
      await ensureWalletExists(conn, tutor.tutor_usn);

      const [walletRows] = await conn.execute(
        `SELECT available_balance FROM jpvm_wallets WHERE usn = ? FOR UPDATE`,
        [studentUsn]
      );
      if (Number(walletRows[0].available_balance) < fee) {
        throw new AppError('Insufficient token balance for this tutoring session.', 400, 'INSUFFICIENT_BALANCE');
      }

      await conn.execute(
        `UPDATE jpvm_wallets SET available_balance = available_balance - ?, locked_balance = locked_balance + ? WHERE usn = ?`,
        [fee, fee, studentUsn]
      );

      const [ins] = await conn.execute(
        `INSERT INTO tutor_bookings
          (student_usn, tutor_usn, tutor_id, availability_id, subject, session_date, tokens_paid, booking_status, payment_status, active_slot_key, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 'PAID', ?, ?)`,
        [studentUsn, tutor.tutor_usn, tId, aId, cleanSubject, cleanDate, fee, activeSlotKey, key]
      );
      const bookingId = ins.insertId;

      await conn.execute(
        `INSERT INTO jpvm_transactions
          (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, booking_id, idempotency_key, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          studentUsn,
          tutor.tutor_usn,
          JPVM_TX_TYPES.LOCK,
          fee,
          TRANSACTION_STATUS.AWAITING_DELIVERY,
          bookingId,
          `TB_LOCK_${key}`,
          `Tutoring booking #${bookingId} (${cleanSubject})`
        ]
      );

      await recordTransactionLog(conn, {
        usn: studentUsn,
        actorUsn: studentUsn,
        actionType: 'TUTOR_BOOKING_CREATED',
        entityType: 'tutor_bookings',
        entityId: bookingId,
        amountTokens: fee,
        details: { tutorId: tId, sessionDate: cleanDate },
        ipAddress: req.ip
      });

      const [fresh] = await conn.execute(`SELECT * FROM tutor_bookings WHERE booking_id = ?`, [bookingId]);
      return { booking: fresh[0], idempotentReplay: false };
    });

    return res.status(201).json({
      success: true,
      message: `Session booked! ${booking.booking.tokens_paid} tokens reserved until session completion.`,
      booking: booking.booking
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, error: 'This slot is already booked for the selected date.' });
    }
    return next(err);
  }
}

async function getMyBookings(req, res, next) {
  try {
    const [rows] = await pool.execute(
      `SELECT tb.*, tb.booking_id AS id, tb.booking_status AS status,
              u.name AS tutor_name, tl.preferred_location AS location,
              ta.day_of_week, ta.time_slot
       FROM tutor_bookings tb
       JOIN users u ON u.usn = tb.tutor_usn
       JOIN tutor_listings tl ON tl.tutor_id = tb.tutor_id
       JOIN tutor_availability ta ON ta.availability_id = tb.availability_id
       WHERE tb.student_usn = ?
       ORDER BY tb.created_at DESC`,
      [req.user.usn]
    );
    return res.json({ success: true, bookings: rows });
  } catch (err) {
    return next(err);
  }
}

async function transitionBooking(req, res, next, action) {
  try {
    const bookingId = Number(req.params.id);
    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid booking ID' });
    }

    const result = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT * FROM tutor_bookings WHERE booking_id = ? FOR UPDATE`, [bookingId]);
      if (!rows.length) throw new AppError('Booking not found', 404);
      const b = rows[0];

      if (action === 'accept') {
        if (b.tutor_usn !== req.user.usn) throw new AppError('Forbidden', 403);
        if (b.booking_status !== 'PENDING') throw new AppError(`Cannot accept booking in status ${b.booking_status}`, 409);
        await conn.execute(`UPDATE tutor_bookings SET booking_status = 'ACCEPTED' WHERE booking_id = ?`, [bookingId]);
        return { message: 'Session accepted!' };
      }

      if (action === 'complete') {
        if (b.tutor_usn !== req.user.usn) throw new AppError('Forbidden', 403);
        if (b.booking_status !== 'ACCEPTED') throw new AppError(`Cannot complete booking in status ${b.booking_status}`, 409);

        const ordered = [b.student_usn, b.tutor_usn].sort();
        await conn.execute(`SELECT usn FROM jpvm_wallets WHERE usn IN (?, ?) ORDER BY usn ASC FOR UPDATE`, ordered);

        await conn.execute(`UPDATE jpvm_wallets SET locked_balance = locked_balance - ? WHERE usn = ?`, [b.tokens_paid, b.student_usn]);
        await conn.execute(`UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE usn = ?`, [b.tokens_paid, b.tutor_usn]);
        await conn.execute(`UPDATE tutor_bookings SET booking_status = 'COMPLETED' WHERE booking_id = ?`, [bookingId]);
        await conn.execute(
          `UPDATE jpvm_transactions SET transaction_status = 'COMPLETED' WHERE booking_id = ? AND transaction_type = 'LOCK'`,
          [bookingId]
        );
        await conn.execute(`UPDATE users SET trust_score = trust_score + 5 WHERE usn IN (?, ?)`, [b.student_usn, b.tutor_usn]);
        return { message: 'Session completed and tokens released to tutor!' };
      }

      if (action === 'reject' || action === 'cancel') {
        if (action === 'reject' && b.tutor_usn !== req.user.usn) throw new AppError('Forbidden', 403);
        if (action === 'cancel' && b.student_usn !== req.user.usn) throw new AppError('Forbidden', 403);
        if (!['PENDING', 'ACCEPTED'].includes(b.booking_status)) {
          throw new AppError(`Cannot ${action} booking in status ${b.booking_status}`, 409);
        }

        await conn.execute(`SELECT usn FROM jpvm_wallets WHERE usn = ? FOR UPDATE`, [b.student_usn]);
        await conn.execute(
          `UPDATE jpvm_wallets SET locked_balance = locked_balance - ?, available_balance = available_balance + ? WHERE usn = ?`,
          [b.tokens_paid, b.tokens_paid, b.student_usn]
        );

        const newStatus = action === 'reject' ? 'REJECTED' : 'CANCELLED';
        await conn.execute(
          `UPDATE tutor_bookings SET booking_status = ?, payment_status = 'REFUNDED', active_slot_key = NULL WHERE booking_id = ?`,
          [newStatus, bookingId]
        );
        await conn.execute(
          `UPDATE jpvm_transactions SET transaction_status = 'REFUNDED' WHERE booking_id = ? AND transaction_type = 'LOCK'`,
          [bookingId]
        );
        return { message: `Booking ${newStatus.toLowerCase()} and ${b.tokens_paid} tokens refunded.` };
      }

      throw new AppError('Invalid action', 400);
    });

    return res.json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
}

async function getTutorDashboard(req, res, next) {
  try {
    const usn = req.user.usn;
    const [listings] = await pool.execute(`SELECT * FROM tutor_listings WHERE tutor_usn = ? ORDER BY tutor_id ASC`, [usn]);
    if (!listings.length) {
      return res.status(404).json({ success: false, error: 'Tutor profile not found.' });
    }
    const primary = listings[0];
    const [avail] = await pool.execute(
      `SELECT availability_id AS id, day_of_week, time_slot FROM tutor_availability WHERE tutor_id = ? AND is_active = 1`,
      [primary.tutor_id]
    );
    const [notes] = await pool.execute(
      `SELECT note_id AS id, title, subject, description, file_url, file_size, created_at
       FROM tutor_notes WHERE tutor_usn = ? ORDER BY created_at DESC`,
      [usn]
    );
    const [bookings] = await pool.execute(
      `SELECT tb.*, tb.booking_id AS id, tb.booking_status AS status,
              s.name AS student_name, s.dept AS student_dept, s.semester AS student_semester,
              tl.preferred_location AS location, ta.day_of_week, ta.time_slot
       FROM tutor_bookings tb
       JOIN users s ON s.usn = tb.student_usn
       JOIN tutor_listings tl ON tl.tutor_id = tb.tutor_id
       JOIN tutor_availability ta ON ta.availability_id = tb.availability_id
       WHERE tb.tutor_usn = ?
       ORDER BY tb.created_at DESC`,
      [usn]
    );
    const [txs] = await pool.execute(
      `SELECT * FROM jpvm_transactions
       WHERE booking_id IS NOT NULL AND (sender_usn = ? OR receiver_usn = ?)
       ORDER BY created_at DESC LIMIT 50`,
      [usn, usn]
    );

    const formattedBookings = bookings.map((b) => ({
      ...b,
      status: b.status === 'PENDING' ? 'Pending' : b.status === 'ACCEPTED' ? 'Accepted' : b.status === 'COMPLETED' ? 'Completed' : b.status
    }));

    const completed = bookings.filter((b) => b.booking_status === 'COMPLETED');
    const upcoming = bookings.filter((b) => b.booking_status === 'ACCEPTED');
    const earnings = completed.reduce((sum, b) => sum + Number(b.tokens_paid || 0), 0);

    return res.json({
      success: true,
      tutor: {
        ...primary,
        id: primary.tutor_id,
        subjects: parseSubjects(primary.subjects),
        availability: avail
      },
      listings: listings.map((l) => ({ ...l, id: l.tutor_id, subjects: parseSubjects(l.subjects) })),
      notes,
      bookings: formattedBookings,
      recentTransactions: txs.map((tx) => ({
        ...tx,
        type: tx.receiver_usn === usn ? 'credit' : 'debit',
        amount: Number(tx.token_amount),
        description: tx.notes || tx.transaction_type
      })),
      stats: {
        totalNotes: notes.length,
        totalBookings: bookings.length,
        upcomingSessions: upcoming.length,
        completedSessions: completed.length,
        tokenEarnings: earnings
      }
    });
  } catch (err) {
    return next(err);
  }
}

async function updateTutorProfile(req, res, next) {
  try {
    const b = req.body || {};
    const subjectsArr = parseSubjects(b.subjects);
    const bio = String(b.bio || '').trim();
    const loc = String(b.preferred_location || '').trim();
    const tokens = Number(b.tokens_per_session);
    const availability = Array.isArray(b.availability) ? b.availability : [];

    if (!subjectsArr.length || bio.length < 10 || !loc || !Number.isInteger(tokens) || tokens < 1) {
      return res.status(400).json({ success: false, error: 'Invalid tutor profile fields.' });
    }

    await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT tutor_id FROM tutor_listings WHERE tutor_usn = ? ORDER BY tutor_id ASC LIMIT 1`, [req.user.usn]);
      if (!rows.length) throw new AppError('Tutor listing not found', 404);
      const tutorId = rows[0].tutor_id;

      const duration = b.session_duration_minutes !== undefined ? Number(b.session_duration_minutes) : null;
      await conn.execute(
        `UPDATE tutor_listings
         SET subjects = ?, bio = ?, experience = ?, preferred_location = ?,
             session_duration_minutes = COALESCE(?, session_duration_minutes),
             tokens_per_session = ?
         WHERE tutor_id = ?`,
        [
          JSON.stringify(subjectsArr),
          bio,
          b.experience ? String(b.experience).trim() : null,
          loc,
          duration && Number.isInteger(duration) && duration > 0 ? duration : null,
          tokens,
          tutorId
        ]
      );

      await conn.execute(`UPDATE tutor_availability SET is_active = 0 WHERE tutor_id = ?`, [tutorId]);
      for (const s of availability) {
        if (s && s.day_of_week && s.time_slot) {
          await conn.execute(
            `INSERT INTO tutor_availability (tutor_id, day_of_week, time_slot, is_active) VALUES (?, ?, ?, 1)`,
            [tutorId, String(s.day_of_week).trim(), String(s.time_slot).trim()]
          );
        }
      }
    });

    return res.json({ success: true, message: 'Tutor profile updated!' });
  } catch (err) {
    return next(err);
  }
}

// ---------- TUTOR PDF NOTES ----------
async function listAllNotes(req, res, next) {
  try {
    const search = String(req.query.search || '').trim();
    const params = [];
    let where = '';
    if (search) {
      const term = `%${search}%`;
      where = 'WHERE tn.title LIKE ? OR tn.subject LIKE ? OR u.name LIKE ?';
      params.push(term, term, term);
    }
    const [rows] = await pool.execute(
      `SELECT tn.note_id AS id, tn.title, tn.subject, tn.description, tn.file_url, tn.file_size, tn.created_at,
              u.name AS tutor_name, u.dept AS tutor_dept, u.semester AS tutor_semester
       FROM tutor_notes tn
       JOIN users u ON u.usn = tn.tutor_usn
       ${where}
       ORDER BY tn.created_at DESC`,
      params
    );
    return res.json({ success: true, notes: rows });
  } catch (err) {
    return next(err);
  }
}

async function uploadNote(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'PDF file is required' });
    const title = String(req.body.title || '').trim();
    const subject = String(req.body.subject || '').trim();
    const description = req.body.description ? String(req.body.description).trim() : null;
    if (!title || !subject) {
      await safeDeleteLocalFile(req.file.path);
      return res.status(400).json({ success: false, error: 'Title and subject are required' });
    }

    const fileUrl = `/uploads/notes/${req.file.filename}`;
    const note = await withTransaction(async (conn) => {
      const [tRows] = await conn.execute(`SELECT tutor_id FROM tutor_listings WHERE tutor_usn = ? LIMIT 1`, [req.user.usn]);
      const tutorId = tRows.length ? tRows[0].tutor_id : null;

      const [ins] = await conn.execute(
        `INSERT INTO tutor_notes (tutor_usn, tutor_id, title, subject, description, file_url, file_size)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [req.user.usn, tutorId, title, subject, description, fileUrl, req.file.size]
      );

      await recordFileMetadata(conn, {
        ownerUsn: req.user.usn,
        entityType: 'TUTOR_NOTE',
        entityId: ins.insertId,
        storageKey: `notes/${req.file.filename}`,
        fileUrl,
        mimeType: req.file.mimetype,
        fileSize: req.file.size
      });

      const [rows] = await conn.execute(`SELECT *, note_id AS id FROM tutor_notes WHERE note_id = ?`, [ins.insertId]);
      return rows[0];
    });

    return res.status(201).json({ success: true, note });
  } catch (err) {
    if (req.file) await safeDeleteLocalFile(req.file.path);
    return next(err);
  }
}

async function updateNote(req, res, next) {
  try {
    const noteId = Number(req.params.id);
    const title = String(req.body.title || '').trim();
    const subject = String(req.body.subject || '').trim();
    const description = req.body.description ? String(req.body.description).trim() : null;
    if (!Number.isInteger(noteId) || !title || !subject) {
      return res.status(400).json({ success: false, error: 'Valid noteId, title, and subject required' });
    }
    const [resUpdate] = await pool.execute(
      `UPDATE tutor_notes SET title = ?, subject = ?, description = ? WHERE note_id = ? AND tutor_usn = ?`,
      [title, subject, description, noteId, req.user.usn]
    );
    if (resUpdate.affectedRows === 0) return res.status(404).json({ success: false, error: 'Note not found or forbidden' });
    return res.json({ success: true, message: 'Note updated' });
  } catch (err) {
    return next(err);
  }
}

async function deleteNote(req, res, next) {
  try {
    const noteId = Number(req.params.id);
    const [rows] = await pool.execute(`SELECT file_url FROM tutor_notes WHERE note_id = ? AND tutor_usn = ?`, [noteId, req.user.usn]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Note not found or forbidden' });

    await pool.execute(`DELETE FROM tutor_notes WHERE note_id = ? AND tutor_usn = ?`, [noteId, req.user.usn]);
    await safeDeleteLocalFile(rows[0].file_url);
    return res.json({ success: true, message: 'Note deleted' });
  } catch (err) {
    return next(err);
  }
}

async function downloadNote(req, res, next) {
  try {
    const noteId = Number(req.params.id);
    const [rows] = await pool.execute(`SELECT title, file_url FROM tutor_notes WHERE note_id = ?`, [noteId]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Note not found' });

    const relPath = rows[0].file_url.replace(/^\/+uploads\/+/, '');
    const fullPath = path.resolve(uploadsBaseDir, relPath);
    if (!fullPath.startsWith(uploadsBaseDir + path.sep)) {
      return res.status(403).json({ success: false, error: 'Invalid file path' });
    }
    return res.download(fullPath, `${rows[0].title.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listTutors,
  getTutorById,
  getTutorSlots,
  createTutorListing,
  createBooking,
  getMyBookings,
  transitionBooking,
  getTutorDashboard,
  updateTutorProfile,
  listAllNotes,
  uploadNote,
  updateNote,
  deleteNote,
  downloadNote
};
