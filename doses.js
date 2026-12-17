
var MINUTE = 60000
var HOUR = 60 * MINUTE
var DAY = 24 * HOUR
var MAX_DOSES = 5000
var MAX_REASON_LENGTH = 40
var MAX_LAB_LENGTH = 40
var MAX_BATCH_LENGTH = 40
var MAX_NOTE_LENGTH = 280
var MIN_LAB_DAYS = 7
var MIN_INSIGHT_DAYS_PER_GROUP = 4
var MIN_INSIGHT_DIFFERENCE = 0.5
var SLEEP_BANDS = ["lt6", "6to7", "7to8", "gte8"]
var EARLIEST_DOSE = Date.UTC(2000, 0, 1)
var LATEST_DOSE = Date.UTC(2100, 0, 1)

// Bateman curve for lisdexamfetamine at the 10 h reference: absorption 0.6/h,
// elimination 0.1/h. The peak lands near 3.6 h. The effect ends where the
// curve crosses its own level at the configured duration.
var KA = 0.6
var KE = 0.1
var REFERENCE_HOURS = 10
var PEAK_HOURS = Math.log(KA / KE) / (KA - KE)
var PEAK_LEVEL = rawCurve(PEAK_HOURS)
var THRESHOLD = rawCurve(REFERENCE_HOURS) / PEAK_LEVEL

function rawCurve(hours) {
  if (hours <= 0) return 0
  return Math.exp(-KE * hours) - Math.exp(-KA * hours)
}

function pad(n) {
  return (n < 10 ? "0" : "") + n
}

function emptyStore() {
  return { valid: true, doses: [], excused: {}, checkins: {}, remindedOn: "", lastCallOn: "", endNotifiedOn: "", checkinNotifiedOn: "" }
}

// Daily check-in catalogs. Intensities are 0 (none) to 3 (strong). Benefits
// are recorded too, so the weekly view does not only show costs.
var SIDE_EFFECTS = [
  { id: "appetiteLoss", label: "Falta de apetite" },
  { id: "dryMouth", label: "Boca seca" },
  { id: "headache", label: "Dor de cabeça" },
  { id: "anxiety", label: "Ansiedade" },
  { id: "irritability", label: "Irritabilidade" },
  { id: "palpitations", label: "Palpitação" },
  { id: "sweating", label: "Suor" },
  { id: "tremor", label: "Tremor" },
  { id: "nausea", label: "Náusea / dor abdominal" },
  { id: "insomnia", label: "Dificuldade para dormir" },
  { id: "crash", label: "Crash no fim do efeito" }
]

var BENEFITS = [
  { id: "focus", label: "Foco" },
  { id: "energy", label: "Disposição" }
]

var COMMON_LABS = ["Takeda", "EMS", "Eurofarma", "Pharlab", "Nova Química"]

