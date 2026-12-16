const { AppError } = require('../middleware/errorMiddleware');

const UPI_REGEX = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
const EMAIL_REGEX = /^[^\s@]+@kletech\.ac\.in$/i;
const USN_REGEX = /^[A-Z0-9]{10,15}$/;

function assertPositiveInt(value, fieldName) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400, 'INVALID_INTEGER');
  }
  return num;
}

function assertPositiveMoney(value, fieldName) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new AppError(`${fieldName} must be greater than 0`, 400, 'INVALID_AMOUNT');
  }
  return Number(num.toFixed(2));
}

function validateUpiId(upiId) {
  if (!upiId || typeof upiId !== 'string') {
    throw new AppError('upiId is required', 400, 'INVALID_UPI_ID');
  }
  const trimmed = upiId.trim();
  if (!UPI_REGEX.test(trimmed)) {
    throw new AppError('Invalid UPI ID format (expected format like name@bank)', 400, 'INVALID_UPI_ID');
  }
  return trimmed;
}

function requireNonEmptyString(value, fieldName, maxLength = 255) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(`${fieldName} is required`, 400, 'INVALID_STRING');
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new AppError(`${fieldName} must not exceed ${maxLength} characters`, 400, 'STRING_TOO_LONG');
  }
  return trimmed;
}

module.exports = {
  UPI_REGEX,
  EMAIL_REGEX,
  USN_REGEX,
  assertPositiveInt,
  assertPositiveMoney,
  validateUpiId,
  requireNonEmptyString
};
