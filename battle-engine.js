/* battle-engine.js — боевой движок тактического симулятора (самодостаточный модуль).
   Правила:
   - Юнит — солдат: HP, атака (мин–макс), защита (мин–макс), один бросок за раунд.
   - Сектора: Столкновение (атакует), арьергард (атакует), тыл (не атакует).
   - В чужой тыл попасть нельзя, пока у стороны целы Столкновение и арьергард.
   - Солдат в тылу сбегает через 3 раунда; если у стороны выбито всё поле боя — тыл бежит сразу.
   - Попадание: бросок атаки СТРОГО выше броска защиты — минус 1 HP.
   - Подтверждаемый крит: только максимальный бросок атаки даёт проверку подтверждения,
     шанс 5% за каждую полную пятёрку верхнего порога атаки, максимум 100%; крит бьёт сквозь защиту.
   - Бой идёт до уничтожения или бегства всех сторон, кроме одной (иначе ничья). */
'use strict';
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports)
        module.exports = api;
    else
        root.BattleEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const MAX_UNITS = 6000;
    const REAR_ESCAPE_ROUNDS = 3;
    const CENTER_SHARE = 0.3; /* первые ~30% солдат армии — в Столкновение */

    function mulberry32(seed) {
        let s = seed >>> 0;
        return () => {
            s = (s + 0x6D2B79F5) >>> 0;
            let t = Math.imul(s ^ (s >>> 15), 1 | s);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    const ri = (rnd, a, b) => a + Math.floor(rnd() * (b - a + 1));
    function shuffle(arr, rnd) {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(rnd() * (i + 1));
            [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
    }

    /* Шанс подтверждения крита: 5% за каждую полную пятёрку верхнего порога атаки, до 100%. */
    function critChance(attackMax) {
        return Math.min(1, 0.05 * Math.floor(attackMax / 5));
    }

    /* ---------- Типы солдат армии ---------- */

    const int = v => Number.isSafeInteger(v);


    function normType(t, i) {
        if (!t || typeof t !== 'object')
            throw Error('Тип солдат: ожидается объект.');
        const out = {
            id: t.id != null ? String(t.id) : 'type-' + (i + 1),
            name: String(t.name ?? 'Солдат').trim() || 'Солдат',
            count: t.count ?? 10,
            hp: t.hp ?? 3,
            attackMin: t.attackMin ?? 5,
            attackMax: t.attackMax ?? 20,
            defenseMin: t.defenseMin ?? 5,
            defenseMax: t.defenseMax ?? 20
        };
        for (const k of ['count', 'hp', 'attackMin', 'attackMax', 'defenseMin', 'defenseMax']) {
            out[k] = Number(out[k]);
            if (!int(out[k]) || out[k] < (k === 'hp' ? 1 : 0) || out[k] > (k === 'hp' ? 300 : 100000))
                throw Error(`Тип «${out.name}»: некорректный параметр ${k}.`);
        }
        if (out.attackMin > out.attackMax || out.defenseMin > out.defenseMax)
            throw Error(`Тип «${out.name}»: нижний порог выше верхнего.`);
        /* Пси-защита: у старых армий без полей берётся диапазон обычной защиты. */
        const pm = (t.psiMin == null || t.psiMin === '') ? null : Number(t.psiMin);
        const px = (t.psiMax == null || t.psiMax === '') ? null : Number(t.psiMax);
        out.psiMin = pm == null ? out.defenseMin : pm;
        out.psiMax = px == null ? out.defenseMax : px;
        if (!int(out.psiMin) || !int(out.psiMax) || out.psiMin > out.psiMax)
            throw Error(`Тип «${out.name}»: некорректная Пси-защита.`);
        return out;
    }

    /* Без массива типов армия трактуется как один «Основной тип» со старыми полями (совместимость). */
    function types(army) {
        if (!army || typeof army !== 'object')
            throw Error('Армия: ожидается объект.');
        if (army.types === undefined)
            return [normType({
                id: 'legacy',
                name: 'Основной тип',
                count: army.count ?? 10,
                hp: army.hp ?? 3,
                attackMin: army.attackMin ?? 5,
                attackMax: army.attackMax ?? 20,
                defenseMin: army.defenseMin ?? 5,
                defenseMax: army.defenseMax ?? 20
            }, 0)];
        if (!Array.isArray(army.types) || !army.types.length || army.types.length > 20)
            throw Error('Армия: от 1 до 20 типов солдат.');
        return army.types.map(normType);
    }


    /* Разворачивает армии в отдельных солдат. Возвращает ровно MAX_UNITS максимум. */
    function expandUnits(armies, sides) {
        const units = [];
        for (const side of sides) {
            for (const armyId of side.armyIds) {
                const a = armies.find(x => String(x.id) === String(armyId));
                if (!a)
                    continue;
                const ts = types(a).filter(t => t.count > 0);
                if (!ts.length)
                    continue;
                const total = ts.reduce((n, t) => n + t.count, 0);
                const centerCount = Math.ceil(total * CENTER_SHARE);
                let placed = 0;
                for (const t of ts) {
                    const n = Math.min(t.count, MAX_UNITS - units.length);
                    for (let i = 0; i < n; i++) {
                        units.push({
                            id: units.length,
                            sideId: side.id,
                            armyId: String(a.id),
                            armyName: String(a.name || 'Армия'),
                            typeName: t.name,
                            hp: t.hp,
                            attackMin: t.attackMin,
                            attackMax: t.attackMax,
                            defenseMin: t.defenseMin,
                            defenseMax: t.defenseMax,
                            psiMin: t.psiMin,
                            psiMax: t.psiMax,
                            sector: placed + i < centerCount ? 'center' : 'guard',
                            rearTurns: 0,
                            escaped: false,
                            dead: false
                        });
                    }
                    placed += n;
                    if (units.length >= MAX_UNITS)
                        break;
                }
                if (units.length >= MAX_UNITS)
                    break;
            }
            if (units.length >= MAX_UNITS)
                break;
        }
        return units;
    }

    function computeScores(state) {
        return state.sides.map(s => {
            let total = 0, alive = 0, withdrawn = 0, escaped = 0, hp = 0;
            for (const u of state.units) {
                if (u.sideId !== s.id)
                    continue;
                total++;
                if (u.dead)
                    continue;
                if (u.escaped) {
                    escaped++;
                    continue;
                }
                alive++;
                if (u.sector === 'rear')
                    withdrawn++;
                hp += Math.max(0, u.hp);
            }
            return {id: s.id, name: s.name, color: s.color, total, alive, withdrawn, escaped, hp};
        });
    }

    function pushSnapshot(state, fire, rolls) {
        const snap = {
            rngState: state.rngState,
            hp: state.units.map(u => u.hp),
            sector: state.units.map(u => u.sector === 'center' ? 0 : u.sector === 'guard' ? 1 : 2),
            rear: state.units.map(u => u.rearTurns),
            esc: state.units.map(u => u.escaped ? 1 : 0),
            dead: state.units.map(u => u.dead ? 1 : 0),
            fire: fire.map(f => [f[0], f[1]]),
            rolls: rolls ? {
                u: rolls.map(r => r.u), t: rolls.map(r => r.t),
                a: rolls.map(r => r.a), d: rolls.map(r => r.d),
                h: rolls.map(r => r.h), c: rolls.map(r => r.c)
            } : {u: [], t: [], a: [], d: [], h: [], c: []},
            scores: computeScores(state).map(s => ({...s}))
        };
        state.snapshots.push(snap);
    }

    function createBattle({armies, sides, seed = 1, critsEnabled = true} = {}) {
        if (!Number.isSafeInteger(seed) || seed < 0 || seed > 4294967295)
            throw Error('Некорректный seed.');
        if (typeof critsEnabled !== 'boolean')
            throw Error('Некорректные правила боя.');
        if (!Array.isArray(sides) || sides.length < 2 || sides.length > 6 ||
            sides.some(s => !s || typeof s.id !== 'string' || !s.id.trim() ||
                            typeof s.name !== 'string' || !s.name.trim() ||
                            !Array.isArray(s.armyIds) || !s.armyIds.length) ||
            new Set(sides.map(s => s.id)).size !== sides.length)
            throw Error('Нужны 2–6 непустых сторон, у каждой хотя бы одна армия.');
        sides = JSON.parse(JSON.stringify(sides));
        const armyList = Array.isArray(armies) ? armies : [];
        const units = expandUnits(armyList, sides);
        if (units.length < 2)
            throw Error('Слишком мало солдат для сражения.');
        const state = {
            seed,
            rngState: seed,
            rules: {critsEnabled: !!critsEnabled},
            sides,
            units,
            completedRounds: 0,
            finished: false,
            winnerId: null,
            winnerName: '',
            log: [],
            fireLines: [],
            snapshots: [],
            scores: [],
            psi: {activeSide: null, mods: {}, last: null}
        };
        pushSnapshot(state, []);
        state.scores = computeScores(state);
        return state;
    }

    /* Выбирает живую цель из пула индексов (индексы могли устареть — отбрасываем мёртвых). */
    function pickAlive(pool, units, rnd) {
        for (let tries = 0; tries < 8; tries++) {
            const i = pool[Math.floor(rnd() * pool.length)];
            if (!units[i].dead && !units[i].escaped)
                return i;
        }
        for (const i of pool)
            if (!units[i].dead && !units[i].escaped)
                return i;
        return -1;
    }

    function nextRound(state) {
        if (state.finished)
            return state;
        const rnd = mulberry32(state.rngState);
        const units = state.units;
        const pools = new Map();
        for (const s of state.sides)
            pools.set(s.id, {center: [], guard: [], rear: []});
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u.dead || u.escaped)
                continue;
            const p = pools.get(u.sideId);
            if (p)
                p[u.sector].push(i);
        }
        const attackers = [];
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (!u.dead && !u.escaped && u.sector !== 'rear')
                attackers.push(i);
        }
        const rollsArr = []; /* броски текущего раунда: для консоли и истории */
        shuffle(attackers, rnd);
        const fire = [];
        let hits = 0;
        const hitsBy = {};
        const killsBy = {};
        for (const ai of attackers) {
            const u = units[ai];
            if (u.dead || u.escaped)
                continue; /* мог погибнуть от более ранней атаки в этом же раунде */
            /* Приоритет целей: чужое Столкновение -> чужой арьергард -> чужой тыл */
            let pool = null;
            for (const s of state.sides) {
                if (s.id === u.sideId)
                    continue;
                if (pools.get(s.id).center.length) {
                    pool = pools.get(s.id).center;
                    break;
                }
            }
            if (!pool)
                for (const s of state.sides) {
                    if (s.id === u.sideId)
                        continue;
                    if (pools.get(s.id).guard.length) {
                        pool = pools.get(s.id).guard;
                        break;
                    }
                }
            if (!pool)
                for (const s of state.sides) {
                    if (s.id === u.sideId)
                        continue;
                    if (pools.get(s.id).rear.length) {
                        pool = pools.get(s.id).rear;
                        break;
                    }
                }
            if (!pool)
                continue;
            const ti = pickAlive(pool, units, rnd);
            if (ti < 0)
                continue;
            const t = units[ti];
            const mods = state.psi ? (state.psi.mods || {}) : {};
            const aMax = Math.max(u.attackMin, u.attackMax + (mods[u.sideId] || 0) + (mods[u.id] || 0));
            const dMax = Math.max(t.defenseMin, t.defenseMax + (mods[t.sideId] || 0) + (mods[t.id] || 0));
            const aRoll = ri(rnd, u.attackMin, aMax);
            const dRoll = ri(rnd, t.defenseMin, dMax);
            let hit = aRoll > dRoll;
            let crit = false;
            if (!hit && state.rules.critsEnabled && aRoll === aMax) {
                const chance = critChance(aMax);
                if (chance > 0 && rnd() < chance) {
                    hit = true;
                    crit = true;
                }
            }
            rollsArr.push({u: ai, t: ti, a: aRoll, d: dRoll, h: hit ? 1 : 0, c: crit ? 1 : 0});
            if (hit) {
                t.hp -= 1;
                if (t.hp <= 0) {
                    t.dead = true;
                    killsBy[u.sideId] = (killsBy[u.sideId] || 0) + 1;
                }
                fire.push([ai, ti]);
                hits++;
                hitsBy[u.sideId] = (hitsBy[u.sideId] || 0) + 1;
            }
        }
        /* Тылы: бегство при потере поля боя либо отсчёт трёх раундов */
        for (const s of state.sides) {
            const p = pools.get(s.id);
            const fieldLost = !p.center.some(i => !units[i].dead && !units[i].escaped) &&
                              !p.guard.some(i => !units[i].dead && !units[i].escaped);
            for (let i = 0; i < units.length; i++) {
                const u = units[i];
                if (u.sideId !== s.id || u.dead || u.escaped || u.sector !== 'rear')
                    continue;
                if (fieldLost)
                    u.escaped = true;
                else {
                    u.rearTurns++;
                    if (u.rearTurns >= REAR_ESCAPE_ROUNDS)
                        u.escaped = true;
                }
            }
        }
        state.rngState = Math.floor(rnd() * 4294967296);
        state.completedRounds++;
        state.fireLines = fire;
        state.lastRolls = rollsArr;
        state.log.push({round: state.completedRounds, hits, hitsBy, killsBy});
        pushSnapshot(state, fire, rollsArr);
        state.scores = computeScores(state);
        const standing = state.sides.filter(s => units.some(u => u.sideId === s.id && !u.dead && !u.escaped));
        if (standing.length <= 1) {
            state.finished = true;
            state.winnerId = standing[0] ? standing[0].id : null;
            state.winnerName = standing[0] ? standing[0].name : 'Ничья';
        }
        return state;
    }

    /* Срез состояния после указанного раунда — для навигации по истории боя. */
    function summarize(state, round) {
        round = Math.max(0, Math.min(state.completedRounds, Math.floor(round)));
        const snap = state.snapshots[round];
        const sectors = ['center', 'guard', 'rear'];
        const rr = snap.rolls || {u: [], t: [], a: [], d: [], h: [], c: []};
        const lastRolls = rr.u.map((ru, i) => ({u: ru, t: rr.t[i], a: rr.a[i], d: rr.d[i], h: rr.h[i], c: rr.c[i]}));
        const units = state.units.map((u, i) => ({
            ...u,
            hp: snap.hp[i],
            sector: sectors[snap.sector[i]],
            rearTurns: snap.rear[i],
            escaped: !!snap.esc[i],
            dead: !!snap.dead[i]
        }));
        return {
            units,
            scores: snap.scores.map(s => ({...s})),
            fireLines: snap.fire.map(f => [f[0], f[1]]),
            lastRolls,
            completedRounds: round,
            finished: round === state.completedRounds ? state.finished : false,
            winnerId: round === state.completedRounds ? state.winnerId : null,
            winnerName: round === state.completedRounds ? state.winnerName : ''
        };
    }

    /* Сводка по армии для карточки в списке. */
    function stats(army) {
        const ts = types(army);
        return {
            count: ts.reduce((n, t) => n + t.count, 0),
            typesCount: ts.length,
            types: ts
        };
    }

    /* ---------- Расширение территории ---------- */
    /* Активация: sideId — сторона-активатор, psiValue — результат Пси-атаки.
       Каждый живой юнит сторон-соперников бросает Пси-защиту отдельно;
       проваливший (бросок строго ниже psiValue) получает персональный мод −5.
       rolls — счётчики {passed, failed} по сторонам, detail — бросок каждого
       юнита {id, sideId, type, roll, failed}. Повторный вызов с sideId = null
       снимает все бафы и дебафы. */
    function applyTerritory(state, sideId, psiValue) {
        if (!state || !Array.isArray(state.sides))
            throw Error('Некорректное состояние боя.');
        if (!state.psi)
            state.psi = {activeSide: null, mods: {}, last: null};
        state.psi.activeSide = null;
        state.psi.mods = {};
        if (sideId == null)
            return null;
        const psi = Number(psiValue);
        if (!int(psi) || psi < 1 || psi > 1000)
            throw Error('Пси-атака: целое число от 1 до 1000.');
        const activator = state.sides.find(s => s.id === sideId);
        if (!activator)
            throw Error('Сторона активации не найдена.');
        state.psi.activeSide = activator.id;
        state.psi.mods[activator.id] = 5;
        const rnd = mulberry32(state.rngState);
        const rolls = {}, detail = [];
        for (const s of state.sides) {
            if (s.id === activator.id)
                continue;
            let passed = 0, failed = 0;
            for (const u of state.units) {
                if (u.sideId !== s.id || u.dead || u.escaped)
                    continue;
                const r = ri(rnd, u.psiMin, u.psiMax);
                const fail = r < psi;
                detail.push({id: u.id, sideId: s.id, type: u.typeName, roll: r, failed: fail});
                if (fail) {
                    state.psi.mods[u.id] = -5;
                    failed++;
                } else
                    passed++;
            }
            rolls[s.id] = {passed, failed};
        }
        state.rngState = Math.floor(rnd() * 4294967296);
        state.psi.last = {sideId: activator.id, psi, rolls, detail};
        return state.psi.last;
    }

    return {
        MAX_UNITS,
        REAR_ESCAPE_ROUNDS,
        critChance,
        types,
        createBattle,
        nextRound,
        summarize,
        stats,
        applyTerritory
    };
});
