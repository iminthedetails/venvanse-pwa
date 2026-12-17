import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../doses.js", import.meta.url), "utf8");
const context = vm.createContext({ console });
vm.runInContext(source, context, { filename: "doses.js" });

const {
  parse,
  serialize,
  todayDose,
  doseForDay,
  canonicalDoses,
  importSummary,
  effect,
  phaseLabel,
  clockToday,
  shiftToday,
  withDose,
  withCheckin,
  lastDoseDefaults,
  stats,
  checkinRows,
  weeklySummary,
  exportCsv,
} = context;

const DAY_START = 4;
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const now = at(17, 9);
const storeWith = (doses, checkins = {}) => parse(JSON.stringify({
  version: 3,
  doses,
  excused: {},
  checkins,
}));

// Normal dose today.
{
  const dose = { at: at(17, 8), lab: "EMS", doseMg: 50, batch: "A" };
  assert.equal(JSON.stringify(todayDose([dose], now, DAY_START)), JSON.stringify(dose));
}

// Only a future dose: it is preserved in storage, but Hoje/check-in stay closed.
{
  const future = { at: at(17, 11), lab: "Eurofarma", doseMg: 70 };
  const store = storeWith([future], { "2026-12-17": { effects: { focus: 2 } } });
  assert.equal(store.doses.length, 1);
  assert.equal(todayDose(store.doses, now, DAY_START), null);
  assert.equal(effect(future.at, now, 10).phase, "none");
  assert.equal(phaseLabel(effect(future.at, now, 10).phase), "");
  assert.equal(lastDoseDefaults(store.doses, now, DAY_START).lab, "");
}

// Pilot case: past + future duplicate on the same registration day.
{
  const past = { at: at(17, 8), lab: "EMS", doseMg: 50, batch: "A" };
  const future = { at: at(17, 11), lab: "Eurofarma", doseMg: 70, batch: "B" };
  const checkin = { effects: { headache: 1 }, benefits: { focus: 3 }, note: "ok" };
  const store = storeWith([future, past], { "2026-12-17": checkin });

  assert.equal(store.doses.length, 2, "parse preserves both records");
  assert.deepEqual(store.checkins["2026-12-17"].note, "ok");
  assert.equal(todayDose(store.doses, now, DAY_START).lab, "EMS");
  assert.equal(effect(todayDose(store.doses, now, DAY_START).at, now, 10).phase, "rising");

  const summary = importSummary(store, now, DAY_START);
  assert.equal(summary.doses, 2);
  assert.equal(summary.checkins, 1);
  assert.equal(summary.futureDoses, 1);
  assert.equal(summary.duplicateDays, 1);
  assert.equal(summary.duplicateDoses, 1);
  assert.equal(summary.firstDay, "2026-12-17");
  assert.equal(summary.lastDay, "2026-12-17");

  const roundTrip = parse(serialize(store));
  assert.equal(JSON.parse(serialize(store)).version, 3);
  assert.equal(roundTrip.doses.length, 2, "JSON export preserves duplicates/future");
  assert.equal(roundTrip.checkins["2026-12-17"].note, "ok");

  const csv = exportCsv(store, DAY_START, now);
  assert.match(csv, /2026-12-17;08:00;EMS;50;A/);
  assert.doesNotMatch(csv, /Eurofarma/);

  const rows = checkinRows(store, DAY_START, now);
  assert.equal(rows[0].dose.lab, "EMS");
  assert.equal(weeklySummary(store, now, DAY_START).byLab[0].lab, "EMS");

  const result = stats(store.doses, now, DAY_START, 8 * 60, 13 * 60, {});
  assert.equal(result.total, 1);
  assert.equal(result.days.at(-1).minutes, 8 * 60);
}

// Duplicate past doses: latest occurred wins; missing details are inherited
// deterministically from earlier duplicates on that same registration day.
{
  const doses = [
    { at: at(17, 7), lab: "EMS", doseMg: 50, batch: "A" },
    { at: at(17, 8, 30) },
  ];
  const dose = todayDose(doses, now, DAY_START);
  assert.equal(dose.at, at(17, 8, 30));
  assert.equal(dose.lab, "EMS");
  assert.equal(dose.doseMg, 50);
  assert.equal(dose.batch, "A");
  assert.equal(canonicalDoses(doses, DAY_START, now).length, 1);
}

// Explicit time correction normalizes that registration day to the corrected
// dose, preserving details and the day's check-in.
{
  const store = storeWith([
    { at: at(17, 8), lab: "EMS", doseMg: 50, batch: "A" },
    { at: at(17, 11), lab: "Eurofarma", doseMg: 70, batch: "B" },
  ], { "2026-12-17": { effects: { anxiety: 1 } } });
  const corrected = shiftToday(store, now, DAY_START, -15);
  assert.equal(corrected.doses.length, 1);
  assert.equal(corrected.doses[0].at, at(17, 7, 45));
  assert.equal(corrected.doses[0].lab, "EMS");
  assert.equal(corrected.doses[0].batch, "A");
  assert.equal(corrected.checkins["2026-12-17"].effects.anxiety, 1);
}

// Registering now when only a future record exists replaces that day's record
// with the actual dose and inherits its details.
{
  const store = storeWith([{ at: at(17, 11), lab: "Eurofarma", doseMg: 70, batch: "B" }]);
  const registered = withDose(store, now, DAY_START);
  assert.equal(registered.doses.length, 1);
  assert.equal(registered.doses[0].at, now);
  assert.equal(registered.doses[0].lab, "Eurofarma");
  assert.equal(todayDose(registered.doses, now, DAY_START).at, now);
}

// Exact-time entry still rejects a future clock time.
{
  assert.equal(clockToday("08:30", now, DAY_START), at(17, 8, 30));
  assert.equal(clockToday("09:01", now, DAY_START), -1);
}

// DAY_START/madrugada: 02:00 still belongs to the previous registration day.
{
  const madrugada = at(17, 2);
  const doses = [
    { at: at(16, 23), lab: "EMS" },
    { at: at(17, 1), lab: "Pharlab" },
    { at: at(17, 3), lab: "Eurofarma" },
    { at: at(17, 5), lab: "Takeda" },
  ];
  assert.equal(todayDose(doses, madrugada, DAY_START).lab, "Pharlab");
  assert.equal(doseForDay(doses, "2026-12-16", DAY_START, madrugada).lab, "Pharlab");
  assert.equal(doseForDay(doses, "2026-12-17", DAY_START, madrugada), null);
  assert.equal(clockToday("01:30", madrugada, DAY_START), at(17, 1, 30));
  assert.equal(clockToday("03:00", madrugada, DAY_START), -1);
}

// Check-in updates merge and do not erase dose records.
{
  const store = storeWith([
    { at: at(17, 8), lab: "EMS" },
    { at: at(17, 11), lab: "Eurofarma" },
  ], { "2026-12-17": { effects: { headache: 1 }, benefits: {} } });
  const updated = withCheckin(store, "2026-12-17", { benefits: { focus: 3 } }, now);
  assert.equal(updated.doses.length, 2);
  assert.equal(updated.checkins["2026-12-17"].effects.headache, 1);
  assert.equal(updated.checkins["2026-12-17"].benefits.focus, 3);
}

// Future-only derived statistics do not count as taken.
{
  const result = stats([{ at: at(17, 11), lab: "Eurofarma" }], now, DAY_START, 8 * 60, 13 * 60, {});
  assert.equal(result.total, 0);
  assert.equal(result.streak, 0);
  assert.equal(result.days.at(-1).taken, false);
}

console.log("doses.test.mjs: all tests passed");
