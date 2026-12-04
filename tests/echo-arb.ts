import fc from 'fast-check';
import { ECHO_STATUSES, type EchoPacket } from '../src/shared/echo';

export const packetArb: fc.Arbitrary<EchoPacket> = fc.record({
  status: fc.constantFrom(...ECHO_STATUSES),
  household: fc.integer({ min: 1, max: 15 }),
  id: fc.integer({ min: 0, max: 0xffffff }),
  minutesSinceBulletin: fc.integer({ min: 0, max: 0xffff }),
  drill: fc.boolean(),
  location: fc.option(
    fc.record({ lat: fc.double({ min: -90, max: 90, noNaN: true }), lon: fc.double({ min: -180, max: 180, noNaN: true }) }),
    { nil: null },
  ),
});