function isDayKey(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function isCalendarDay(value) {
  return isDayKey(value) && shiftKey(value, 0) === value
}

function cleanReason(value) {
  return typeof value === "string" ? value.trim().slice(0, MAX_REASON_LENGTH) : ""
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : ""
}

function cleanScore(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null
  var score = Math.round(Number(value))
  return isFinite(score) && score >= 0 && score <= 3 ? score : null
}

function cleanDoseMg(value) {
  var mg = Number(value)
  return isFinite(mg) && mg > 0 && mg <= 200 ? Math.round(mg * 10) / 10 : null
}

function cleanDose(raw) {
  var at = Number(raw && raw.at)
  if (!isFinite(at) || at <= EARLIEST_DOSE || at >= LATEST_DOSE) return null
  var dose = { at: Math.round(at) }
  var lab = cleanText(raw.lab, MAX_LAB_LENGTH)
  var batch = cleanText(raw.batch, MAX_BATCH_LENGTH)
  var doseMg = cleanDoseMg(raw.doseMg)
  if (lab !== "") dose.lab = lab
  if (doseMg !== null) dose.doseMg = doseMg
  if (batch !== "") dose.batch = batch
  return dose
}

function cleanScores(raw, catalog) {
  var scores = {}
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return scores
  for (var i = 0; i < catalog.length; i++) {
    var score = cleanScore(raw[catalog[i].id])
    if (score !== null) scores[catalog[i].id] = score
  }
  return scores
}

function sleepBandForHours(hours) {
  if (hours < 6) return "lt6"
  if (hours < 7) return "6to7"
  if (hours < 8) return "7to8"
  return "gte8"
}

function cleanCheckin(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  var checkin = {
    effects: cleanScores(raw.effects, SIDE_EFFECTS),
    benefits: cleanScores(raw.benefits, BENEFITS)
  }
  var sleepHours = raw.sleepHours === null || raw.sleepHours === undefined || raw.sleepHours === "" ? NaN : Number(raw.sleepHours)
  if (isFinite(sleepHours) && sleepHours >= 0 && sleepHours <= 24) checkin.sleepHours = Math.round(sleepHours * 10) / 10
  if (SLEEP_BANDS.indexOf(raw.sleepBand) >= 0) checkin.sleepBand = raw.sleepBand
  else if (checkin.sleepHours !== undefined) checkin.sleepBand = sleepBandForHours(checkin.sleepHours)
  if (raw.caffeine === "none" || raw.caffeine === "some" || raw.caffeine === "much") checkin.caffeine = raw.caffeine
  if (typeof raw.coffee === "boolean") checkin.coffee = raw.coffee
  else if (checkin.caffeine !== undefined) checkin.coffee = checkin.caffeine !== "none"
  if (typeof raw.ateBefore === "boolean") checkin.ateBefore = raw.ateBefore
  if (typeof raw.proteinBefore === "boolean") checkin.proteinBefore = raw.proteinBefore
  if (typeof raw.exercised === "boolean") checkin.exercised = raw.exercised
  if (typeof raw.dayOff === "boolean") checkin.dayOff = raw.dayOff
  var note = cleanText(raw.note, MAX_NOTE_LENGTH)
  if (note !== "") checkin.note = note
  var updatedAt = Number(raw.updatedAt)
  if (isFinite(updatedAt) && updatedAt > EARLIEST_DOSE && updatedAt < LATEST_DOSE) checkin.updatedAt = Math.round(updatedAt)
  return checkin
}

function parse(text) {
  var source = String(text || "").trim()
  if (source === "") return emptyStore()

  var raw
  try {
    raw = JSON.parse(source)
  } catch (e) {
    var broken = emptyStore()
    broken.valid = false
    return broken
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    var wrongShape = emptyStore()
    wrongShape.valid = false
    return wrongShape
  }

  var list = Array.isArray(raw.doses) ? raw.doses : []
  var doses = []
  for (var i = 0; i < list.length; i++) {
    var dose = cleanDose(list[i])
    if (dose) doses.push(dose)
  }
  doses.sort(function (a, b) { return a.at - b.at })
  if (doses.length > MAX_DOSES) doses = doses.slice(doses.length - MAX_DOSES)

  var rawExcused = raw.excused && typeof raw.excused === "object" && !Array.isArray(raw.excused) ? raw.excused : {}
  var excused = {}
  for (var day in rawExcused) {
    var reason = cleanReason(rawExcused[day])
    if (isCalendarDay(day) && reason !== "") excused[day] = reason
  }

  var rawCheckins = raw.checkins && typeof raw.checkins === "object" && !Array.isArray(raw.checkins) ? raw.checkins : {}
  var checkins = {}
  for (var checkinDay in rawCheckins) {
    var checkin = cleanCheckin(rawCheckins[checkinDay])
    if (isCalendarDay(checkinDay) && checkin) checkins[checkinDay] = checkin
  }

  return {
    valid: true,
    doses: doses,
    excused: excused,
    checkins: checkins,
    remindedOn: isDayKey(raw.remindedOn) ? raw.remindedOn : "",
    lastCallOn: isDayKey(raw.lastCallOn) ? raw.lastCallOn : "",
    endNotifiedOn: isDayKey(raw.endNotifiedOn) ? raw.endNotifiedOn : "",
    checkinNotifiedOn: isDayKey(raw.checkinNotifiedOn) ? raw.checkinNotifiedOn : ""
  }
}

function serialize(store) {
  return JSON.stringify({
    version: 3,
    doses: store.doses,
    excused: store.excused,
    checkins: store.checkins || {},
    remindedOn: store.remindedOn,
    lastCallOn: store.lastCallOn,
    endNotifiedOn: store.endNotifiedOn,
    checkinNotifiedOn: store.checkinNotifiedOn || ""
  }, null, 2) + "\n"
}

// ---- Days. A day starts at `dayStartHour`, so 01:30 still counts as yesterday.

function dayKey(ms, dayStartHour) {
  var d = new Date(ms - dayStartHour * HOUR)
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate())
}

function keyDate(key) {
  var parts = key.split("-")
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12)
}

function shiftKey(key, deltaDays) {
  var d = keyDate(key)
  d.setDate(d.getDate() + deltaDays)
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate())
}

function daysBetween(fromKey, toKey) {
  return Math.round((keyDate(toKey).getTime() - keyDate(fromKey).getTime()) / DAY)
}

function minutesOfDay(ms) {
  var d = new Date(ms)
  return d.getHours() * 60 + d.getMinutes()
}

// Minutes since the day started, so 03:00 sorts after 23:00.
function dayMinutes(minutes, dayStartHour) {
  return ((minutes - dayStartHour * 60) % 1440 + 1440) % 1440
}

// ---- Store edits. One dose per day; every edit returns a new store.
//
// Parse/import deliberately preserves every stored dose, including duplicates
// and future records, so loading or exporting JSON never silently destroys
// history. Derived views use one canonical dose per registration day: the
// latest dose that has already occurred. A future dose therefore cannot make
// Hoje/check-in claim the dose was taken. When duplicates have occurred, the
// latest time wins and any missing lab/mg/batch is inherited from the most
// recent earlier duplicate on that same day.
function canonicalDoses(doses, dayStartHour, now) {
  var cutoff = isFinite(now) ? now : Date.now()
  var sorted = (doses || []).map(cleanDose).filter(function (dose) {
    return dose && dose.at <= cutoff
  }).sort(function (a, b) { return a.at - b.at })
  var byDay = {}
  for (var i = 0; i < sorted.length; i++) {
    var dose = sorted[i]
    var day = dayKey(dose.at, dayStartHour)
    var previous = byDay[day]
    byDay[day] = cleanDose({
      at: dose.at,
      lab: dose.lab || (previous && previous.lab),
      doseMg: dose.doseMg || (previous && previous.doseMg),
      batch: dose.batch || (previous && previous.batch)
    })
  }
  return Object.keys(byDay).sort().map(function (day) { return byDay[day] })
}

function doseForDay(doses, day, dayStartHour, now) {
  var canonical = canonicalDoses(doses, dayStartHour, now)
  for (var i = 0; i < canonical.length; i++) {
    if (dayKey(canonical[i].at, dayStartHour) === day) return canonical[i]
  }
  return null
}

function todayDose(doses, now, dayStartHour) {
  return doseForDay(doses, dayKey(now, dayStartHour), dayStartHour, now)
}

