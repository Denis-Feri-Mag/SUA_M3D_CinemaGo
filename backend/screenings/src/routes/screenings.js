// All /screenings endpoints.
// The paths here are relative to /screenings (see app.js), so "/:id" means /screenings/:id.

const express = require('express');
const { pool, withTransaction } = require('../db');
const { checkMovieExists } = require('../clients/movies');
const {
  HttpError,
  asyncHandler,
  toPositiveInt,
  requireId,
  requireObject,
  readPaging,
  hasMaxTwoDecimals,
  requireUser,
  requireAdmin,
} = require('../helpers');

const router = express.Router();

// Who may call what: GET is public (also on the gateway). Creating, changing and deleting
// screenings needs an admin. Booking, changing and freeing seats needs a logged in user,
// the reservations service passes the caller's X-User-Id and X-User-Role on.

// We always name the columns we need instead of SELECT *
const SCREENING_COLUMNS = 'id, movie_id, hall, starts_at, price, seat_rows, seats_per_row, created_at';

// Row letters: row 1 is A, row 2 is B ... row 26 is Z
const ROW_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Database row (snake_case) -> JSON answer (camelCase)
function toScreening(row) {
  return {
    id: row.id,
    movieId: row.movie_id,
    hall: row.hall,
    startsAt: row.starts_at,
    price: Number(row.price), // NUMERIC comes from pg as text, like "9.50"
    seatRows: row.seat_rows,
    seatsPerRow: row.seats_per_row,
    createdAt: row.created_at,
  };
}

// ---------- input checks ----------

// ISO 8601 date with time and time zone, like 2026-11-20T18:30:00Z
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// Checks the body of POST and PUT /screenings. seatRows and seatsPerRow only on create.
function readScreeningBody(body, isCreate) {
  requireObject(body);
  const movieId = requireId(body.movieId, 'movieId');

  if (typeof body.hall !== 'string' || body.hall.trim().length < 1 || body.hall.trim().length > 50) {
    throw new HttpError(400, 'hall must be 1 to 50 characters');
  }
  const hall = body.hall.trim();

  if (typeof body.startsAt !== 'string' || !ISO_DATE.test(body.startsAt) || Number.isNaN(Date.parse(body.startsAt))) {
    throw new HttpError(400, 'startsAt must be a date like 2026-11-20T18:30:00Z');
  }
  const startsAt = body.startsAt;

  const price = body.price;
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 9999.99 || !hasMaxTwoDecimals(price)) {
    throw new HttpError(400, 'price must be a number from 0 to 9999.99 with at most 2 decimals');
  }

  const screening = { movieId, hall, startsAt, price };
  if (isCreate) {
    // Default hall size is 5 rows (A to E) with 8 seats each
    screening.seatRows = body.seatRows === undefined ? 5 : body.seatRows;
    screening.seatsPerRow = body.seatsPerRow === undefined ? 8 : body.seatsPerRow;
    if (!Number.isInteger(screening.seatRows) || screening.seatRows < 1 || screening.seatRows > 26) {
      throw new HttpError(400, 'seatRows must be a whole number from 1 to 26');
    }
    if (!Number.isInteger(screening.seatsPerRow) || screening.seatsPerRow < 1 || screening.seatsPerRow > 50) {
      throw new HttpError(400, 'seatsPerRow must be a whole number from 1 to 50');
    }
  }
  return screening;
}

// Checks a list of seats like ["A1", "A2"] against the size of the screening's hall.
// 1 to 10 seats, every seat must exist and appear only once.
function readSeats(seats, seatRows, seatsPerRow) {
  if (!Array.isArray(seats) || seats.length < 1 || seats.length > 10) {
    throw new HttpError(400, 'seats must be a list of 1 to 10 seats like ["A1", "A2"]');
  }
  for (const seat of seats) {
    // A letter for the row and a number for the seat, like "A1" or "C12"
    const match = typeof seat === 'string' ? /^([A-Z])([1-9][0-9]?)$/.exec(seat) : null;
    const rowIndex = match ? ROW_LETTERS.indexOf(match[1]) : -1;
    if (!match || rowIndex >= seatRows || Number(match[2]) > seatsPerRow) {
      throw new HttpError(400, `seat ${JSON.stringify(seat)} does not exist in this screening`);
    }
  }
  if (new Set(seats).size !== seats.length) {
    throw new HttpError(400, 'seats must not repeat');
  }
  return sortSeats(seats);
}

