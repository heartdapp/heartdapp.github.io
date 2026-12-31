import type { Address } from "viem";
import { COMMUNIS, ICOSA, lockContract } from "../src/lib/stake-reads";
import { HEX_ADDRESS, slotOf } from "../src/mock/chain";
import { type Lab, listStart } from "./lab";

/*
 * Some of what the demo wallet has takes years to build up, such as a stake that is half served. Those are
 * started through their contracts today and then moved back in time here, in the contracts' own storage.
 */

/** Where a value sits in its slot, in bits from the low end. */
type Field = readonly [from: number, bits: number];
type Change = readonly [Field, bigint | ((now: bigint) => bigint)];

const maskOf = ([, bits]: Field) => (1n << BigInt(bits)) - 1n;
const getField = (slot: bigint, field: Field) =>
  (slot >> BigInt(field[0])) & maskOf(field);
function setField(slot: bigint, field: Field, value: bigint) {
  const mask = maskOf(field);
  if (value < 0n || value > mask) throw new Error(`${value} doesn't fit`);
  const from = BigInt(field[0]);
  return (slot & ~(mask << from)) | (value << from);
}

/** Changes some of the values in a slot and leaves the rest. */
async function edit(
  { read, write }: Lab,
  address: Address,
  slot: bigint,
  changes: Change[],
) {
  let value = await read(address, slot);
  for (const [field, next] of changes)
    value = setField(
      value,
      field,
      typeof next === "bigint" ? next : next(getField(value, field)),
    );
  await write(address, slot, value);
}

const plus = (more: bigint) => (now: bigint) => now + more;
const at = (key: bigint | Address, slot: bigint) => BigInt(slotOf(key, slot));

const HEX_STAKES = 7n;
/** Has a HEX stake that was just started lock on an earlier day, with the shares it would have had then. */
export async function moveHexStake(
  lab: Lab,
  owner: Address,
  index: number,
  { lockedDay, shares }: { lockedDay: number; shares: bigint },
) {
  const sharesField = [112, 72] as const;
  const slot = listStart(slotOf(owner, HEX_STAKES)) + BigInt(index);
  const before = getField(await lab.read(HEX_ADDRESS, slot), sharesField);
  await edit(lab, HEX_ADDRESS, slot, [
    [sharesField, shares],
    [[184, 16], BigInt(lockedDay)],
  ]);
  // HEX counted its shares for tomorrow. They count today already.
  await edit(lab, HEX_ADDRESS, 3n, [[[72, 72], plus(-before)]]);
  await edit(lab, HEX_ADDRESS, 4n, [[[16, 72], plus(shares)]]);
}

/** The same for an HSI, which keeps some of its stake itself. */
export async function moveHsi(
  lab: Lab,
  hsi: Address,
  stake: { lockedDay: number; shares: bigint },
  mintedDays: number,
) {
  await moveHexStake(lab, hsi, 0, stake);
  await edit(lab, hsi, 2n, [
    [[40, 72], stake.shares],
    [[112, 16], BigInt(stake.lockedDay)],
  ]);
  await edit(lab, hsi, 3n, [[[0, 16], BigInt(mintedDays)]]);
}

/** Has an HSI's loan start earlier, with some of it paid back. */
export const moveLoan = (
  lab: Lab,
  hsi: Address,
  { days, payments }: { days: number; payments: number },
) =>
  edit(lab, hsi, 3n, [
    [[24, 16], plus(BigInt(-days))],
    [[88, 8], BigInt(payments)],
  ]);

/** Has an HDRN or ICSA stake start earlier. What it earned since then comes from Icosa's own records. */
export const moveIcosaStake = (
  lab: Lab,
  owner: Address,
  kind: "hdrn" | "icsa",
  days: number,
) =>
  edit(lab, ICOSA, at(owner, kind === "hdrn" ? 18n : 24n), [
    [[0, 64], plus(BigInt(-days))],
    [[64, 64], plus(BigInt(-days))],
  ]);

/** Has a lock that was just made serve earlier periods instead. */
export async function moveLock(
  lab: Lab,
  owner: Address,
  symbol: string,
  now: number,
  periods: number[],
) {
  if (periods.length === 0)
    throw new Error(`No periods provided for ${symbol} lock`);
  if (new Set(periods).size !== periods.length)
    throw new Error(`Duplicate periods in ${symbol} lock: ${periods}`);
  const address = lockContract(symbol);
  const [perPeriod, stakes] = symbol === "TEAM" ? [22n, 23n] : [10n, 11n];
  const lockAt = (id: number) => at(BigInt(id), at(owner, stakes));
  const from = lockAt(now);
  const [id = 0] = periods;
  const to = lockAt(id);
  const amount = await lab.read(address, from + 1n);
  if (amount === 0n)
    throw new Error(`No ${symbol} lock at period ${now} for ${owner}`);
  if (to !== from && (await lab.read(address, to + 1n)) !== 0n)
    throw new Error(
      `${symbol} lock at period ${id} already exists for ${owner}`,
    );
  const move = async (slot: bigint, value: bigint) => {
    await lab.write(address, slot, value);
  };
  const values = [
    BigInt(owner),
    amount,
    BigInt(id),
    BigInt(periods.at(-1) ?? id),
    0n,
    1n,
  ];
  for (const [index, value] of values.entries()) {
    await move(to + BigInt(index), value);
    if (to !== from) await move(from + BigInt(index), 0n);
  }
  const count = async (period: number, lock: bigint, change: bigint) => {
    await move(at(BigInt(period), lock + 4n), change > 0n ? change : 0n);
    const total = at(BigInt(period), perPeriod);
    await move(total, (await lab.read(address, total)) + change);
  };
  await count(now, from, -amount);
  for (const period of periods) await count(period, to, amount);
}

/** How much COM a wallet has staked with Communis, and when its next bonus is due. */
export async function setCommunisStake(
  lab: Lab,
  owner: Address,
  {
    staked,
    needed,
    bonusDay,
  }: { staked: bigint; needed: bigint; bonusDay: number },
) {
  await lab.write(COMMUNIS, at(owner, 11n), staked);
  await edit(lab, COMMUNIS, at(owner, 9n), [
    [[0, 16], BigInt(bonusDay)],
    [[16, 128], needed],
  ]);
}

/** A HEX stake the wallet ended with a bonus. Replacing it doubles the next one's start bonus. */
export const setEndedStake = (
  lab: Lab,
  owner: Address,
  {
    stakedDays,
    day,
    shares,
  }: { stakedDays: number; day: number; shares: bigint },
) =>
  edit(lab, COMMUNIS, at(owner, 8n), [
    [[0, 16], BigInt(stakedDays)],
    [[16, 16], BigInt(day)],
    [[32, 72], shares],
  ]);
