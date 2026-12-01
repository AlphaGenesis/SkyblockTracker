// Pure helpers shared by the UI and the tests (no DOM here).
(function (root) {
  const UNIT_MS = { minutes: 6e4, hours: 36e5, days: 864e5, weeks: 6048e5 };
  // A Skyblock year lasts 124 real hours. Reference reset: Tue 24 Nov 2026 14:55 Paris time (UTC+1) = 13:55 UTC.
  const SB_YEAR_ANCHOR = Date.UTC(2026, 10, 24, 13, 55);
  const SB_YEAR_MIN = 124 * 60;

  const trim = (x, d) => { let r = x.toFixed(d); if (r.indexOf('.') >= 0) r = r.replace(/0+$/, '').replace(/\.$/, ''); return r; };
  const fmt = (n) => {
    const a = Math.abs(n);
    if (a >= 1e9) return trim(a / 1e9, 2) + 'B';
    if (a >= 1e6) return trim(a / 1e6, a >= 1e8 ? 0 : 1) + 'M';
    if (a >= 1e3) return trim(a / 1e3, a >= 1e5 ? 0 : 1) + 'K';
    return String(Math.round(a));
  };
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(n);

  // "300m", "1.2b", "450k", "2500" -> number, anything else -> null
  const parse = (str) => {
    const t = String(str ?? '').trim().toLowerCase().replace(/\s/g, '').replace(',', '.');
    const m = t.match(/^(\d*\.?\d+)([kmb]?)$/);
    return m ? parseFloat(m[1]) * { '': 1, k: 1e3, m: 1e6, b: 1e9 }[m[2]] : null;
  };

  // k-th step from anchor a. Days/weeks use calendar math so 08:00 stays 08:00 across DST.
  const stepAt = (a, every, unit, k) => {
    const ms = every * UNIT_MS[unit];
    if (ms % 864e5 === 0) { // whole days
      const d = new Date(a);
      d.setDate(d.getDate() + k * (ms / 864e5));
      return d.getTime();
    }
    return a + k * ms;
  };
  // 1530 -> { d: 1, h: 1, m: 30 }
  const splitMin = (min) => ({ d: Math.floor(min / 1440), h: Math.floor((min % 1440) / 60), m: min % 60 });
  const everyText = (every, unit) => {
    const min = every * UNIT_MS[unit] / 6e4, s = splitMin(min);
    if (min === 1440) return 'Every day';
    if (min === 60) return 'Every hour';
    if (min === 10080) return 'Every week';
    return 'Every ' + [s.d && s.d + 'd', s.h && s.h + 'h', s.m && s.m + 'min'].filter(Boolean).join(' ');
  };
  // largest k with stepAt(k) <= t (k can be negative)
  const indexAt = (a, every, unit, t) => {
    let k = Math.floor((t - a) / (every * UNIT_MS[unit]));
    while (stepAt(a, every, unit, k) > t) k--;
    while (stepAt(a, every, unit, k + 1) <= t) k++;
    return k;
  };

  // To Do: the current period is [from, next). It is done if it was ticked inside that period.
  const todoState = (t, now) => {
    if (t.sbYear) t = { start: SB_YEAR_ANCHOR, every: SB_YEAR_MIN, unit: 'minutes', doneAt: t.doneAt };
    const a = new Date(t.start).getTime();
    const every = t.every > 0 ? t.every : 1; // guard against a zero interval (hand-edited data)
    const k = indexAt(a, every, t.unit, now);
    const from = stepAt(a, every, t.unit, k);
    return { from, next: stepAt(a, every, t.unit, k + 1), done: !!t.doneAt && new Date(t.doneAt).getTime() >= from };
  };

  // Time zones. tzOffset: minutes east of UTC for an IANA zone at an instant. zonedMs: a wall date + time in a zone → instant.
  const tzFmt = new Map();
  const tzOffset = (tz, ms) => {
    if (!tzFmt.has(tz)) tzFmt.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
    const p = {};
    for (const x of tzFmt.get(tz).formatToParts(ms)) p[x.type] = +x.value;
    return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 6e4);
  };
  const zonedMs = (date, time, tz) => {
    const [y, mo, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number);
    const wall = Date.UTC(y, mo - 1, d, h, mi);
    const guess = wall - tzOffset(tz, wall) * 6e4;
    return wall - tzOffset(tz, guess) * 6e4; // second pass settles days when the offset changes (DST)
  };
  const shiftTz = (ms, fromTz, toTz) => (fromTz === toTz ? ms : ms + (tzOffset(toTz, ms) - tzOffset(fromTz, ms)) * 6e4);

  // Event length in minutes. Events saved before durations existed have an end time instead (past midnight = next day).
  const eventMin = (ev) => {
    if (ev.dur != null) return ev.dur;
    const m = (new Date('2000-01-01T' + ev.end) - new Date('2000-01-01T' + ev.start)) / 6e4;
    return m > 0 ? m : m + 1440;
  };

  // Every occurrence of an event that overlaps [from, to).
  const occurrences = (ev, from, to) => {
    let s = ev.tz ? zonedMs(ev.date, ev.start, ev.tz) : new Date(ev.date + 'T' + ev.start).getTime();
    const dur = eventMin(ev) * 6e4;
    let r = ev.repeat && ev.repeat.every > 0 ? ev.repeat : null; // a zero interval would loop forever
    if (ev.repeat && ev.repeat.sbYear) { s = SB_YEAR_ANCHOR; r = Object.assign({}, ev.repeat, { every: SB_YEAR_MIN, unit: 'minutes' }); }
    if (!r) return s < to && s + dur > from ? [{ start: s, end: s + dur }] : [];
    const max = r.end === 'after' ? r.count : Infinity;
    const until = r.end === 'date' && r.until ? new Date(r.until + 'T23:59:59').getTime() : Infinity;
    const out = [];
    for (let k = Math.max(0, indexAt(s, r.every, r.unit, from - dur)); k < max; k++) {
      const o = stepAt(s, r.every, r.unit, k);
      if (o >= to || o > until) break;
      if (o + dur > from) out.push({ start: o, end: o + dur });
    }
    return out;
  };

  // HOTM "Quick Forge": 10% + 0.5% per level (levels 1-19), 30% at max level 20 (from NEU hotmlayout.json)
  const qfPct = (lvl) => (!lvl ? 0 : lvl >= 20 ? 30 : 10 + lvl * 0.5);
  const forgeEnd = (startMs, sec, lvl) => startMs + Math.round(sec * 1000 * (1 - qfPct(lvl) / 100));
  const secText = (s) => {
    if (s < 60) return Math.round(s) + 's';
    const m = Math.round(s / 60), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    return [d && d + 'd', h && h + 'h', mm && mm + 'm'].filter(Boolean).join(' ');
  };

  // Stats chart: group dated values [{t, key, v}] into day/week/month buckets covering [from, to)
  const bucketStart = (ms, group) => {
    const d = new Date(ms); d.setHours(0, 0, 0, 0);
    if (group === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    if (group === 'month') d.setDate(1);
    return d.getTime();
  };
  const nextBucket = (ms, group) => {
    const d = new Date(ms);
    if (group === 'month') d.setMonth(d.getMonth() + 1); else d.setDate(d.getDate() + (group === 'week' ? 7 : 1));
    return d.getTime();
  };
  const buckets = (events, from, to, group, max = 180) => {
    const out = [], idx = new Map();
    for (let s = bucketStart(from, group); s < to; s = nextBucket(s, group)) { idx.set(s, out.length); out.push({ start: s, byKey: {}, total: 0 }); }
    for (const e of events) {
      const b = out[idx.get(bucketStart(e.t, group))];
      if (!b) continue;
      b.byKey[e.key] = (b.byKey[e.key] || 0) + e.v;
      b.total += e.v;
    }
    return out.slice(-max); // shortcut: very long ranges keep only the latest buckets
  };

  // Candles of the running total inside [bks[0].start, to): open, close, high, low per bucket
  const candles = (events, bks, to) => {
    const ev = events.filter((e) => bks.length && e.t >= bks[0].start && e.t < to).sort((a, b) => a.t - b.t);
    let run = 0, i = 0;
    return bks.map((b, j) => {
      const end = j + 1 < bks.length ? bks[j + 1].start : to, o = run;
      let hi = run, lo = run;
      for (; i < ev.length && ev[i].t < end; i++) { run += ev[i].v; hi = Math.max(hi, run); lo = Math.min(lo, run); }
      return { o, c: run, hi, lo };
    });
  };

  // Split a purchase when only n of qty items are sold. A lot price is shared pro rata; the two parts always add up to the original.
  const splitBuy = (price, unit, qty, n) => {
    if (unit !== 'lot') return { sold: price, rest: price };
    const rest = Math.round((price * (qty - n)) / qty);
    return { sold: price - rest, rest };
  };

  // Hypixel sell fees for one sale. AH (BIN): listing fee 1% < 10M, 2% < 100M, else 2.5%, plus 1% claim tax from 1M; duration fee ignored.
  // Each AH listing is taxed on its own, so with a per-item price the tier comes from one item. Bazaar: a flat rate (1.25% → 1% with perks).
  const ahFee = (p) => p * ((p < 10e6 ? 0.01 : p < 100e6 ? 0.02 : 0.025) + (p >= 1e6 ? 0.01 : 0));
  const sellFees = (market, price, n, each, bzPct) => {
    const total = each ? price * n : price;
    return Math.round(market === 'bz' ? (total * bzPct) / 100 : each ? n * ahFee(price) : ahFee(total));
  };

  // Archfiend dice: every roll costs coins; a 6 pays out coins, a 7 drops an Archfiend Dye. Either one ends the dice.
  const DICE = {
    af: { name: 'Archfiend Dice', roll: 666700, six: 15e6, odds6: '1 in 24', odds7: '1 in 6,666' },
    hc: { name: 'High Class Archfiend Dice', roll: 6.7e6, six: 100e6, odds6: '1 in 16', odds7: '1 in 666' },
  };
  // d: { type, paid, rolls, end: null | { kind: 'six' | 'dye', dye } } → coins spent so far, payout, result
  const diceResult = (d) => {
    const spent = d.paid + d.rolls * DICE[d.type].roll;
    const payout = !d.end ? 0 : d.end.kind === 'six' ? DICE[d.type].six : d.end.dye;
    return { spent, payout, pnl: payout - spent };
  };

  // One-field duration: "1d 2h 30m", "120m", "2h30", "1.5h", "90" (plain number = minutes) → whole minutes, or null if unreadable.
  const parseDhm = (str) => {
    const t = String(str).toLowerCase().replace(/\s+/g, '').replace(/min/g, 'm');
    if (!t || !/^(\d+(\.\d+)?[dhm]?)+$/.test(t)) return null;
    let min = 0, last = '';
    for (const [, n, u] of t.matchAll(/(\d+(?:\.\d+)?)([dhm]?)/g)) {
      const unit = u || (last === 'd' ? 'h' : 'm'); // "2h30" → 30 minutes, "1d4" → 4 hours
      min += Number(n) * { d: 1440, h: 60, m: 1 }[unit];
      last = unit;
    }
    return Math.round(min);
  };
  const fmtDhm = (min) => {
    const s = splitMin(Math.max(0, Math.round(min || 0)));
    return [s.d && s.d + 'd', s.h && s.h + 'h', s.m && s.m + 'm'].filter(Boolean).join(' ') || '0m';
  };

  // ---- SkyBlock calendar. Year 1 began 11 Jun 2019 17:55 UTC; 12 months of 31 days, 1 day = 20 real minutes, 1 hour = 50 s.
  const SB_EPOCH = Date.UTC(2019, 5, 11, 17, 55), SB_DAY = 20 * 6e4, SB_HOUR = 50e3, SB_YEAR_MS = SB_YEAR_MIN * 6e4;
  const SB_MONTHS = ['Early Spring', 'Spring', 'Late Spring', 'Early Summer', 'Summer', 'Late Summer', 'Early Autumn', 'Autumn', 'Late Autumn', 'Early Winter', 'Winter', 'Late Winter'];
  const sbTime = (year, month, day, hour = 0) => SB_EPOCH + (year - 1) * SB_YEAR_MS + ((month - 1) * 31 + day - 1) * SB_DAY + hour * SB_HOUR;
  const sbDate = (ms) => {
    const t = ms - SB_EPOCH, y = Math.floor(t / SB_YEAR_MS), r = t - y * SB_YEAR_MS, d = Math.floor(r / SB_DAY);
    return { year: y + 1, month: Math.floor(d / 31) + 1, day: (d % 31) + 1, hour: Math.floor((r - d * SB_DAY) / SB_HOUR) };
  };
  // Recurring SkyBlock events (dates from the SkyBlock wiki "Events" and "Mayor Election" pages; DA / Jacob's / Cult as in the NEU mod).
  // hourly: [minute, length in min] each real hour · days: [[fromMonth, fromDay, toMonth, toDay]] every year · monthly: [fromDay, toDay] every month
  // cult: those days of every month, 6 real minutes · mayor: only while that mayor is in office · tenure: the whole term
  const HYP_EVENTS = [
    { key: 'da', name: 'Dark Auction', group: 'Frequent', color: 'violet', hourly: [55, 5], desc: 'Bid on rare items at the Dark Auction in the Hub (Wither Cloak).' },
    { key: 'jacob', name: "Jacob's Farming Contest", group: 'Frequent', color: 'green', hourly: [15, 20], desc: 'Farming contest for 3 crops. Talk to Jacob in the Hub.' },
    { key: 'cult', name: 'Cult of the Fallen Star', group: 'Frequent', color: 'teal', cult: [7, 14, 21, 28], desc: 'The cult meets near the Star in the Dwarven Mines (days 7, 14, 21 and 28 of every month).' },
    { key: 'zoo', name: 'Traveling Zoo', group: 'Calendar', color: 'gold', days: [[4, 1, 4, 3], [10, 1, 10, 3]], desc: 'Oringo sells a legendary pet in the Hub (Early Summer 1–3 and Early Winter 1–3).' },
    { key: 'spooky', name: 'Spooky Festival', group: 'Calendar', color: 'orange', days: [[8, 29, 8, 31]], desc: 'Autumn 29–31. Kill spooky mobs for candy.' },
    { key: 'jerry', name: 'Season of Jerry', group: 'Calendar', color: 'red', days: [[12, 24, 12, 26]], desc: "Late Winter 24–26. Defend Jerry's Workshop." },
    { key: 'newyear', name: 'New Year Celebration', group: 'Calendar', color: 'pink', days: [[12, 29, 12, 31]], desc: 'Late Winter 29–31. The Baker hands out New Year Cakes.' },
    { key: 'hoppity', name: "Hoppity's Hunt", group: 'Calendar', color: 'amber', days: [[1, 1, 3, 31]], desc: 'Early Spring 1 – Late Spring 31. Find chocolate eggs.' },
    { key: 'harvest', name: 'Harvest Feast', group: 'Calendar', color: 'lime', days: [[7, 1, 9, 31]], desc: 'Early Autumn 1 – Late Autumn 31.' },
    { key: 'booth', name: 'Election opens', group: 'Election', color: 'blue', days: [[6, 27, 6, 27]], desc: 'Late Summer 27: the election booth opens in the Community Center.' },
    { key: 'newmayor', name: 'New mayor', group: 'Election', color: 'blue', days: [[3, 27, 3, 27]], desc: 'Late Spring 27: the election ends and the winner becomes mayor.' },
    { key: 'fishfest', name: 'Fishing Festival', group: 'Mayor', mayor: 'Marina', color: 'cyan', monthly: [1, 3], desc: "Marina's perk: days 1–3 of every month, sharks spawn." },
    { key: 'stonks', name: 'Stonks Auction', group: 'Mayor', mayor: 'Diaz', color: 'gold', monthly: [27, 31], desc: "Diaz's perk: bid for Stock of Stonks, days 27–31 of every month." },
    { key: 'fiesta', name: 'Mining Fiesta', group: 'Mayor', mayor: 'Cole', color: 'orange', tenure: true, desc: "Cole's perk: Mining Fiesta for the whole term." },
    { key: 'mytho', name: 'Mythological Ritual', group: 'Mayor', mayor: 'Diana', color: 'green', tenure: true, desc: "Diana's perk: Griffin burrows in the Hub for the whole term." },
    { key: 'carnival', name: 'Carnival', group: 'Mayor', mayor: 'Foxy', color: 'pink', tenure: true, desc: "Foxy's perk: the Carnival is open in the Hub for the whole term." },
  ];
  // Occurrences of one event overlapping [from, to). term: { mayor, start, end } of the mayor in office, or null.
  const hypOccurrences = (ev, from, to, term) => {
    let lo = from, hi = to;
    if (ev.mayor) {
      if (!term || term.mayor !== ev.mayor) return [];
      lo = Math.max(from, term.start); hi = Math.min(to, term.end);
      if (lo >= hi) return [];
      if (ev.tenure) return [{ start: term.start, end: term.end }];
    }
    const out = [], add = (s, e) => { if (s < hi && e > lo) out.push({ start: s, end: e }); };
    if (ev.hourly) {
      for (let h = Math.floor(lo / 36e5) * 36e5 - 36e5; h < hi; h += 36e5) add(h + ev.hourly[0] * 6e4, h + (ev.hourly[0] + ev.hourly[1]) * 6e4);
      return out;
    }
    const y0 = sbDate(lo).year - 1, y1 = sbDate(hi).year;
    for (let y = y0; y <= y1; y++) {
      if (ev.days) for (const [m1, d1, m2, d2] of ev.days) add(sbTime(y, m1, d1), sbTime(y, m2, d2) + SB_DAY);
      for (let m = 1; m <= 12; m++) {
        if (ev.monthly) add(sbTime(y, m, ev.monthly[0]), sbTime(y, m, ev.monthly[1]) + SB_DAY);
        if (ev.cult) for (const d of ev.cult) add(sbTime(y, m, d), sbTime(y, m, d) + 6 * 6e4);
      }
    }
    return out.sort((a, b) => a.start - b.start);
  };
  // The mayor elected in election year e is in office from Late Spring 27 of e+1 to Late Spring 27 of e+2.
  const mayorTerm = (electionYear) => ({ start: sbTime(electionYear + 1, 3, 27), end: sbTime(electionYear + 2, 3, 27) });

  // One NEU-REPO item file -> { name, model, skin }, same rules as tools/build_items.py; null for NPCs and mobs.
  const neuItem = (id, j) => {
    const nbt = String(j?.nbttag || '');
    let name = String(j?.displayname || '').replace(/§.|[-]/g, '').trim(); // color codes, Hypixel font glyphs
    if (!name || /_(NPC|MONSTER|MOB|BOSS)$/.test(id)) return null;
    name = name.replace(/^\[Lvl \{LVL\}\] (.*)$/, '$1 Pet');
    const model = (nbt.match(/ItemModel:"([^"]+)"/) || [])[1] || '';
    let skin = null;
    if (!model.startsWith('hypixel_skyblock:') && nbt.includes('SkullOwner')) {
      const v = (nbt.match(/Value:"([A-Za-z0-9+/=]+)"/) || [])[1];
      try { skin = (v && (atob(v).match(/textures\.minecraft\.net\/texture\/(\w+)/) || [])[1]) || null; } catch {}
    }
    return { name, model, skin };
  };

  // One Hypixel API item -> { name, model, skin } like neuItem; model from the old Minecraft material name ("GOLD_SWORD" -> "minecraft:golden_sword").
  const hypItem = (h) => {
    const name = String(h?.name || '').replace(/§.|[\uE000-\uF8FF]/g, '').trim();
    if (!name) return null;
    const model = 'minecraft:' + String(h.material || '').toLowerCase().replace(/^gold_/, 'golden_').replace(/^wood_/, 'wooden_').replace(/_spade$/, '_shovel')
      .replace(/_item$/, '').replace(/^empty_map$/, 'map').replace(/^exp_bottle$/, 'experience_bottle');
    let skin = null;
    try { skin = (atob(h.skin?.value || '').match(/textures\.minecraft\.net\/texture\/(\w+)/) || [])[1] || null; } catch {}
    return { name, model, skin };
  };

  // ---- Leather armor colors. Color math, tiers and patterns ported from SeymourAnalyzer
  // (GPL-3, github.com/Schnerry/SeymourAnalyzerFabric): CIE76 Delta E against target colors and fade dyes.
  const labCache = new Map();
  const hexLab = (hex) => {
    let lab = labCache.get(hex);
    if (lab) return lab;
    const lin = (c) => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92);
    const [r, g, b] = [0, 2, 4].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((r * 0.4124564 + g * 0.3575761 + b * 0.1804375) * 100 / 95.047), y = f((r * 0.2126729 + g * 0.7151522 + b * 0.072175) * 100 / 100), z = f((r * 0.0193339 + g * 0.119192 + b * 0.9503041) * 100 / 108.883);
    lab = [116 * y - 16, 500 * (x - y), 200 * (y - z)];
    labCache.set(hex, lab);
    return lab;
  };
  const deltaE = (h1, h2) => { const a = hexLab(h1), b = hexLab(h2); return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); };
  const hexTier = (d) => (d <= 1 ? 0 : d <= 2 ? 1 : d <= 5 ? 2 : 3);
  const SLOT_WORDS = { helmet: ['helmet', 'helm', 'hat', 'hood', 'cap', 'crown', 'mask'], chestplate: ['chestplate', 'chest', 'tunic', 'jacket', 'shirt', 'vest', 'robe', 'coat', 'plate'],
    leggings: ['leggings', 'pants', 'trousers', 'legs', 'shorts'], boots: ['boots', 'shoes', 'sandals', 'sneakers', 'feet'] };
  const pieceType = (name) => { const l = String(name || '').toLowerCase(); return Object.keys(SLOT_WORDS).find((t) => SLOT_WORDS[t].some((w) => l.includes(w))) || null; };
  // Best target for a hex: exact match first, else the closest; a fade only wins if no normal color is within 0.75.
  // shortcut: SeymourAnalyzer's user-set priority order and custom colors are left out; add them if people ask.
  const analyzeHex = (hex, targets, fades) => {
    const top = (map, fade) => Object.entries(map).map(([name, t]) => ({ name, hex: t, dE: deltaE(hex, t), exact: t === hex, fade })).sort((a, b) => a.dE - b.dE).slice(0, 5);
    const all = top(targets, false).concat(top(fades, true)).sort((a, b) => a.dE - b.dE);
    let best = all.find((m) => m.exact) || all[0];
    if (!best) return null;
    if (!best.exact && best.fade) best = all.find((m) => !m.fade && hexTier(m.dE) <= 2 && m.dE <= best.dE + 0.75) || best;
    const abs = [0, 2, 4].reduce((s, i) => s + Math.abs(parseInt(hex.slice(i, i + 2), 16) - parseInt(best.hex.slice(i, i + 2), 16)), 0); // summed RGB difference
    return { name: best.name, hex: best.hex, dE: best.dE, abs, tier: hexTier(best.dE), fade: best.fade };
  };
  // Lines for a sales post where every column starts at the same place (needs a monospace font, like a Discord code block).
  const exportLines = (rows) => {
    const nw = Math.max(0, ...rows.map((r) => r.name.length)), tw = Math.max(0, ...rows.map((r) => r.top.length));
    return rows.map((r) => `${r.name.padEnd(nw)} | #${r.hex} | Top: ${r.top.padEnd(tw)} | ΔE: ${r.dE.toFixed(2).padStart(5)} | Abs: ${r.abs}`).join('\n');
  };
  // From HyScan: words a hex can spell (SeymourAnalyzer's weight system), longest first; runs of one character (555586 -> 4).
  const WORDS = ['DECADE', 'FACADE', 'DEFACE', 'BEADED', 'DABBED', 'BEDDED', 'BEEFED', 'DEEDED', 'ADDED', 'CEDED', 'DECAF', 'FACED', 'FADED',
    'ACED', 'BABE', 'BEAD', 'BEEF', 'CAFE', 'DEAD', 'DEAF', 'DEED', 'FACE', 'FADE', 'FEED', 'ACE', 'ADD', 'BAD', 'BED', 'BEE', 'CAB', 'CAD', 'DAB', 'DAD', 'FED', 'FEE'];
  const hexWord = (hex) => WORDS.find((w) => hex.includes(w)) || null;
  const hexRun = (hex) => Math.max(...hex.match(/(.)\1*/g).map((x) => x.length));
  const hue = (hex) => { // for sorting by colour: greys after the colours, dark to light
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d < 0.08) return 400 + max;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  // Colour families for a plain word ("blue", "bleu"): every piece whose hex falls in that family.
  const FAMILIES = { red: ['Red', 'E53935', 'rouge'], orange: ['Orange', 'FB8C00', 'orange'], yellow: ['Yellow', 'FDD835', 'jaune'], green: ['Green', '43A047', 'vert'],
    cyan: ['Cyan', '00ACC1', 'turquoise'], blue: ['Blue', '1E88E5', 'bleu'], purple: ['Purple', '8E24AA', 'violet'], pink: ['Pink', 'EC407A', 'rose'],
    brown: ['Brown', '6D4C41', 'marron'], black: ['Black', '111111', 'noir'], white: ['White', 'F2F2F2', 'blanc'], grey: ['Grey', '9E9E9E', 'gray', 'gris'] };
  const family = (hex) => {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min, s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    if (l < 0.1) return 'black';
    if (l > 0.92) return 'white';
    if (s < 0.15 || d < 0.08) return l < 0.25 ? 'black' : l > 0.8 ? 'white' : 'grey';
    const h = hue(hex);
    if (h >= 15 && h < 45 && l < 0.4) return 'brown';
    return h < 15 || h >= 345 ? 'red' : h < 45 ? 'orange' : h < 70 ? 'yellow' : h < 165 ? 'green' : h < 195 ? 'cyan' : h < 260 ? 'blue' : h < 290 ? 'purple' : 'pink';
  };
  // A colour typed in the Colour filter: a family word, a hex, an exact target / fade name, or part of names ("dragon").
  const resolveColor = (text, ...maps) => {
    const t = String(text || '').trim(), h = t.replace(/^#/, '').toUpperCase(), l = t.toLowerCase();
    const fam = Object.keys(FAMILIES).find((k) => FAMILIES[k].some((w, i) => i !== 1 && w.toLowerCase() === l));
    if (fam) return { name: FAMILIES[fam][0], hex: FAMILIES[fam][1], family: fam };
    if (/^[0-9A-F]{6}$/.test(h)) return { name: '#' + h, hex: h, targets: [{ name: '#' + h, hex: h }] };
    if (!l) return null;
    const hits = [];
    for (const m of maps) for (const [name, hex] of Object.entries(m)) {
      const n = name.toLowerCase();
      if (n === l) return { name, hex, targets: [{ name, hex }] };
      if (n.includes(l)) hits.push({ name, hex });
    }
    return hits.length ? { name: `"${t}"`, hex: hits[0].hex, targets: hits } : null;
  };
  // Search box: name, hex, place or id; a 6-character hex with x as "any character" (CxCxCx) matches those positions only.
  const matchPiece = (p, q) => {
    const h = String(q).replace(/^#/, '');
    if (/^[0-9a-fx]{6}$/i.test(h) && /x/i.test(h)) return new RegExp('^' + h.replace(/x/gi, '.') + '$', 'i').test(p.hex);
    return !q || [p.name, p.hex, '#' + p.hex, p.where, p.uuid].some((v) => String(v || '').toLowerCase().includes(q));
  };
  const hexPattern = (h) => (h[0] === h[1] && h[2] === h[3] && h[4] === h[5] ? 'paired' : h[0] === h[3] && h[1] === h[4] && h[2] === h[5] ? 'repeating'
    : h[0] === h[5] && h[1] === h[4] && h[2] === h[3] ? 'palindrome' : h[0] === h[2] && h[2] === h[4] ? 'AxBxCx' : null);
  const SEYMOUR_IDS = ['VELVET_TOP_HAT', 'CASHMERE_JACKET', 'SATIN_TROUSERS', 'OXFORD_SHOES'];
  // Kind of an undyed leather piece: 'Seymour', a rare kind, or null when it wears its normal color.
  // orig: its color from the Hypixel item list. Fairy / Crystal / Great Spook armor legitimately wears its own family's hexes.
  const pieceKind = (p, orig, targets) => {
    if (SEYMOUR_IDS.includes(p.id)) return 'Seymour';
    if (!orig || p.hex === orig) return null;
    const names = Object.keys(targets).filter((n) => targets[n] === p.hex), has = (re) => names.some((n) => re.test(n));
    if (has(/og fairy/i)) return 'OG Fairy';
    if (has(/^Crystal\b/)) return p.id.startsWith('CRYSTAL_') ? null : 'Crystal';
    if (has(/^Fairy\b/)) return p.id.startsWith('FAIRY_') ? null : 'Fairy';
    if (has(/^Great Spook\b/)) return p.id.startsWith('GREAT_SPOOK_') ? null : 'Spook';
    if (p.hex === 'A06540') return 'Bleached'; // leather with its color removed
    return 'Exotic';
  };

  // ---- Minecraft NBT (uncompressed bytes) -> plain object. Byte/int/long arrays are skipped.
  const readNbt = (bytes) => {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), dec = new TextDecoder();
    let o = 0;
    const str = () => { const n = v.getUint16(o); o += 2; const s = dec.decode(bytes.subarray(o, o + n)); o += n; return s; };
    const read = (t) => {
      switch (t) {
        case 1: return v.getInt8(o++);
        case 2: o += 2; return v.getInt16(o - 2);
        case 3: o += 4; return v.getInt32(o - 4);
        case 4: o += 8; return Number(v.getBigInt64(o - 8));
        case 5: o += 4; return v.getFloat32(o - 4);
        case 6: o += 8; return v.getFloat64(o - 8);
        case 7: o += read(3); return null;
        case 8: return str();
        case 9: { const et = v.getInt8(o++), n = read(3), a = []; for (let i = 0; i < n; i++) a.push(read(et)); return a; }
        case 10: { const c = {}; for (let tt; (tt = v.getInt8(o++));) { const k = str(); c[k] = read(tt); } return c; }
        case 11: o += 4 * read(3); return null;
        case 12: o += 8 * read(3); return null;
        default: throw new Error('Unreadable item data (NBT tag ' + t + ')');
      }
    };
    const t = v.getInt8(o++);
    str();
    return read(t);
  };
  // Leather pieces of one decoded inventory ({ i: [items] }). 298-301: leather helmet .. boots, in the 1.8 item ids Hypixel sends.
  const leatherPieces = (inv, where) => (inv?.i || []).flatMap((it) => {
    const ea = it?.tag?.ExtraAttributes;
    if (!ea?.uuid || !(it.id >= 298 && it.id <= 301)) return [];
    const c = it.tag.display?.color;
    return [{ uuid: ea.uuid, id: ea.id || '', name: String(it.tag.display?.Name || ea.id || '').replace(/§./g, '').trim(), hex: c == null ? 'A06540' : (c & 0xffffff).toString(16).toUpperCase().padStart(6, '0'),
      dyed: !!ea.dye_item, where, mods: { hpb: ea.hot_potato_count || 0, reforge: ea.modifier || '', recomb: !!ea.rarity_upgrades, enchants: Object.keys(ea.enchantments || {}).length,
        stars: ea.upgrade_level ?? ea.dungeon_item_level ?? 0, gems: Object.keys(ea.gems || {}).filter((k) => !k.endsWith('_gem') && k !== 'unlocked_slots').length, made: ea.timestamp ?? null } }];
  });

  // Colour wheel <-> hex (from HyScan): hue in degrees, saturation and value 0..1.
  const hexHsv = (hex) => {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s: max ? d / max : 0, v: max };
  };
  const hsvHex = (h, s, v) => {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return '#' + [5, 3, 1].map((n) => Math.round(f(n) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
  };

  const api = { hexHsv, hsvHex, neuItem, hypItem, hexLab, deltaE, hexTier, pieceType, analyzeHex, exportLines, WORDS, hexWord, hexRun, hue, FAMILIES, family, resolveColor, matchPiece, hexPattern, pieceKind, SEYMOUR_IDS, readNbt, leatherPieces, SB_EPOCH, SB_MONTHS, sbTime, sbDate, HYP_EVENTS, hypOccurrences, mayorTerm, tzOffset, zonedMs, shiftTz, eventMin, parseDhm, fmtDhm, DICE, diceResult, sellFees, splitBuy, candles, buckets, qfPct, forgeEnd, secText, UNIT_MS, SB_YEAR_ANCHOR, SB_YEAR_MIN, fmt, signed, parse, stepAt, splitMin, everyText, todoState, occurrences };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.L = api;
})(this);