function importSummary(store, now, dayStartHour) {
  var doses = (store.doses || []).map(cleanDose).filter(Boolean)
  var countsByDay = {}
  var futureDoses = 0
  for (var i = 0; i < doses.length; i++) {
    var day = dayKey(doses[i].at, dayStartHour)
    countsByDay[day] = (countsByDay[day] || 0) + 1
    if (doses[i].at > now) futureDoses++
  }
  var days = Object.keys(countsByDay).sort()
  var duplicateDays = 0
  var duplicateDoses = 0
  for (var d = 0; d < days.length; d++) {
    if (countsByDay[days[d]] > 1) {
      duplicateDays++
      duplicateDoses += countsByDay[days[d]] - 1
    }
  }
  return {
    doses: doses.length,
    checkins: Object.keys(store.checkins || {}).length,
    excused: Object.keys(store.excused || {}).length,
    futureDoses: futureDoses,
    duplicateDays: duplicateDays,
    duplicateDoses: duplicateDoses,
    firstDay: days.length ? days[0] : "",
    lastDay: days.length ? days[days.length - 1] : ""
  }
}

function withStoreFields(store, fields) {
  var next = {
    valid: store.valid,
    doses: store.doses,
    excused: store.excused,
    checkins: store.checkins || {},
    remindedOn: store.remindedOn,
    lastCallOn: store.lastCallOn,
    endNotifiedOn: store.endNotifiedOn,
    checkinNotifiedOn: store.checkinNotifiedOn || ""
  }
  for (var key in fields) next[key] = fields[key]
  return next
}

function lastDoseDefaults(doses, now, dayStartHour) {
  var canonical = canonicalDoses(doses, dayStartHour, now)
  for (var i = canonical.length - 1; i >= 0; i--) {
    if (canonical[i].lab || canonical[i].doseMg || canonical[i].batch) {
      return {
        lab: canonical[i].lab || "",
        doseMg: canonical[i].doseMg || null,
        batch: canonical[i].batch || ""
      }
    }
  }
  return { lab: "", doseMg: null, batch: "" }
}

// Details for an explicit registration/correction on a day. Unlike derived
// views, this may inherit from a future record for that same day: registering
// the actual dose replaces the day's anomalous record instead of losing its
// lab/mg/batch. Other days' future records are never inherited.
function doseDetailsForDay(doses, day, dayStartHour, now) {
  var canonical = doseForDay(doses, day, dayStartHour, now)
  if (canonical) {
    return {
      lab: canonical.lab || "",
      doseMg: canonical.doseMg || null,
      batch: canonical.batch || ""
    }
  }
  var sameDay = (doses || []).map(cleanDose).filter(function (dose) {
    return dose && dayKey(dose.at, dayStartHour) === day
  }).sort(function (a, b) { return a.at - b.at })
  if (!sameDay.length) return null
  var details = { lab: "", doseMg: null, batch: "" }
  for (var i = 0; i < sameDay.length; i++) {
    if (sameDay[i].lab) details.lab = sameDay[i].lab
    if (sameDay[i].doseMg) details.doseMg = sameDay[i].doseMg
    if (sameDay[i].batch) details.batch = sameDay[i].batch
  }
  return details
}

function withDose(store, at, dayStartHour, details, now) {
  var day = dayKey(at, dayStartHour)
  var defaults = doseDetailsForDay(store.doses, day, dayStartHour, isFinite(now) ? now : at)
    || lastDoseDefaults(store.doses, at, dayStartHour)
  var merged = {
    at: Math.round(at),
    lab: details && details.lab !== undefined ? details.lab : defaults.lab,
    doseMg: details && details.doseMg !== undefined ? details.doseMg : defaults.doseMg,
    batch: details && details.batch !== undefined ? details.batch : defaults.batch
  }
  var nextDose = cleanDose(merged)
  if (!nextDose) return store
  var doses = store.doses.filter(function (d) { return dayKey(d.at, dayStartHour) !== day })
  doses.push(nextDose)
  doses.sort(function (a, b) { return a.at - b.at })
  return withStoreFields(store, { doses: doses, excused: excusedWithout(store.excused, day) })
}

// Updates lab / dose / batch on an existing day without moving the dose.
function withDoseDetails(store, day, details, dayStartHour) {
  var found = false
  var doses = store.doses.map(function (dose) {
    if (dayKey(dose.at, dayStartHour) !== day) return dose
    found = true
    return cleanDose({
      at: dose.at,
      lab: details.lab !== undefined ? details.lab : dose.lab,
      doseMg: details.doseMg !== undefined ? details.doseMg : dose.doseMg,
      batch: details.batch !== undefined ? details.batch : dose.batch
    })
  })
  return found ? withStoreFields(store, { doses: doses }) : store
}

// One check-in per day. Partial updates merge, so tapping one effect does not
// erase the others. A day without a check-in stays missing, never zero.
function withCheckin(store, day, patch, now) {
  if (!isCalendarDay(day)) return store
  var current = cleanCheckin((store.checkins || {})[day]) || { effects: {}, benefits: {} }
  var merged = {
    effects: current.effects,
    benefits: current.benefits,
    sleepHours: current.sleepHours,
    sleepBand: current.sleepBand,
    caffeine: current.caffeine,
    coffee: current.coffee,
    ateBefore: current.ateBefore,
    proteinBefore: current.proteinBefore,
    exercised: current.exercised,
    dayOff: current.dayOff,
    note: current.note,
    updatedAt: now
  }
  if (patch.effects) {
    merged.effects = {}
    for (var effectId in current.effects) merged.effects[effectId] = current.effects[effectId]
    for (var nextEffectId in patch.effects) merged.effects[nextEffectId] = patch.effects[nextEffectId]
  }
  if (patch.benefits) {
    merged.benefits = {}
    for (var benefitId in current.benefits) merged.benefits[benefitId] = current.benefits[benefitId]
    for (var nextBenefitId in patch.benefits) merged.benefits[nextBenefitId] = patch.benefits[nextBenefitId]
  }
  var fields = ["sleepHours", "sleepBand", "caffeine", "coffee", "ateBefore", "proteinBefore", "exercised", "dayOff", "note"]
  for (var i = 0; i < fields.length; i++) {
    if (patch[fields[i]] !== undefined) merged[fields[i]] = patch[fields[i]]
  }
  var checkins = {}
  for (var key in store.checkins || {}) checkins[key] = store.checkins[key]
  checkins[day] = cleanCheckin(merged)
  return withStoreFields(store, { checkins: checkins })
}

