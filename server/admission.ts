import { GAME_MEMORY_MIB } from './limits.ts';

export type Capacity = {
  maintenance: boolean;
  maxSlots: number;
  poolMiB: number;
  reservations: number;
  reservedMiB: number;
  availableMiB: number;
  startInProgress: boolean;
};
export function canAdmit(c: Capacity, requestMiB = GAME_MEMORY_MIB): boolean {
  return (
    !c.maintenance &&
    !c.startInProgress &&
    c.reservations < c.maxSlots &&
    c.reservedMiB + requestMiB <= c.poolMiB &&
    c.availableMiB >= requestMiB + 512
  );
}
export function sessionHandoff(
  now: number,
  startedAt: number | null,
  warnedAt: number | null,
  waiting: boolean,
) {
  if (!waiting || startedAt === null || now - startedAt < 115 * 60_000) return 'keep';
  if (warnedAt === null) return 'warn';
  return now - startedAt >= 120 * 60_000 && now - warnedAt >= 5 * 60_000 ? 'stop' : 'keep';
}
