// Small helpers used by the routes: errors, input checks and pagination.

// An error with an HTTP status. The error handler in app.js turns it into
// { "error": "message" } (the format from docs/CONVENTIONS.md).
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_INT = 2147483647; // biggest value of a PostgreSQL integer

// Integer id from a path value like "7". Anything else gives 400.
function parseId(value, name = 'id') {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > MAX_INT) {
    throw new ApiError(400, `${name} must be a positive integer`);
  }
  return Number(value);
}

// User ids are UUID strings. We lowercase them so the same user is always stored the same way.
function parseUuid(value, name) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new ApiError(400, `${name} must be a valid uuid`);
  }
  return value.toLowerCase();
}

// page starts at 1, pageSize is 1 to 100 (default 20). Other values give 400.
function parsePagination(query) {
  let page = 1;
  let pageSize = 20;
  if (query.page !== undefined) {
    if (typeof query.page !== 'string' || !/^[0-9]+$/.test(query.page) || Number(query.page) < 1 || Number(query.page) > MAX_INT) {
      throw new ApiError(400, 'page must be an integer of 1 or more');
    }
    page = Number(query.page);
  }
  if (query.pageSize !== undefined) {
    if (typeof query.pageSize !== 'string' || !/^[0-9]+$/.test(query.pageSize) || Number(query.pageSize) < 1 || Number(query.pageSize) > 100) {
      throw new ApiError(400, 'pageSize must be an integer from 1 to 100');
    }
    pageSize = Number(query.pageSize);
  }
  return { page, pageSize, offset: (page - 1) * pageSize };
}

// Query flag like ?unreadOnly=true. Missing means false.
function parseBooleanQuery(value, name) {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ApiError(400, `${name} must be true or false`);
}

// The body must be a JSON object like { ... }.
function requireBody(req) {
  const body = req.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'body must be a json object');
  }
  return body;
}

// Reads a text field: trimmed, 1 to max characters.
// Returns undefined when the field is missing and not required.
function readString(body, field, max, required = true) {
  const value = body[field];
  if (value === undefined || value === null) {
    if (required) throw new ApiError(400, `${field} is required`);
    return undefined;
  }
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > max) {
    throw new ApiError(400, `${field} must have 1 to ${max} characters`);
  }
  return value.trim();
}

// Reads a whole number between min and max (like the rating 1 to 5).
function readInteger(body, field, min, max) {
  const value = body[field];
  if (value === undefined || value === null) throw new ApiError(400, `${field} is required`);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, `${field} must be an integer from ${min} to ${max}`);
  }
  return value;
}

// Times are ISO 8601 UTC without milliseconds, like 2026-11-20T18:30:00Z
function toIso(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

module.exports = { ApiError, parseId, parseUuid, parsePagination, parseBooleanQuery, requireBody, readString, readInteger, toIso };
