export interface Share {
  borrowed: number;
  readonly inHold: boolean;
  readonly place: number;
  readonly room: number;
  readonly weight: number;
}

const loadOrder = (left: Share, right: Share) =>
  left.borrowed * right.weight - right.borrowed * left.weight;

const nextOrder = (left: Share, right: Share) =>
  (left.borrowed + 1) * right.weight - (right.borrowed + 1) * left.weight;

const mostOwed = <S extends Share>(shares: readonly S[]) =>
  shares
    .toSorted(
      (left, right) => nextOrder(left, right) || left.place - right.place
    )
    .at(0);

const mostOver = <S extends Share>(shares: readonly S[]) =>
  shares
    .toSorted(
      (left, right) => loadOrder(right, left) || right.place - left.place
    )
    .at(0);

const isOwedMore = (owed: Share, over: Share) =>
  (owed.borrowed + 1) * over.weight < over.borrowed * owed.weight;

export const shareOut = <S extends Share>(
  shares: readonly S[],
  spare: number,
  mayGrow: (share: S) => boolean
) => {
  const total = () => shares.reduce((sum, { borrowed }) => sum + borrowed, 0);

  const canGrow = () =>
    shares.filter((share) => share.borrowed < share.room && mayGrow(share));

  while (total() > spare) {
    const lenders = shares.filter(({ borrowed }) => borrowed > 0);

    const loser =
      mostOver(lenders.filter(({ inHold }) => !inHold)) ?? mostOver(lenders);

    if (loser === undefined) {
      return;
    }

    loser.borrowed -= 1;
  }

  while (total() < spare) {
    const winner = mostOwed(canGrow());

    if (winner === undefined) {
      break;
    }

    winner.borrowed += 1;
  }

  for (;;) {
    const owed = mostOwed(canGrow());

    const over = mostOver(
      shares.filter(({ borrowed, inHold }) => borrowed > 0 && !inHold)
    );

    if (owed === undefined || over === undefined || !isOwedMore(owed, over)) {
      return;
    }

    over.borrowed -= 1;
    owed.borrowed += 1;
  }
};