function withoutCheckin(store, day) {
  if (!store.checkins || store.checkins[day] === undefined) return store
  var checkins = {}
  for (var key in store.checkins) {
    if (key !== day) checkins[key] = store.checkins[key]
  }
  return withStoreFields(store, { checkins: checkins })
}

function excusedWithout(excused, day) {
  var next = {}
  for (var key in excused) {
    if (key !== day) next[key] = excused[key]
  }
  return next
}

// A day with a dose cannot be excused, and neither can a future day.
function withExcuse(store, day, reason, now, dayStartHour) {
  var clean = cleanReason(reason)
  var isPastOrToday = isCalendarDay(day) && day <= dayKey(now, dayStartHour)
  var hasDose = !!doseForDay(store.doses, day, dayStartHour, now)
  if (clean === "" || !isPastOrToday || hasDose) return store
  var excused = excusedWithout(store.excused, day)
  excused[day] = clean
  return withStoreFields(store, { excused: excused })
}

function withoutExcuse(store, day) {
  if (store.excused[day] === undefined) return store
  return withStoreFields(store, { excused: excusedWithout(store.excused, day) })
}

function withoutDay(store, now, dayStartHour) {
  var day = dayKey(now, dayStartHour)
  return withStoreFields(store, {
    doses: store.doses.filter(function (d) { return dayKey(d.at, dayStartHour) !== day }),
    endNotifiedOn: store.endNotifiedOn === day ? "" : store.endNotifiedOn
  })
}

function shiftToday(store, now, dayStartHour, deltaMinutes) {
  var dose = todayDose(store.doses, now, dayStartHour)
  if (!dose) return store
  var at = Math.min(now, dose.at + deltaMinutes * MINUTE)
  var staysInSameDay = dayKey(at, dayStartHour) === dayKey(now, dayStartHour)
  if (!staysInSameDay) return store
  return withDose(store, at, dayStartHour, null, now)
}

// "07:30" for the current day. Returns -1 for bad input or a future time.
function clockToday(clock, now, dayStartHour) {
  var match = /^(\d{1,2}):(\d{2})$/.exec(String(clock || "").trim())
  if (!match) return -1
  var hours = Number(match[1])
  var minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return -1

  var start = keyDate(dayKey(now, dayStartHour))
  start.setHours(dayStartHour, 0, 0, 0)
  var offset = dayMinutes(hours * 60 + minutes, dayStartHour)
  var at = start.getTime() + offset * MINUTE
  return at > now ? -1 : at
}

// ---- Effect.

// Effect level 0..1 (1 = peak) at `hours` after the dose.
function level(hours, durationHours) {
  return rawCurve(hours * REFERENCE_HOURS / durationHours) / PEAK_LEVEL
}

function peakHours(durationHours) {
  return PEAK_HOURS * durationHours / REFERENCE_HOURS
}

function phaseAt(hours, durationHours) {
  if (hours < 0) return "none"
  if (hours >= durationHours) return "over"
  var current = level(hours, durationHours)
  if (current >= 0.9) return "peak"
  if (hours < peakHours(durationHours)) return "rising"
  if (hours < durationHours * 0.8) return "steady"
  return "fading"
}

function effect(doseAt, now, durationHours) {
  var durationMs = durationHours * HOUR
  var elapsedRaw = now - doseAt
  var elapsed = Math.max(0, elapsedRaw)
  var hours = elapsedRaw / HOUR
  return {
    elapsed: elapsed,
    remaining: Math.max(0, durationMs - elapsedRaw),
    fraction: Math.min(1, elapsed / durationMs),
    level: level(hours, durationHours),
    phase: phaseAt(hours, durationHours),
    endsAt: doseAt + durationMs
  }
}

var PHASES = {
  none: { label: "", hint: "" },
  rising: { label: "Subindo", hint: "Ainda subindo. O raciocínio clareia em breve; começa pelo que é leve." },
  peak: { label: "Pico", hint: "Cabeça no máximo. Ataca agora o problema mais difícil do dia." },
  steady: { label: "Estável", hint: "Ainda forte. Bom momento para trabalho longo e contínuo." },
  fading: { label: "Descendo", hint: "Reta final. Fecha o que está aberto e anota o que sobrou." },
  over: { label: "Acabou", hint: "O efeito terminou por hoje." }
}

function phaseLabel(phase) {
  return (PHASES[phase] || PHASES.none).label
}

function phaseHint(phase) {
  return (PHASES[phase] || PHASES.none).hint
}

// ---- Statistics.

function circularMean(minutesList) {
  if (minutesList.length === 0) return null
  var x = 0
  var y = 0
  for (var i = 0; i < minutesList.length; i++) {
    var angle = minutesList[i] / 1440 * 2 * Math.PI
    x += Math.cos(angle)
    y += Math.sin(angle)
  }
  x /= minutesList.length
  y /= minutesList.length
  var mean = Math.atan2(y, x) / (2 * Math.PI) * 1440
  var resultant = Math.min(1, Math.sqrt(x * x + y * y))
  var spread = resultant >= 1 ? 0 : Math.sqrt(-2 * Math.log(resultant)) / (2 * Math.PI) * 1440
  return { minutes: (Math.round(mean) % 1440 + 1440) % 1440, spread: Math.round(spread) }
}

