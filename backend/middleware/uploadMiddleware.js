const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { pool } = require('../config/db');

const backendRoot = path.resolve(__dirname, '..');
const uploadsBaseDir = path.join(backendRoot, 'uploads');
const imagesDir = path.join(uploadsBaseDir, 'images');
const pdfsDir = path.join(uploadsBaseDir, 'pdfs');
const notesDir = path.join(uploadsBaseDir, 'notes');
const profilesDir = path.join(uploadsBaseDir, 'profiles');

[imagesDir, pdfsDir, notesDir, profilesDir].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_PDF_MIMES = new Set(['application/pdf']);
const ALLOWED_PDF_EXTS = new Set(['.pdf']);

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB

function makeSafeFilename(originalName, forcedExt) {
  const rawBase = path.basename(originalName || 'file', path.extname(originalName || ''));
  const safeBase = rawBase.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36) || 'file';
  const rand = crypto.randomBytes(6).toString('hex');
  return `${safeBase}-${Date.now()}-${rand}${forcedExt}`;
}

const productStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (file.fieldname === 'image') return cb(null, imagesDir);
    if (file.fieldname === 'notesPdf') return cb(null, pdfsDir);
    return cb(new Error(`Unsupported upload field: ${file.fieldname}`));
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    cb(null, makeSafeFilename(file.originalname, ext));
  }
});

const productFileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (file.fieldname === 'image') {
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype) && ALLOWED_IMAGE_EXTS.has(ext)) {
      return cb(null, true);
    }
    return cb(new Error('Invalid image type. Allowed: JPEG, PNG, WEBP.'));
  }
  if (file.fieldname === 'notesPdf') {
    if (ALLOWED_PDF_MIMES.has(file.mimetype) && ALLOWED_PDF_EXTS.has(ext)) {
      return cb(null, true);
    }
    return cb(new Error('Invalid file type. Only PDF is allowed.'));
  }
  return cb(new Error(`Unsupported upload field: ${file.fieldname}`));
};

const productUploadMulter = multer({
  storage: productStorage,
  fileFilter: productFileFilter,
  limits: { fileSize: MAX_PDF_BYTES }
}).fields([
  { name: 'image', maxCount: 1 },
  { name: 'notesPdf', maxCount: 1 }
]);

const uploadProductFiles = (req, res, next) => {
  productUploadMulter(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next();
  });
};

const noteStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, notesDir),
  filename: (req, file, cb) => cb(null, makeSafeFilename(file.originalname, '.pdf'))
});

const noteUploadMulter = multer({
  storage: noteStorage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ALLOWED_PDF_MIMES.has(file.mimetype) && ALLOWED_PDF_EXTS.has(ext)) {
      return cb(null, true);
    }
    return cb(new Error('Only PDF files are allowed for study notes.'));
  },
  limits: { fileSize: MAX_PDF_BYTES }
}).single('pdf');

const uploadTutorNotePdf = (req, res, next) => {
  noteUploadMulter(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next();
  });
};

const profileStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, profilesDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    cb(null, makeSafeFilename(file.originalname, ext));
  }
});

const profileUploadMulter = multer({
  storage: profileStorage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype) && ALLOWED_IMAGE_EXTS.has(ext)) {
      return cb(null, true);
    }
    return cb(new Error('Invalid profile image type. Allowed: JPG, JPEG, PNG, WEBP.'));
  },
  limits: { fileSize: MAX_IMAGE_BYTES }
}).single('profileImage');

const uploadProfileImage = (req, res, next) => {
  profileUploadMulter(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next();
  });
};

/**
 * Safely deletes a local uploaded file inside backend/uploads without path traversal.
 */
async function safeDeleteLocalFile(fileRef) {
  if (!fileRef || typeof fileRef !== 'string') return;
  const normalized = fileRef.replace(/^\/+/, '');
  const targetPath = path.isAbsolute(fileRef) && fileRef.startsWith(uploadsBaseDir)
    ? path.resolve(fileRef)
    : path.resolve(backendRoot, normalized);

  if (!targetPath.startsWith(uploadsBaseDir + path.sep)) {
    return;
  }
  try {
    await fs.promises.unlink(targetPath);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to delete local upload file:', err.message);
    }
  }
}

async function recordFileMetadata(connOrPool, { ownerUsn, entityType, entityId = null, storageKey, fileUrl, mimeType, fileSize }) {
  const executor = connOrPool || pool;
  await executor.execute(
    `INSERT INTO file_uploads
      (owner_usn, entity_type, entity_id, storage_provider, storage_key, file_url, mime_type, file_size)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ownerUsn,
      entityType,
      entityId,
      process.env.FILE_STORAGE_PROVIDER || 'LOCAL',
      storageKey,
      fileUrl,
      mimeType,
      Number(fileSize || 0)
    ]
  );
}

module.exports = {
  uploadsBaseDir,
  imagesDir,
  pdfsDir,
  notesDir,
  profilesDir,
  uploadProductFiles,
  uploadTutorNotePdf,
  uploadProfileImage,
  safeDeleteLocalFile,
  recordFileMetadata
};