// Sorts seats like a hall: A1, A2, A10, B1 (not A1, A10, A2)
function sortSeats(seats) {
  return [...seats].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

// ---------- small database helpers ----------

async function screeningExists(id) {
  const result = await pool.query('SELECT 1 FROM screenings WHERE id = $1', [id]);
  return result.rowCount > 0;
}

// Locks the screening row until the transaction ends, so two bookings for the
// same screening run one after the other and cannot take the same seat.
async function lockScreening(client, id) {
  const result = await client.query(
    'SELECT seat_rows, seats_per_row FROM screenings WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (result.rowCount === 0) {
    throw new HttpError(404, 'screening not found');
  }
  return result.rows[0];
}

// Answers 409 if one of the seats is already booked (by any reservation)
async function checkSeatsAreFree(client, screeningId, seats) {
  const result = await client.query(
    'SELECT seat FROM bookings WHERE screening_id = $1 AND seat = ANY($2::varchar[])',
    [screeningId, seats],
  );
  if (result.rowCount > 0) {
    const takenSeats = sortSeats(result.rows.map((row) => row.seat));
    throw new HttpError(409, 'seat already taken', { takenSeats });
  }
}

// Saves all seats of a reservation with one INSERT (unnest turns the list into rows)
async function insertSeats(client, screeningId, reservationId, seats) {
  await client.query(
    `INSERT INTO bookings (screening_id, reservation_id, seat)
     SELECT $1, $2, unnest($3::varchar[])`,
    [screeningId, reservationId, seats],
  );
}

// ---------- GET ----------

// GET /screenings?movieId=&page=&pageSize=  list ordered by start time
router.get('/', asyncHandler(async (req, res) => {
  const { page, pageSize, offset } = readPaging(req.query);

  const params = [];
  let where = '';
  if (req.query.movieId !== undefined) {
    params.push(requireId(req.query.movieId, 'movieId'));
    where = 'WHERE movie_id = $1';
  }

  const countResult = await pool.query(`SELECT COUNT(*)::int AS total FROM screenings ${where}`, params);
  const listResult = await pool.query(
    `SELECT ${SCREENING_COLUMNS} FROM screenings ${where}
     ORDER BY starts_at, id
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset],
  );

  res.json({
    items: listResult.rows.map(toScreening),
    page,
    pageSize,
    total: countResult.rows[0].total,
  });
}));

// GET /screenings/{id}
router.get('/:id', asyncHandler(async (req, res) => {
  const id = requireId(req.params.id, 'id');
  const result = await pool.query(`SELECT ${SCREENING_COLUMNS} FROM screenings WHERE id = $1`, [id]);
  if (result.rowCount === 0) {
    throw new HttpError(404, 'screening not found');
  }
  res.json(toScreening(result.rows[0]));
}));

// GET /screenings/{id}/seats  every seat of the hall and if it is free
router.get('/:id/seats', asyncHandler(async (req, res) => {
  const id = requireId(req.params.id, 'id');
  const screeningResult = await pool.query(
    'SELECT seat_rows, seats_per_row FROM screenings WHERE id = $1',
    [id],
  );
  if (screeningResult.rowCount === 0) {
    throw new HttpError(404, 'screening not found');
  }
  const { seat_rows: seatRows, seats_per_row: seatsPerRow } = screeningResult.rows[0];

  const bookedResult = await pool.query('SELECT seat FROM bookings WHERE screening_id = $1', [id]);
  const booked = new Set(bookedResult.rows.map((row) => row.seat));

  // Build the whole hall: A1, A2 ... B1 ...
  const seats = [];
  for (let row = 0; row < seatRows; row++) {
    for (let number = 1; number <= seatsPerRow; number++) {
      const seat = `${ROW_LETTERS[row]}${number}`;
      seats.push({ seat, free: !booked.has(seat) });
    }
  }

  res.json({
    screeningId: id,
    freeSeats: seats.length - booked.size,
    totalSeats: seats.length,
    seats,
  });
}));

// GET /screenings/{id}/bookings/{reservationId}  seats of one reservation
router.get('/:id/bookings/:reservationId', asyncHandler(async (req, res) => {
  const id = requireId(req.params.id, 'id');
  const reservationId = requireId(req.params.reservationId, 'reservationId');

  const result = await pool.query(
    'SELECT seat FROM bookings WHERE screening_id = $1 AND reservation_id = $2',
    [id, reservationId],
  );
  if (result.rowCount === 0) {
    const message = (await screeningExists(id)) ? 'booking not found' : 'screening not found';
    throw new HttpError(404, message);
  }
  res.json({
    screeningId: id,
    reservationId,
    seats: sortSeats(result.rows.map((row) => row.seat)),
  });
}));

// ---------- POST ----------

// POST /screenings  create a screening, the movie must exist in the movies service (admin)
router.post('/', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const screening = readScreeningBody(req.body, true);
  await checkMovieExists(screening.movieId);

  const result = await pool.query(
    `INSERT INTO screenings (movie_id, hall, starts_at, price, seat_rows, seats_per_row)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${SCREENING_COLUMNS}`,
    [screening.movieId, screening.hall, screening.startsAt, screening.price, screening.seatRows, screening.seatsPerRow],
  );
  const created = toScreening(result.rows[0]);
  res.status(201).location(`/screenings/${created.id}`).json(created);
}));

// POST /screenings/{id}/bookings  book seats for a reservation (all or nothing)
router.post('/:id/bookings', asyncHandler(async (req, res) => {
  requireUser(req);
  const id = requireId(req.params.id, 'id');
  const body = requireObject(req.body);
  const reservationId = requireId(body.reservationId, 'reservationId');

  const seats = await withTransaction(async (client) => {
    const hall = await lockScreening(client, id);
    const seatList = readSeats(body.seats, hall.seat_rows, hall.seats_per_row);

    const existing = await client.query(
      'SELECT 1 FROM bookings WHERE screening_id = $1 AND reservation_id = $2 LIMIT 1',
      [id, reservationId],
    );
    if (existing.rowCount > 0) {
      throw new HttpError(409, 'reservation already has seats in this screening');
    }

    await checkSeatsAreFree(client, id, seatList);
    await insertSeats(client, id, reservationId, seatList);
    return seatList;
  });

  res.status(201)
    .location(`/screenings/${id}/bookings/${reservationId}`)
    .json({ screeningId: id, reservationId, seats });
}));

// ---------- PUT ----------

// PUT /screenings/{id}  change movie, hall, start time and price (admin)
router.put('/:id', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const id = requireId(req.params.id, 'id');
  const screening = readScreeningBody(req.body, false);

  const current = await pool.query('SELECT movie_id FROM screenings WHERE id = $1', [id]);
  if (current.rowCount === 0) {
    throw new HttpError(404, 'screening not found');
  }
  // Only ask the movies service again when the movie changes
  if (current.rows[0].movie_id !== screening.movieId) {
    await checkMovieExists(screening.movieId);
  }

  const result = await pool.query(
    `UPDATE screenings SET movie_id = $2, hall = $3, starts_at = $4, price = $5
     WHERE id = $1
     RETURNING ${SCREENING_COLUMNS}`,
    [id, screening.movieId, screening.hall, screening.startsAt, screening.price],
  );
  if (result.rowCount === 0) {
    throw new HttpError(404, 'screening not found'); // deleted in the meantime
  }
  res.json(toScreening(result.rows[0]));
}));

// PUT /screenings/{id}/bookings/{reservationId}  replace the seats of a reservation
router.put('/:id/bookings/:reservationId', asyncHandler(async (req, res) => {
  requireUser(req);
  const id = requireId(req.params.id, 'id');
  const reservationId = requireId(req.params.reservationId, 'reservationId');
  const body = requireObject(req.body);

  const seats = await withTransaction(async (client) => {
    const hall = await lockScreening(client, id);
    const seatList = readSeats(body.seats, hall.seat_rows, hall.seats_per_row);

    // Remove the old seats first, so the reservation can keep some of them
    const removed = await client.query(
      'DELETE FROM bookings WHERE screening_id = $1 AND reservation_id = $2',
      [id, reservationId],
    );
    if (removed.rowCount === 0) {
      throw new HttpError(404, 'booking not found');
    }

    // If a new seat is taken, the error rolls back the DELETE too
    await checkSeatsAreFree(client, id, seatList);
    await insertSeats(client, id, reservationId, seatList);
    return seatList;
  });

  res.json({ screeningId: id, reservationId, seats });
}));

// ---------- DELETE ----------

// DELETE /screenings/{id}  only a screening without booked seats (admin)
router.delete('/:id', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const id = requireId(req.params.id, 'id');

  // One query: delete only if no booking exists, so nobody can book in between
  const result = await pool.query(
    `DELETE FROM screenings
     WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM bookings WHERE screening_id = $1)`,
    [id],
  );
  if (result.rowCount === 0) {
    if (await screeningExists(id)) {
      throw new HttpError(409, 'screening has bookings');
    }
    throw new HttpError(404, 'screening not found');
  }
  res.status(204).end();
}));

// DELETE /screenings/{id}/bookings/{reservationId}  free the seats of a reservation
router.delete('/:id/bookings/:reservationId', asyncHandler(async (req, res) => {
  requireUser(req);
  const id = requireId(req.params.id, 'id');
  const reservationId = requireId(req.params.reservationId, 'reservationId');

  const result = await pool.query(
    'DELETE FROM bookings WHERE screening_id = $1 AND reservation_id = $2',
    [id, reservationId],
  );
  if (result.rowCount === 0) {
    const message = (await screeningExists(id)) ? 'booking not found' : 'screening not found';
    throw new HttpError(404, message);
  }
  res.status(204).end();
}));

module.exports = router;