function circularDistance(a, b) {
  var d = Math.abs(a - b) % 1440
  return Math.min(d, 1440 - d)
}

function signedCircularDelta(from, to) {
  var d = ((to - from) % 1440 + 1440) % 1440
  return d > 720 ? d - 1440 : d
}

// The most likely time to take the dose: a kernel density over 15-min slots.
// Recent doses weigh more (30-day half-life), so a new routine wins quickly.
function likelyMinutes(samples, now) {
  if (samples.length === 0) return -1
  var sigma = 35
  var weights = samples.map(function (s) { return Math.pow(0.5, Math.max(0, (now - s.at) / DAY) / 30) })

  function density(center) {
    var total = 0
    for (var i = 0; i < samples.length; i++) {
      var distance = circularDistance(center, samples[i].minutes)
      total += Math.exp(-(distance * distance) / (2 * sigma * sigma)) * weights[i]
    }
    return total
  }

  function bestIn(from, to, step) {
    var best = from
    var bestDensity = -1
    for (var m = from; m <= to; m += step) {
      var value = density(m)
      if (value > bestDensity) {
        bestDensity = value
        best = m
      }
    }
    return best
  }

  var coarse = bestIn(0, 1425, 15)
  var fine = bestIn(coarse - 15, coarse + 15, 5)
  return (fine % 1440 + 1440) % 1440
}

// An excused day keeps the streak alive without adding to it, and it leaves the
// adherence count. A dose on the same day wins over the excuse.
function stats(doses, now, dayStartHour, windowStart, windowEnd, excused) {
  doses = canonicalDoses(doses, dayStartHour, now)
  var hourCounts = []
  for (var h = 0; h < 24; h++) hourCounts.push(0)

  var byDay = {}
  var samples = []
  var weekday = []
  var weekend = []
  var insideWindow = 0
  for (var i = 0; i < doses.length; i++) {
    var at = doses[i].at
    var minutes = minutesOfDay(at)
    hourCounts[Math.floor(minutes / 60)]++
    if (inWindow(minutes, windowStart, windowEnd, dayStartHour)) insideWindow++
    byDay[dayKey(at, dayStartHour)] = minutes
    samples.push({ at: at, minutes: minutes })
    var weekDay = keyDate(dayKey(at, dayStartHour)).getDay()
    if (weekDay === 0 || weekDay === 6) weekend.push(minutes)
    else weekday.push(minutes)
  }

  var today = dayKey(now, dayStartHour)

  var excuses = {}
  for (var excusedKey in excused || {}) {
    if (byDay[excusedKey] === undefined) excuses[excusedKey] = excused[excusedKey]
  }

  function isCovered(key) {
    return byDay[key] !== undefined || excuses[key] !== undefined
  }

  var streak = 0
  var cursor = isCovered(today) ? today : shiftKey(today, -1)
  while (isCovered(cursor)) {
    if (byDay[cursor] !== undefined) streak++
    cursor = shiftKey(cursor, -1)
  }

  var keys = Object.keys(byDay).sort()
  var coveredKeys = keys.concat(Object.keys(excuses)).sort()
  var bestStreak = 0
  var run = 0
  for (var k = 0; k < coveredKeys.length; k++) {
    var continuesRun = k > 0 && coveredKeys[k] === shiftKey(coveredKeys[k - 1], 1)
    if (!continuesRun) run = 0
    if (byDay[coveredKeys[k]] !== undefined) run++
    if (run > bestStreak) bestStreak = run
  }

  var days = []
  for (var back = 29; back >= 0; back--) {
    var key = shiftKey(today, -back)
    var taken = byDay[key] !== undefined
    days.push({
      key: key,
      taken: taken,
      excused: excuses[key] || "",
      minutes: taken ? byDay[key] : -1,
      inWindow: taken && inWindow(byDay[key], windowStart, windowEnd, dayStartHour),
      isToday: back === 0,
      weekDay: keyDate(key).getDay()
    })
  }

  var firstKey = keys.length > 0 ? keys[0] : today
  var windowDays = Math.max(1, Math.min(30, daysBetween(firstKey, today) + 1))
  var takenInWindow = 0
  var excusedInWindow = 0
  for (var w = days.length - windowDays; w < days.length; w++) {
    if (days[w].taken) takenInWindow++
    else if (days[w].excused !== "") excusedInWindow++
  }
  var expectedDays = windowDays - excusedInWindow
  var excusedRecent = days.filter(function (day) { return day.excused !== "" }).length

  var peakHour = -1
  var peakCount = 0
  for (var hour = 0; hour < 24; hour++) {
    if (hourCounts[hour] > peakCount) {
      peakCount = hourCounts[hour]
      peakHour = hour
    }
  }

  var allMinutes = samples.map(function (s) { return s.minutes })
  var mean = circularMean(allMinutes)
  var weekdayMean = circularMean(weekday)
  var weekendMean = circularMean(weekend)

  var earliest = -1
  var latest = -1
  for (var s = 0; s < allMinutes.length; s++) {
    var relative = dayMinutes(allMinutes[s], dayStartHour)
    if (earliest < 0 || relative < dayMinutes(earliest, dayStartHour)) earliest = allMinutes[s]
    if (latest < 0 || relative > dayMinutes(latest, dayStartHour)) latest = allMinutes[s]
  }

  return {
    total: doses.length,
    streak: streak,
    bestStreak: bestStreak,
    days: days,
    windowDays: windowDays,
    takenInWindow: takenInWindow,
    expectedDays: expectedDays,
    excusedRecent: excusedRecent,
    adherence: expectedDays > 0 ? takenInWindow / expectedDays : 0,
    hourCounts: hourCounts,
    peakHour: peakHour,
    peakShare: doses.length > 0 ? peakCount / doses.length : 0,
    inWindowCount: insideWindow,
    inWindowShare: doses.length > 0 ? insideWindow / doses.length : 0,
    likelyMinutes: likelyMinutes(samples, now),
    meanMinutes: mean ? mean.minutes : -1,
    spreadMinutes: mean ? mean.spread : -1,
    weekdayMinutes: weekdayMean ? weekdayMean.minutes : -1,
    weekendMinutes: weekendMean ? weekendMean.minutes : -1,
    weekendDelta: weekdayMean && weekendMean ? signedCircularDelta(weekdayMean.minutes, weekendMean.minutes) : 0,
    earliestMinutes: earliest,
    latestMinutes: latest
  }
}

