// The review endpoints: input checks, then SQL, then the JSON answer.
const express = require('express');
const { pool } = require('../db');
const { assertMovieExists } = require('../clients/movies');
const {
  ApiError, parseId, parseUuid, parsePagination, parseBooleanQuery, requireBody, readInteger, toIso,
} = require('../helpers');

const router = express.Router();

const COLUMNS = 'id, movie_id, user_id, rating, comment, likes, is_hidden, created_at, updated_at';

// Database row (snake_case) -> JSON answer (camelCase)
function toReview(row) {
  return {
    id: row.id,
    movieId: row.movie_id,
    userId: row.user_id,
    rating: row.rating,
    comment: row.comment,
    likes: row.likes,
    isHidden: row.is_hidden,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

// Who is calling? On protected routes Traefik adds X-User-Id and X-User-Role (see docs/CONVENTIONS.md).
// Without the headers (direct calls in dev and tests) nothing is restricted.
function caller(req) {
  const header = req.get('X-User-Id');
  return {
    userId: header ? parseUuid(header, 'X-User-Id header') : undefined,
    isAdmin: req.get('X-User-Role') === 'admin',
  };
}

// Only admins may hide reviews or delete all reviews of a movie
function requireAdminIfKnown(req) {
  const { userId, isAdmin } = caller(req);
  if (userId && !isAdmin) throw new ApiError(403, 'only an admin can do this');
}

// The comment is optional, empty is fine, at most 1000 characters
function readComment(body) {
  const value = body.comment;
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.trim().length > 1000) {
    throw new ApiError(400, 'comment must have at most 1000 characters');
  }
  return value.trim();
}

// Called when an UPDATE or DELETE found no row: was the review missing, or is it not the caller's?
async function notFoundOrForbidden(id) {
  const { rowCount } = await pool.query('SELECT 1 FROM reviews WHERE id = $1', [id]);
  return rowCount === 0 ? new ApiError(404, 'review not found') : new ApiError(403, 'you can only change your own review');
}

// POST /reviews - write a review (one per user and movie)
router.post('/reviews', async (req, res) => {
  const body = requireBody(req);
  const movieId = readInteger(body, 'movieId', 1, 2147483647);
  const rating = readInteger(body, 'rating', 1, 5);
  const comment = readComment(body);
  // The reviewer is the logged in user (X-User-Id from Traefik). Direct calls may send userId in the body.
  const userId = caller(req).userId ?? parseUuid(body.userId, 'userId');

  await assertMovieExists(movieId); // 404 if the movie is unknown, 503 if movies is down

  try {
    const { rows } = await pool.query(
      `INSERT INTO reviews (movie_id, user_id, rating, comment)
       VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [movieId, userId, rating, comment],
    );
    res.status(201).json(toReview(rows[0]));
  } catch (error) {
    // 23505 = unique violation: this user already reviewed this movie
    if (error.code === '23505') throw new ApiError(409, 'you already reviewed this movie');
    throw error;
  }
});

// GET /reviews/movie/:movieId/summary - how many reviews and the average rating (hidden ones are not counted)
router.get('/reviews/movie/:movieId/summary', async (req, res) => {
  const movieId = parseId(req.params.movieId, 'movieId');
  // count and average are computed by the database, we do not load the reviews
  const { rows } = await pool.query(
    `SELECT count(*)::int AS count, ROUND(AVG(rating), 2)::float8 AS average_rating
     FROM reviews WHERE movie_id = $1 AND NOT is_hidden`,
    [movieId],
  );
  res.json({ movieId, count: rows[0].count, averageRating: rows[0].average_rating });
});

// GET /reviews/movie/:movieId?includeHidden=true&page=1&pageSize=20 - newest first
router.get('/reviews/movie/:movieId', async (req, res) => {
  const movieId = parseId(req.params.movieId, 'movieId');
  const includeHidden = parseBooleanQuery(req.query.includeHidden, 'includeHidden');
  const { page, pageSize, offset } = parsePagination(req.query);

  const filter = 'movie_id = $1 AND (NOT is_hidden OR $2::boolean)';
  const [list, count] = await Promise.all([
    pool.query(
      `SELECT ${COLUMNS} FROM reviews WHERE ${filter}
       ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`,
      [movieId, includeHidden, pageSize, offset],
    ),
    pool.query(`SELECT count(*)::int AS total FROM reviews WHERE ${filter}`, [movieId, includeHidden]),
  ]);
  res.json({ items: list.rows.map(toReview), page, pageSize, total: count.rows[0].total });
});

// DELETE /reviews/movie/:movieId - delete all reviews of a movie (admin)
router.delete('/reviews/movie/:movieId', async (req, res) => {
  const movieId = parseId(req.params.movieId, 'movieId');
  requireAdminIfKnown(req);
  const result = await pool.query('DELETE FROM reviews WHERE movie_id = $1', [movieId]);
  res.json({ deleted: result.rowCount });
});

// GET /reviews/:id
router.get('/reviews/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM reviews WHERE id = $1`, [id]);
  if (rows.length === 0) throw new ApiError(404, 'review not found');
  res.json(toReview(rows[0]));
});

// POST /reviews/:id/like - one more like. likes = likes + 1 happens inside the database,
// so two people liking at the same time are both counted.
router.post('/reviews/:id/like', async (req, res) => {
  const id = parseId(req.params.id);
  const { rows } = await pool.query(
    `UPDATE reviews SET likes = likes + 1 WHERE id = $1 RETURNING ${COLUMNS}`,
    [id],
  );
  if (rows.length === 0) throw new ApiError(404, 'review not found');
  res.json(toReview(rows[0]));
});

// PUT /reviews/:id/visibility - hide or show a review (admin)
router.put('/reviews/:id/visibility', async (req, res) => {
  const id = parseId(req.params.id);
  requireAdminIfKnown(req);
  const body = requireBody(req);
  if (typeof body.isHidden !== 'boolean') throw new ApiError(400, 'isHidden must be true or false');

  const { rows } = await pool.query(
    `UPDATE reviews SET is_hidden = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, body.isHidden],
  );
  if (rows.length === 0) throw new ApiError(404, 'review not found');
  res.json(toReview(rows[0]));
});

// PUT /reviews/:id - change rating and comment (the author or an admin)
router.put('/reviews/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const body = requireBody(req);
  const rating = readInteger(body, 'rating', 1, 5);
  const comment = readComment(body);
  const { userId, isAdmin } = caller(req);

  // $4 is the author we require. NULL means no check (admin, or no headers).
  const { rows } = await pool.query(
    `UPDATE reviews SET rating = $2, comment = $3, updated_at = now()
     WHERE id = $1 AND ($4::uuid IS NULL OR user_id = $4::uuid) RETURNING ${COLUMNS}`,
    [id, rating, comment, isAdmin ? null : userId ?? null],
  );
  if (rows.length === 0) throw await notFoundOrForbidden(id);
  res.json(toReview(rows[0]));
});

// DELETE /reviews/:id (the author or an admin)
router.delete('/reviews/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const { userId, isAdmin } = caller(req);

  const { rows } = await pool.query(
    'DELETE FROM reviews WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2::uuid) RETURNING id',
    [id, isAdmin ? null : userId ?? null],
  );
  if (rows.length === 0) throw await notFoundOrForbidden(id);
  res.status(204).end();
});

module.exports = router;
