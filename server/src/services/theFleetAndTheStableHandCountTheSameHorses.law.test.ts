/**
 * THE FLEET AND THE STABLE HAND COUNT THE SAME HORSES (2026-12-01).
 *
 * The curve's caps are a share of a host's eligible population. Two callers
 * use them: the Stable Hand planner winds a host down to the cap, and the
 * fleet's seeder refuses a new body at the same cap. From 2026-09-04 (#2927)
 * each counted the population for itself: the planner counted the Horses among
 * the members of the host's wallets, the seeder counted every member, people
 * included. Measured on 2026-12-01: 1,000 Horses and 177 people on Midway
 * Union. From 3 AM to 8 AM Chicago the planner held 30 bodies and 39 seats;
 * the seeder seated to 35 and 45. Every seat between the two was bought by
 * the seeder and stood by the planner 26 to 55 seconds later: 28 to 52
 * zero-hand sits an hour, 31 feeder tables opened and closed in one night.
 *
 * The owner's night cap is 5% of the HORSE population. Both callers now take
 * the population from one pure count, StableHand.eligibleHorseBodies.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DSS_CLUB_ID,
  JAQK_CLUB_ID,
  MIDWAY_UNION_ID,
  SHARK_CLUB_ID,
  eligibleHorseBodies,
  eligibleHorseBodiesForHost,
  hostSeatCeiling,
  occupancyTargetForHost,
} from './StableHand.js';
import {
  hostAllowsNewBody,
  planFloor,
  stableHandHostCaps,
  stableHandHostSeatCeilings,
  type FloorSnapshot,
  type TableSnapshot,
} from './StableHandController.js';
import { RELAUNCHED_CASH_ACTIVITY_SCALE } from './HorseCashSchedule.js';

const HOST = MIDWAY_UNION_ID;
const HORSES = 1000;
const PEOPLE = 177;
/** 4 AM Chicago on the relaunched cash curve: the night window. */
const NIGHT = { hour: 4, minute: 0, cashActivityScale: RELAUNCHED_CASH_ACTIVITY_SCALE };

/** The members of Midway Union's wallets as both callers read them: user id
 *  and the clubs that user is an active or approved member of. */
function membership(): {
  clubsByMember: Map<string, Set<string>>;
  isHorse: (id: string) => boolean;
} {
  const clubsByMember = new Map<string, Set<string>>();
  for (let i = 0; i < HORSES; i++) {
    /* JAQK is a subset of Shark for the union's Horses, so one body holds two
       wallets and is still one body; the rest hold Deep Stack's. */
    clubsByMember.set(
      `horse-${i}`,
      i < 584
        ? new Set(i % 2 ? [SHARK_CLUB_ID, JAQK_CLUB_ID] : [SHARK_CLUB_ID])
        : new Set([DSS_CLUB_ID])
    );
  }
  for (let i = 0; i < PEOPLE; i++) clubsByMember.set(`person-${i}`, new Set([SHARK_CLUB_ID]));
  /* A Horse of some other club, and a person of one, are nobody's population here. */
  clubsByMember.set('horse-elsewhere', new Set(['some-other-club']));
  clubsByMember.set('person-elsewhere', new Set(['some-other-club']));
  return { clubsByMember, isHorse: (id) => id.startsWith('horse-') };
}

function table(id: string, horses: string[]): TableSnapshot {
  return {
    tableId: id,
    hostId: HOST,
    variant: 'nlh',
    sb: 0.5,
    bb: 1,
    maxPlayers: 6,
    occupied: horses.length,
    humansSeated: 0,
    humansWaiting: 0,
    seatedHorses: horses.map((horseId, i) => ({
      horseId,
      sittingOut: false,
      minutesAtTable: 30 + i,
      isRed: false,
      stack: 100,
    })),
    status: 'running',
    clusterId: null,
  } as TableSnapshot;
}

function night(tables: TableSnapshot[], n: number): FloorSnapshot {
  const bodies = new Set(tables.flatMap((t) => t.seatedHorses.map((c) => c.horseId)));
  return {
    chicagoHour: NIGHT.hour,
    chicagoMinute: NIGHT.minute,
    cashActivityScale: NIGHT.cashActivityScale,
    killed: false,
    hosts: [{ hostId: HOST, n, uniqueLive: bodies.size, tables }],
  } as unknown as FloorSnapshot;
}

/** `bodies` Horses, one seat each, on full rings of six. */
function room(bodies: number): TableSnapshot[] {
  const out: TableSnapshot[] = [];
  for (let i = 0; i < bodies; i += 6) {
    out.push(
      table(
        `t${i / 6}`,
        Array.from({ length: Math.min(6, bodies - i) }, (_, k) => `horse-${i + k}`)
      )
    );
  }
  return out;
}