// ---- Dose window. The dose belongs between `windowStart` and `windowEnd`
// (08:00–13:00 by default): later, the 10 h effect runs into the night.

var CLOSING_MINUTES = 60

function clockMinutes(value, fallback) {
  var match = /^(\d{1,2}):(\d{2})$/.exec(String(value === undefined || value === null ? "" : value).trim())
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return fallback
  return Number(match[1]) * 60 + Number(match[2])
}

function inWindow(minutes, windowStart, windowEnd, dayStartHour) {
  var relative = dayMinutes(minutes, dayStartHour)
  return relative >= dayMinutes(windowStart, dayStartHour) && relative < dayMinutes(windowEnd, dayStartHour)
}

// "early" before the window, "open" inside it, "closing" in its last hour,
// "late" after it.
function windowPhase(now, windowStart, windowEnd, dayStartHour) {
  var current = dayMinutes(minutesOfDay(now), dayStartHour)
  var start = dayMinutes(windowStart, dayStartHour)
  var end = dayMinutes(windowEnd, dayStartHour)
  if (current < start) return "early"
  if (current >= end) return "late"
  if (end - current <= CLOSING_MINUTES) return "closing"
  return "open"
}

function minutesUntil(now, targetMinutes, dayStartHour) {
  return dayMinutes(targetMinutes, dayStartHour) - dayMinutes(minutesOfDay(now), dayStartHour)
}

// ---- Weekly check-in summary and per-lab comparison.
//
// This only organizes the record. It never recommends changing lab or dose:
// averages over few days are unstable, and sleep, caffeine, food and dose
// timing usually explain more variation than the manufacturer.

function scoreSummary(rows, catalog, group) {
  return catalog.map(function (item) {
    var total = 0
    var count = 0
    var moderateOrStrong = 0
    for (var i = 0; i < rows.length; i++) {
      var value = rows[i].checkin && rows[i].checkin[group] ? rows[i].checkin[group][item.id] : undefined
      if (value === undefined) continue
      total += value
      count++
      if (value >= 2) moderateOrStrong++
    }
    return {
      id: item.id,
      label: item.label,
      days: count,
      mean: count > 0 ? total / count : null,
      moderateOrStrong: moderateOrStrong
    }
  })
}

function checkinRows(store, dayStartHour, now) {
  var doseByDay = {}
  var canonical = canonicalDoses(store.doses, dayStartHour, now)
  for (var i = 0; i < canonical.length; i++) {
    doseByDay[dayKey(canonical[i].at, dayStartHour)] = canonical[i]
  }
  var rows = []
  for (var day in store.checkins || {}) {
    rows.push({ day: day, dose: doseByDay[day] || null, checkin: store.checkins[day] })
  }
  rows.sort(function (a, b) { return a.day < b.day ? -1 : 1 })
  return rows
}

function weeklySummary(store, now, dayStartHour) {
  var today = dayKey(now, dayStartHour)
  var weekStart = shiftKey(today, -6)
  var previousStart = shiftKey(today, -34)
  var rows = checkinRows(store, dayStartHour, now)
  var week = rows.filter(function (row) { return row.day >= weekStart && row.day <= today })
  var previous = rows.filter(function (row) { return row.day >= previousStart && row.day < weekStart })

  var effects = scoreSummary(week, SIDE_EFFECTS, "effects")
  var previousEffects = scoreSummary(previous, SIDE_EFFECTS, "effects")
  for (var i = 0; i < effects.length; i++) {
    effects[i].previousMean = previousEffects[i].mean
    effects[i].previousDays = previousEffects[i].days
    effects[i].trend = effects[i].mean !== null && previousEffects[i].mean !== null
      ? effects[i].mean - previousEffects[i].mean : null
  }

  var byLabMap = {}
  for (var r = 0; r < rows.length; r++) {
    var lab = rows[r].dose && rows[r].dose.lab ? rows[r].dose.lab : ""
    if (lab === "") continue
    if (!byLabMap[lab]) byLabMap[lab] = []
    byLabMap[lab].push(rows[r])
  }
  var byLab = Object.keys(byLabMap).sort().map(function (lab) {
    var labRows = byLabMap[lab]
    return {
      lab: lab,
      days: labRows.length,
      sufficient: labRows.length >= MIN_LAB_DAYS,
      effects: scoreSummary(labRows, SIDE_EFFECTS, "effects"),
      benefits: scoreSummary(labRows, BENEFITS, "benefits")
    }
  })

  return {
    today: today,
    weekStart: weekStart,
    checkinDays: week.length,
    previousCheckinDays: previous.length,
    effects: effects,
    benefits: scoreSummary(week, BENEFITS, "benefits"),
    byLab: byLab
  }
}


