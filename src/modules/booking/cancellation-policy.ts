export const CANCELLATION_NOTICE_MS = 2 * 60 * 60 * 1000;
export const CANCELLATION_COOLDOWN_MS = 3 * 60 * 60 * 1000;
export const cancellationPolicy = "Please give at least 2 hours’ notice. You can cancel until your appointment starts; less than 2 hours’ notice is recorded as a late cancellation. After 2 cancellations, wait 3 hours before booking again, or call the clinic for help. No cancellation fee applies.";
export const rebookingPolicy = "To choose another time, cancel first, then book another appointment. Availability is checked again. Your original appointment stays cancelled even if you do not finish the new booking.";
export function isLateCancellation(startsAt: Date, cancelledAt: Date) {
  return startsAt.getTime() - cancelledAt.getTime() < CANCELLATION_NOTICE_MS;
}

export function cancellationCooldownUntil(cancellationTimes: Date[]): number {
  let cancellationsInCycle = 0, waitUntil = 0;
  for (const timestamp of cancellationTimes) {
    const at = timestamp.getTime();
    // Older data can contain cancellations made during a cooldown; extend the wait.
    if (at < waitUntil) { waitUntil = at + CANCELLATION_COOLDOWN_MS; continue; }
    cancellationsInCycle++;
    if (cancellationsInCycle === 2) { waitUntil = at + CANCELLATION_COOLDOWN_MS; cancellationsInCycle = 0; }
  }
  return waitUntil;
}