describe('one population for the cap, counted one way', () => {
  it('a host with people among its members counts its Horses only, each body once', () => {
    const { clubsByMember, isHorse } = membership();
    expect(clubsByMember.size).toBe(HORSES + PEOPLE + 2);
    expect(eligibleHorseBodiesForHost(HOST, clubsByMember, isHorse)).toBe(HORSES);
    expect(
      eligibleHorseBodies(clubsByMember, isHorse, [JAQK_CLUB_ID, SHARK_CLUB_ID, DSS_CLUB_ID])
    ).toBe(HORSES);
    /* a host with no wallets has no population, and an unread membership counts nobody */
    expect(eligibleHorseBodiesForHost('no-such-host', clubsByMember, isHorse)).toBe(0);
    expect(eligibleHorseBodiesForHost(HOST, new Map(), isHorse)).toBe(0);
  });

  it('the seeder and the planner take it from the same function', () => {
    const fleet = readFileSync(new URL('./HorseFleetManager.ts', import.meta.url), 'utf8');
    const snapshot = readFileSync(new URL('./StableHandSnapshot.ts', import.meta.url), 'utf8');
    const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(strip(fleet)).toMatch(
      /const bodies = eligibleHorseBodiesForHost\(hostId, memberships, \(id\) =>\s*horseIdSet\.has\(id\)\s*\);\s*if \(bodies > 0\) eligibleByHost\.set\(hostId, bodies\);/
    );
    /* the count that included people: every member of the wallets */
    expect(strip(fleet)).not.toContain('for (const clubs of memberships.values())');
    expect(strip(fleet)).not.toMatch(/eligibleByHost\.set\(hostId, memberships\.size\)/);
    expect(strip(snapshot)).toMatch(
      /return eligibleHorseBodiesForHost\(hostId, clubsByMember, \(id\) => horseIds\.has\(id\)\);/
    );
    expect(strip(snapshot)).not.toContain('return horses.rows.length;');
  });
});

describe('the cap the seeder refuses at is the cap the planner winds down to', () => {
  const { clubsByMember, isHorse } = membership();
  const n = eligibleHorseBodiesForHost(HOST, clubsByMember, isHorse);
  const caps = stableHandHostCaps(new Map([[HOST, n]]), NIGHT);
  const seatCeilings = stableHandHostSeatCeilings(caps, NIGHT.hour, NIGHT.minute);

  it('30 bodies and 39 seats at 4 AM on 1,000 Horses, whatever the number of people', () => {
    expect(caps.get(HOST)).toBe(30);
    expect(seatCeilings.get(HOST)).toBe(39);
    /* the planner's own arithmetic for the same host */
    const planner = occupancyTargetForHost(n, NIGHT.hour, NIGHT.minute, NIGHT.cashActivityScale);
    expect(planner.max).toBe(caps.get(HOST));
    expect(hostSeatCeiling(planner.max, NIGHT.hour, NIGHT.minute)).toBe(seatCeilings.get(HOST));
    /* what counting every member gave the seeder on 2026-12-01 */
    const everyMember = stableHandHostCaps(new Map([[HOST, HORSES + PEOPLE]]), NIGHT).get(HOST)!;
    expect(everyMember).toBe(35);
    expect(hostSeatCeiling(everyMember, NIGHT.hour, NIGHT.minute)).toBe(45);
  });

  it('the seeder refuses the body the planner would stand', () => {
    const seated = (bodies: number) =>
      new Map([[HOST, new Set(Array.from({ length: bodies }, (_, i) => `horse-${i}`))]]);
    const sit = (bodies: number, seats: number, horseId = 'horse-new') =>
      hostAllowsNewBody({
        hostId: HOST,
        horseId,
        caps,
        bodiesOnHost: seated(bodies),
        humanNeedsRescue: false,
        seatsOnHost: new Map([[HOST, seats]]),
        seatCeilings,
      });
    /* The executor runs two kinds of stand, a person's yield and the curve's
       wind-down; only the wind-down answers the cap. */
    const windDowns = (bodies: number) =>
      planFloor(night(room(bodies), n)).stand.filter((o) => o.reason === 'occupancy_wind_down');
    /* under the cap a new body sits, and the planner leaves the room alone */
    expect(sit(29, 29)).toBe(true);
    expect(windDowns(30)).toHaveLength(0);
    /* at the cap the 31st body is refused: the planner stands exactly that
       body, alone at the thinnest table */
    expect(sit(30, 30)).toBe(false);
    expect(windDowns(31).map((o) => o.horseId)).toEqual(['horse-30']);
    /* counted with the people, the seeder let that body sit (cap 35) */
    const withPeople = stableHandHostCaps(new Map([[HOST, HORSES + PEOPLE]]), NIGHT);
    expect(
      hostAllowsNewBody({
        hostId: HOST,
        horseId: 'horse-new',
        caps: withPeople,
        bodiesOnHost: seated(30),
        humanNeedsRescue: false,
      })
    ).toBe(true);
    /* and at the seat ceiling a body already counted takes no second table,
       where the planner would stand the 40th seat */
    expect(sit(30, 38, 'horse-0')).toBe(true);
    expect(sit(30, 39, 'horse-0')).toBe(false);
  });

  it('every documented fail-open case still means no cap', () => {
    /* a membership map that did not load is cleared: the count is 0, no entry, no cap */
    const unread = eligibleHorseBodiesForHost(HOST, new Map(), isHorse);
    const none = stableHandHostCaps(
      unread > 0 ? new Map([[HOST, unread]]) : new Map<string, number>(),
      NIGHT
    );
    expect(none.size).toBe(0);
    expect(
      hostAllowsNewBody({
        hostId: HOST,
        horseId: 'horse-new',
        caps: none,
        bodiesOnHost: new Map([[HOST, new Set(['a', 'b'])]]),
        humanNeedsRescue: false,
      })
    ).toBe(true);
    /* a population that reads as zero gets no cap either */
    expect(stableHandHostCaps(new Map([[HOST, 0]]), NIGHT).size).toBe(0);
    /* a person short-handed at the table outranks the cap and the ceiling */
    expect(
      hostAllowsNewBody({
        hostId: HOST,
        horseId: 'horse-new',
        caps,
        bodiesOnHost: new Map([[HOST, new Set(Array.from({ length: 40 }, (_, i) => `h${i}`))]]),
        humanNeedsRescue: true,
        seatsOnHost: new Map([[HOST, 99]]),
        seatCeilings,
      })
    ).toBe(true);
  });
});