// ---- Variable insights.
//
// Descriptive association only: each side needs enough days and a material
// mean difference before anything is shown. This never diagnoses, proves
// causation, or recommends changing dose, food, coffee, or sleep.

function insightGroup(checkin, variableId) {
  if (!checkin) return null
  if (variableId === "sleep") {
    var band = checkin.sleepBand || (checkin.sleepHours !== undefined ? sleepBandForHours(checkin.sleepHours) : null)
    if (!band) return null
    return band === "lt6" || band === "6to7" ? "low" : "high"
  }
  if (variableId === "coffee") {
    if (typeof checkin.coffee === "boolean") return checkin.coffee ? "high" : "low"
    if (checkin.caffeine !== undefined) return checkin.caffeine === "none" ? "low" : "high"
    return null
  }
  if (variableId === "protein") {
    return typeof checkin.proteinBefore === "boolean" ? (checkin.proteinBefore ? "high" : "low") : null
  }
  return null
}

var INSIGHT_VARIABLES = [
  { id: "sleep", lowLabel: "dormiu menos de 7h", highLabel: "dormiu 7h ou mais" },
  { id: "coffee", lowLabel: "não tomou café", highLabel: "tomou café" },
  { id: "protein", lowLabel: "não comeu proteína antes", highLabel: "comeu proteína antes" }
]

function variableInsights(store, dayStartHour, now) {
  var rows = checkinRows(store, dayStartHour, now)
  var markedDays = 0
  var comparableDays = 0
  rows.forEach(function (row) {
    if (!row.dose) return
    var hasVariable = INSIGHT_VARIABLES.some(function (variable) {
      return insightGroup(row.checkin, variable.id) !== null
    })
    var hasEffect = Object.keys(row.checkin.effects || {}).length > 0
    if (hasVariable) markedDays++
    if (hasVariable && hasEffect) comparableDays++
  })

  var insights = []
  INSIGHT_VARIABLES.forEach(function (variable) {
    var best = null
    SIDE_EFFECTS.forEach(function (effectItem) {
      var groups = { low: { total: 0, days: 0 }, high: { total: 0, days: 0 } }
      rows.forEach(function (row) {
        if (!row.dose) return
        var group = insightGroup(row.checkin, variable.id)
        var value = row.checkin.effects ? row.checkin.effects[effectItem.id] : undefined
        if (!group || value === undefined) return
        groups[group].total += value
        groups[group].days++
      })
      if (groups.low.days < MIN_INSIGHT_DAYS_PER_GROUP || groups.high.days < MIN_INSIGHT_DAYS_PER_GROUP) return
      var lowMean = groups.low.total / groups.low.days
      var highMean = groups.high.total / groups.high.days
      var difference = highMean - lowMean
      if (Math.abs(difference) < MIN_INSIGHT_DIFFERENCE) return
      var candidate = {
        variableId: variable.id,
        effectId: effectItem.id,
        effectLabel: effectItem.label,
        lowLabel: variable.lowLabel,
        highLabel: variable.highLabel,
        lowDays: groups.low.days,
        highDays: groups.high.days,
        lowMean: lowMean,
        highMean: highMean,
        difference: difference
      }
      if (!best || Math.abs(candidate.difference) > Math.abs(best.difference)) best = candidate
    })
    if (best) insights.push(best)
  })

  insights.sort(function (a, b) { return Math.abs(b.difference) - Math.abs(a.difference) })
  return {
    markedDays: markedDays,
    comparableDays: comparableDays,
    minimumDaysPerGroup: MIN_INSIGHT_DAYS_PER_GROUP,
    minimumDifference: MIN_INSIGHT_DIFFERENCE,
    insights: insights
  }
}

function insightLine(insight) {
  var higher = insight.difference > 0
  return "Nos dias em que você " + (higher ? insight.highLabel : insight.lowLabel)
    + ", " + insight.effectLabel.toLowerCase() + " apareceu maior em média ("
    + meanLabel(higher ? insight.highMean : insight.lowMean) + "/3 em "
    + (higher ? insight.highDays : insight.lowDays) + " dias) do que nos dias em que você "
    + (higher ? insight.lowLabel : insight.highLabel) + " ("
    + meanLabel(higher ? insight.lowMean : insight.highMean) + "/3 em "
    + (higher ? insight.lowDays : insight.highDays) + " dias)."
}

function meanLabel(mean) {
  return mean === null ? "–" : mean.toFixed(1).replace(".", ",")
}

function weeklyLines(summary, insights) {
  var lines = []
  if (summary.checkinDays === 0) {
    lines.push("Sem check-in nos últimos 7 dias. Registre como foi hoje para o resumo aparecer.")
    return lines
  }
  lines.push("Check-ins na semana: " + summary.checkinDays + " de 7 dias.")
  var ranked = summary.effects.filter(function (effect) { return effect.days > 0 })
    .sort(function (a, b) { return b.mean - a.mean })
  for (var i = 0; i < Math.min(4, ranked.length); i++) {
    var effect = ranked[i]
    var line = effect.label + ": média " + meanLabel(effect.mean) + "/3"
      + " · " + effect.moderateOrStrong + (effect.moderateOrStrong === 1 ? " dia moderado/forte" : " dias moderados/fortes")
    if (effect.trend !== null && Math.abs(effect.trend) >= 0.3) {
      line += " · " + (effect.trend > 0 ? "subiu" : "caiu") + " vs. 4 semanas anteriores"
    }
    lines.push(line)
  }
  for (var b = 0; b < summary.benefits.length; b++) {
    var benefit = summary.benefits[b]
    if (benefit.days > 0) lines.push(benefit.label + ": média " + meanLabel(benefit.mean) + "/3")
  }
  for (var l = 0; l < summary.byLab.length; l++) {
    var lab = summary.byLab[l]
    if (!lab.sufficient) {
      lines.push(lab.lab + ": " + lab.days + (lab.days === 1 ? " dia registrado" : " dias registrados")
        + " — dados insuficientes para comparar (mínimo " + MIN_LAB_DAYS + ").")
    } else {
      var top = lab.effects.filter(function (item) { return item.days > 0 })
        .sort(function (a, b) { return b.mean - a.mean })[0]
      var focus = lab.benefits.filter(function (item) { return item.id === "focus" })[0]
      var effectText = top
        ? "efeito mais alto " + top.label.toLowerCase() + " " + meanLabel(top.mean) + "/3"
        : "sem efeitos colaterais pontuados"
      lines.push(lab.lab + " (" + lab.days + " dias): " + effectText
        + " · foco " + (focus && focus.mean !== null ? meanLabel(focus.mean) : "–") + "/3.")
    }
  }
  if (insights && insights.insights && insights.insights.length > 0) {
    lines.push("Padrões observados (associação, não causa):")
    insights.insights.forEach(function (insight) { lines.push(insightLine(insight)) })
  }
  lines.push("Registro para conversar com quem prescreve; não é recomendação de trocar de laboratório ou dose.")
  return lines
}

