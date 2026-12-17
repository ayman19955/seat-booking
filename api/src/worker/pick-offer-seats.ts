// A seat the waitlist worker may offer (the shape lockCandidateSeats returns).
export type OfferCandidate = {
  seat_id: string;
  row_no: number;
  seat_no: number;
};

// Picks `count` seats for one offer (R7: next to each other in one row when possible,
// otherwise any free seats in the section). A pure function: no database, easy to test.
//
// 1. Going from the front row (row 1) back, and left to right in each row, it returns
//    the first `count` seats in a row with consecutive seat numbers.
// 2. If no row has that many neighbours, it returns the first `count` seats by row,
//    then seat number.
//
// The caller makes sure there are at least `count` candidates.
export function pickOfferSeats(
  candidates: OfferCandidate[],
  count: number,
): string[] {
  // The database returns the candidates in seat_id text order, where 'B-1-10' comes
  // before 'B-1-2'. Sort by the numbers instead: row, then seat.
  const sorted = [...candidates].sort(
    (a, b) => a.row_no - b.row_no || a.seat_no - b.seat_no,
  );

  // 1. Walk the seats and track the current run of neighbours in one row.
  let run: OfferCandidate[] = [];
  for (const seat of sorted) {
    const previous = run[run.length - 1];
    const isNextToPrevious =
      previous !== undefined &&
      seat.row_no === previous.row_no &&
      seat.seat_no === previous.seat_no + 1;
    run = isNextToPrevious ? [...run, seat] : [seat];
    if (run.length === count) {
      return run.map((s) => s.seat_id);
    }
  }

  // 2. No run is long enough: the first `count` seats, front rows first.
  return sorted.slice(0, count).map((s) => s.seat_id);
}
