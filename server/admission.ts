export type Capacity = {
  maintenance: boolean;
  maxSlots: number;
  poolMiB: number;
  reservations: number;
  reservedMiB: number;
  availableMiB: number;
  startInProgress: boolean;
};
export function canAdmit(c: Capacity, requestMiB = 2304): boolean {
  return (
    !c.maintenance &&
    !c.startInProgress &&
    c.reservations < c.maxSlots &&
    c.reservedMiB + requestMiB <= c.poolMiB &&
    c.availableMiB >= requestMiB + 512
  );
}
export function shouldIdleStop(
  now: number,
  emptySince: number | null,
  players: number | null,
): boolean {
  return players === 0 && emptySince !== null && now - emptySince >= 600000;
}