function csvCell(value) {
  var text = value === undefined || value === null ? "" : String(value)
  return /[",\n;]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}

function exportCsv(store, dayStartHour, now) {
  var doseByDay = {}
  var canonical = canonicalDoses(store.doses, dayStartHour, now)
  for (var i = 0; i < canonical.length; i++) {
    doseByDay[dayKey(canonical[i].at, dayStartHour)] = canonical[i]
  }
  var days = {}
  for (var doseDay in doseByDay) days[doseDay] = true
  for (var checkinDay in store.checkins || {}) days[checkinDay] = true
  var header = ["data", "horario_dose", "laboratorio", "dose_mg", "lote"]
    .concat(SIDE_EFFECTS.map(function (item) { return item.id }))
    .concat(BENEFITS.map(function (item) { return item.id }))
    .concat(["sono_horas", "sono_faixa", "cafe", "cafeina", "comeu_antes", "proteina_antes", "exercicio", "folga", "nota"])
  var lines = [header.join(";")]
  Object.keys(days).sort().forEach(function (day) {
    var dose = doseByDay[day]
    var checkin = (store.checkins || {})[day] || { effects: {}, benefits: {} }
    var row = [day, dose ? clockLabel(dose.at) : "", dose ? dose.lab || "" : "",
      dose && dose.doseMg ? dose.doseMg : "", dose ? dose.batch || "" : ""]
    SIDE_EFFECTS.forEach(function (item) { row.push(checkin.effects[item.id]) })
    BENEFITS.forEach(function (item) { row.push(checkin.benefits[item.id]) })
    row.push(checkin.sleepHours, checkin.sleepBand || "",
      checkin.coffee === undefined ? "" : checkin.coffee ? "sim" : "não",
      checkin.caffeine || "",
      checkin.ateBefore === undefined ? "" : checkin.ateBefore ? "sim" : "não",
      checkin.proteinBefore === undefined ? "" : checkin.proteinBefore ? "sim" : "não",
      checkin.exercised === undefined ? "" : checkin.exercised ? "sim" : "não",
      checkin.dayOff === undefined ? "" : checkin.dayOff ? "sim" : "não",
      checkin.note || "")
    lines.push(row.map(csvCell).join(";"))
  })
  return lines.join("\n") + "\n"
}

function exportText(store, now, dayStartHour) {
  var summary = weeklySummary(store, now, dayStartHour)
  return "Lisdexanfetamina — resumo de " + dayLabel(summary.weekStart) + " a " + dayLabel(summary.today) + "\n"
    + weeklyLines(summary, variableInsights(store, dayStartHour, now)).join("\n") + "\n"
}

// ---- Labels.

function clockLabel(ms) {
  var d = new Date(ms)
  return pad(d.getHours()) + ":" + pad(d.getMinutes())
}

function minutesLabel(minutes) {
  if (minutes < 0) return "--:--"
  var m = (Math.round(minutes) % 1440 + 1440) % 1440
  return pad(Math.floor(m / 60)) + ":" + pad(m % 60)
}

function durationLabel(ms) {
  var total = Math.max(0, Math.round(ms / MINUTE))
  var hours = Math.floor(total / 60)
  var minutes = total % 60
  if (hours === 0) return minutes + "min"
  if (minutes === 0) return hours + "h"
  return hours + "h" + pad(minutes)
}

function deltaLabel(minutes) {
  var size = Math.abs(Math.round(minutes))
  var text = size >= 60 ? durationLabel(size * MINUTE) : size + "min"
  return text
}

var EXCUSE_REASONS = [
  { id: "sick", label: "Doente" },
  { id: "pause", label: "Pausa" },
  { id: "out", label: "Sem remédio" }
]

// Reasons sent over IPC may be free text; those show as written.
function reasonLabel(reason) {
  for (var i = 0; i < EXCUSE_REASONS.length; i++) {
    if (EXCUSE_REASONS[i].id === reason) return EXCUSE_REASONS[i].label
  }
  return reason
}

var WEEKDAY_NAMES = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"]

function dayLabel(key) {
  var d = keyDate(key)
  return WEEKDAY_NAMES[d.getDay()] + " " + pad(d.getDate()) + "/" + pad(d.getMonth() + 1)
}

var WEEKDAY_INITIALS = ["D", "S", "T", "Q", "Q", "S", "S"]

function weekdayInitial(weekDay) {
  return WEEKDAY_INITIALS[weekDay] || ""
}
