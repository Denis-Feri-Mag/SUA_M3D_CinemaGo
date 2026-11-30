// Small helpers for errors and input checks, used by the routes.

// An error with an HTTP status code. The error handler in app.js turns it into
// JSON like { "error": "screening not found" }. "extra" adds more fields to that JSON.
class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// Express 4 does not catch errors thrown in async functions.
// This wrapper passes them on to the error handler in app.js.
function asyncHandler(handler) {
  return (req, res, next) => handler(req, res, next).catch(next);
}

// Biggest number a PostgreSQL INT column can hold
const MAX_INT = 2147483647;

// Accepts a positive whole number (7) or a text with one ("7", from the URL).
// Returns the number, or null for anything else ("abc", "0", "1.5", -3).
function toPositiveInt(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_INT) {
    return value;
  }
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && Number(value) <= MAX_INT) {
    return Number(value);
  }
  return null;
}

// Like toPositiveInt, but answers 400 when the value is not a valid id
function requireId(value, name) {
  const id = toPositiveInt(value);
  if (id === null) {
    throw new HttpError(400, `${name} must be a positive integer`);
  }
  return id;
}

// The JSON body must be an object like { ... }, not a list or a single value
function requireObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'body must be a json object');
  }
  return body;
}

// Reads ?page=1&pageSize=20 (defaults 1 and 20, pageSize at most 100)
function readPaging(query) {
  const page = query.page === undefined ? 1 : toPositiveInt(query.page);
  if (page === null) {
    throw new HttpError(400, 'page must be a positive integer');
  }
  const pageSize = query.pageSize === undefined ? 20 : toPositiveInt(query.pageSize);
  if (pageSize === null || pageSize > 100) {
    throw new HttpError(400, 'pageSize must be 1 to 100');
  }
  return { page, pageSize, offset: (page - 1) * pageSize };
}

// true when the number has at most 2 decimals, like 9.5 or 12.99 (not 1.234)
function hasMaxTwoDecimals(number) {
  return Math.abs(number * 100 - Math.round(number * 100)) < 1e-9;
}

module.exports = {
  HttpError,
  asyncHandler,
  toPositiveInt,
  requireId,
  requireObject,
  readPaging,
  hasMaxTwoDecimals,
};
