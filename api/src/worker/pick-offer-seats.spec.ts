import { OfferCandidate, pickOfferSeats } from './pick-offer-seats';

// 'B-4-7' → { seat_id: 'B-4-7', row_no: 4, seat_no: 7 }
function seats(...ids: string[]): OfferCandidate[] {
  return ids.map((id) => {
    const [, row, seat] = id.split('-');
    return { seat_id: id, row_no: Number(row), seat_no: Number(seat) };
  });
}

describe('pickOfferSeats', () => {
  it('prefers seats next to each other in one row over scattered seats in front of them', () => {
    // In seat_id text order, as the database returns them: B-1-10 comes before B-1-2.
    const candidates = seats(
      'B-1-1',
      'B-1-10',
      'B-1-3',
      'B-1-5',
      'B-2-4',
      'B-2-5',
      'B-2-6',
    );

    expect(pickOfferSeats(candidates, 3)).toEqual(['B-2-4', 'B-2-5', 'B-2-6']);
  });

  it('sorts seat numbers as numbers, so 8, 9, 10 are neighbours', () => {
    const candidates = seats('B-3-10', 'B-3-8', 'B-3-9');

    expect(pickOfferSeats(candidates, 3)).toEqual(['B-3-8', 'B-3-9', 'B-3-10']);
  });

  it('prefers the front row when several rows have a run', () => {
    const candidates = seats(
      'B-5-1',
      'B-5-2',
      'B-2-7',
      'B-2-8',
      'B-9-3',
      'B-9-4',
    );

    expect(pickOfferSeats(candidates, 2)).toEqual(['B-2-7', 'B-2-8']);
  });

  it('falls back to the first seats by row and seat number when no row has enough neighbours', () => {
    const candidates = seats('B-3-5', 'B-1-9', 'B-2-2', 'B-1-1', 'B-2-4');

    expect(pickOfferSeats(candidates, 3)).toEqual(['B-1-1', 'B-1-9', 'B-2-2']);
  });

  it('count 1: the front-most, left-most seat', () => {
    const candidates = seats('B-4-4', 'B-2-9', 'B-2-3');

    expect(pickOfferSeats(candidates, 1)).toEqual(['B-2-3']);
  });

  it('count equal to all candidates: every candidate, in row and seat order', () => {
    const candidates = seats('B-7-2', 'B-1-6', 'B-1-5', 'B-3-1');

    expect(pickOfferSeats(candidates, 4)).toEqual([
      'B-1-5',
      'B-1-6',
      'B-3-1',
      'B-7-2',
    ]);
  });
});
