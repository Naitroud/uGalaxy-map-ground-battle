/* battle-engine.js — боевой движок тактического симулятора (самодостаточный модуль).
   Правила:
   - Юнит — солдат: HP, атака (мин–макс), защита (мин–макс), МультиАтака (число атак за раунд),
     Урон (HP, снимаемое одной успешной атакой), Щит (прочность; принимает урон первым,
     остаток после обнуления щита идёт по ХП — правило overdamage; спас-бросок — только по ХП).
   - Космо-рыцарь (флаг типа): урон юнита игнорирует щит цели и идёт напрямую по ХП.
     Интегрированные щиты (флаг типа): щит такого юнита игнорировать нельзя —
     даже Космо-рыцарю; флаг цели перекрывает флаг атакующего.
   - Сектора: Столкновение (атакует), арьергард (атакует), тыл (не атакует).
   - В чужой тыл попасть нельзя, пока у стороны целы Столкновение и арьергард.
   - Солдат в тылу сбегает через 3 раунда; если у стороны выбито всё поле боя — тыл бежит сразу.
   - Попадание: бросок атаки СТРОГО выше броска защиты — минус Урон HP.
     Каждая атака мультиатаки — отдельные броски атаки и защиты; цель выбыла посреди серии —
     оставшиеся атаки переносятся на нового противника (если живые враги ещё есть).
   - Спас-бросок от смерти: когда HP юнита падает до 0, бросок d20 (1–20), успех при 15+.
     Успех: юнит выживает, но выбывает из боя «тяжело раненым» — не атакует и не является целью.
     Провал: юнит погибает (засчитывается убийство атакующему).
   - Подтверждаемый крит: только максимальный бросок атаки даёт проверку подтверждения,
     шанс 5% за каждую полную пятёрку верхнего порога атаки, максимум 100%; крит бьёт сквозь защиту.
   - Героические юниты: попадание по герою останавливает раунд — игрок решает судьбу атаки.
     «Герой» (1 раз за бой на юнит) — отбивает все атаки по юниту до конца текущего раунда.
     «Герой щита» (2 раза за бой на юнит) — бросок защиты заменяется верхним порогом защиты
     юнита с учётом бонусов/дебафов Расширения территории; крит пробивает любую защиту.
     «Барьер» (1 раз за бой на юнит) — по аналогии с «Героем»: отбивает все атаки
     по юниту до конца текущего раунда; собственный счётчик использований.
     Пока активен «Герой» или «Барьер», все последующие атаки раунда по юниту
     провальны безусловно — включая подтверждённые криты.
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

    /* ---------- Героические юниты: реестр иконок значков (id -> подпись) ---------- */
    const HERO_ICONS = {
        star: 'Звезда', crown: 'Корона', sword: 'Меч', shield: 'Щит', skull: 'Череп',
        bolt: 'Молния', flame: 'Пламя', eye: 'Око', moon: 'Полумесяц', crystal: 'Кристалл',
        trident: 'Трезубец', helmet: 'Шлем', bow: 'Лук', feather: 'Перо', chevron: 'Шеврон',
        cross: 'Крест', claws: 'Когти', banner: 'Знамя', horns: 'Рога', sun: 'Солнце'
    };

    /* Лимиты способностей героического юнита за бой (на каждого героя отдельно). */
    const HERO_LIMITS = {hero: 1, shield: 2, barrier: 1};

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
            defenseMax: t.defenseMax ?? 20,
            multiAttack: t.multiAttack ?? 1,
            damage: t.damage ?? 1,
            shield: t.shield ?? 0
        };
        const BOUNDS = {count: [0, 100000], hp: [1, 300], attackMin: [0, 1000], attackMax: [0, 1000],
                        defenseMin: [0, 1000], defenseMax: [0, 1000], multiAttack: [1, 100], damage: [0, 100000],
                        shield: [0, 100000]};
        for (const k of Object.keys(BOUNDS)) {
            const [lo, hi] = BOUNDS[k];
            out[k] = Number(out[k]);
            if (!int(out[k]) || out[k] < lo || out[k] > hi)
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
        /* Герой: булев флаг; иконка обязательна и валидна — иначе подставляется «Звезда».
           У типов старых армий поля отсутствуют — трактуется как обычный юнит. */
        out.hero = t.hero === true;
        out.hasAbilities = t.hasAbilities !== false;
        out.icon = out.hero ? (HERO_ICONS[String(t.icon)] ? String(t.icon) : 'star') : null;
        /* Космо-рыцарь и Интегрированные щиты: булевы флаги; у старых армий
           поля отсутствуют — трактуется как «выключено». */
        out.cosmoKnight = t.cosmoKnight === true;
        out.integratedShields = t.integratedShields === true;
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
                            multiAttack: t.multiAttack,
                            damage: t.damage,
                            hero: t.hero,
                            hasAbilities: t.hasAbilities,
                            cosmoKnight: t.cosmoKnight,
                            integratedShields: t.integratedShields,
                            icon: t.icon,
                            heroUses: 0,
                            shieldUses: 0,
                            barrierUses: 0,
                            hpMax: t.hp,
                            shield: t.shield,
                            shieldMax: t.shield,
                            armyColor: String(a.color || ''),
                            sector: placed + i < centerCount ? 'center' : 'guard',
                            rearTurns: 0,
                            escaped: false,
                            wounded: false,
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
            let total = 0, alive = 0, withdrawn = 0, escaped = 0, wounded = 0, hp = 0;
            for (const u of state.units) {
                if (u.sideId !== s.id)
                    continue;
                total++;
                if (u.dead)
                    continue;
                if (u.wounded) {
                    wounded++;
                    continue;
                }
                if (u.escaped) {
                    escaped++;
                    continue;
                }
                alive++;
                if (u.sector === 'rear')
                    withdrawn++;
                hp += Math.max(0, u.hp);
            }
            return {id: s.id, name: s.name, color: s.color, total, alive, withdrawn, escaped, wounded, hp};
        });
    }

    function pushSnapshot(state, fire, rolls) {
        const snap = {
            rngState: state.rngState,
            hp: state.units.map(u => u.hp),
            sector: state.units.map(u => u.sector === 'center' ? 0 : u.sector === 'guard' ? 1 : 2),
            rear: state.units.map(u => u.rearTurns),
            esc: state.units.map(u => u.escaped ? 1 : 0),
            w: state.units.map(u => u.wounded ? 1 : 0),
            dead: state.units.map(u => u.dead ? 1 : 0),
            sh: state.units.map(u => u.shield || 0),
            hu: state.units.map(u => u.heroUses || 0),
            su: state.units.map(u => u.shieldUses || 0),
            bu: state.units.map(u => u.barrierUses || 0),
            fire: fire.map(f => f.slice(0, 7)),
            rolls: (rolls || []).map(r => r.save ? {save: 1, u: r.u, roll: r.roll, ok: r.ok} : [r.u, r.t, r.a, r.d, r.h, r.c]),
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
            psi: {activeSide: null, mods: {}, last: null},
            psiEvents: [],
            abilityEvents: []
        };
        pushSnapshot(state, []);
        state.scores = computeScores(state);
        return state;
    }

    /* Выбирает живую цель из пула индексов (индексы могли устареть — отбрасываем мёртвых). */
    function pickAlive(pool, units, rnd) {
        for (let tries = 0; tries < 8; tries++) {
            const i = pool[Math.floor(rnd() * pool.length)];
            if (!units[i].dead && !units[i].escaped && !units[i].wounded)
                return i;
        }
        for (const i of pool)
            if (!units[i].dead && !units[i].escaped && !units[i].wounded)
                return i;
        return -1;
    }

    /* ---------- Пошаговый раунд: пауза на попадании по герою ---------- */
    /* createRound(state) возвращает раннер текущего раунда:
         runner.next()        — выполняет одну атаку; возвращает {type:'done'}
                                или {type:'decision', event} — попадание по герою, ожидание решения;
         runner.decide(choice) — применяет решение 'skip' | 'hero' | 'shield' к зависшей атаке;
                                возвращает событие способности (для журнала) или null;
         runner.commit()       — завершает раунд: тылы, журнал, снимок, счёт; возвращает state.
       Порядок бросков и расход ГСЧ совпадают с прежним nextRound один в один. */
    function createRound(state) {
        if (!state || state.finished)
            return null;
        const rnd = mulberry32(state.rngState);
        const units = state.units;
        const pools = new Map();
        for (const s of state.sides)
            pools.set(s.id, {center: [], guard: [], rear: []});
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u.dead || u.escaped || u.wounded)
                continue;
            const p = pools.get(u.sideId);
            if (p)
                p[u.sector].push(i);
        }
        const attackers = [];
        for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (!u.dead && !u.escaped && !u.wounded) /* атаковать можно из любой области в любую */
                attackers.push(i);
        }
        shuffle(attackers, rnd);
        const fire = [];
        const roundRolls = [];
        const abilityEvents = [];
        const blockKind = new Map();    /* unitId -> 'hero' | 'barrier' — активная отбивка до конца раунда */
        const blockEvents = new Map();  /* unitId -> событие активной способности (счёт отбито) */
        let hits = 0;
        const hitsBy = {};
        const killsBy = {};
        const mods = () => state.psi ? (state.psi.mods || {}) : {};
        const aMaxOf = u => {
            const m = mods();
            return Math.max(u.attackMin, u.attackMax + (m[u.sideId] || 0) + (m[u.id] || 0));
        };
        const dMaxOf = t => {
            const m = mods();
            return Math.max(t.defenseMin, t.defenseMax + (m[t.sideId] || 0) + (m[t.id] || 0));
        };
        let atkIdx = 0, curAttacker = -1, curTarget = -1, attacksLeft = 0;
        let finishedSteps = false;
        let pending = null; /* {aRoll, dRoll, hit, crit} — атака ждёт решения игрока */

        function pickTargetFor(u) {
            /* цель — любой живой юнит противника, из любого сектора, равновероятно */
            const pool = [];
            for (const s of state.sides) {
                if (s.id === u.sideId)
                    continue;
                for (const sec of ['center', 'guard', 'rear'])
                    pool.push(...pools.get(s.id)[sec]);
            }
            return pool.length ? pickAlive(pool, units, rnd) : -1;
        }

        function applyAttack(aRoll, dRoll, hit, crit, repelled) {
            const u = units[curAttacker];
            const t = units[curTarget];
            roundRolls.push({u: curAttacker, t: curTarget, a: aRoll, d: dRoll,
                             h: (hit && !repelled) ? 1 : 0, c: crit ? 1 : 0});
            if (hit && !repelled) {
                const dmg = Math.max(0, u.damage == null ? 1 : u.damage);
                /* Щит первым принимает урон; остаток после обнуления прочности идёт по ХП (overdamage).
                   Космо-рыцарь игнорирует щит цели — урон идёт напрямую по ХП,
                   но только если у цели нет интегрированных щитов. */
                const pierce = u.cosmoKnight && !t.integratedShields;
                const absorbed = pierce ? 0 : Math.min(t.shield || 0, dmg);
                t.shield -= absorbed;
                t.hp -= dmg - absorbed;
                if (t.hp <= 0) {
                    /* Спас-бросок от смерти: d20 (1–20), успех при 15+ */
                    const saveRoll = ri(rnd, 1, 20);
                    const saved = saveRoll >= 15;
                    roundRolls.push({save: 1, u: curTarget, roll: saveRoll, ok: saved ? 1 : 0});
                    if (saved) {
                        /* тяжело ранен: выжил, но выбывает из боя */
                        t.dead = false;
                        t.wounded = true;
                        t.hp = 0;
                    } else {
                        t.dead = true;
                        killsBy[u.sideId] = (killsBy[u.sideId] || 0) + 1;
                    }
                }
                fire.push([curAttacker, curTarget, dmg, absorbed,
                          crit ? 1 : 0, pierce ? 1 : 0, t.dead ? 1 : 0]);
                hits++;
                hitsBy[u.sideId] = (hitsBy[u.sideId] || 0) + 1;
            }
        }

        function next() {
            if (finishedSteps)
                return {type: 'done'};
            for (;;) {
                if (curAttacker < 0) {
                    while (atkIdx < attackers.length) {
                        const ai = attackers[atkIdx++];
                        const u = units[ai];
                        if (u.dead || u.escaped || u.wounded)
                            continue; /* мог выбыть от более ранней атаки в этом же раунде */
                        const ti = pickTargetFor(u);
                        if (ti < 0)
                            continue;
                        curAttacker = ai;
                        curTarget = ti;
                        attacksLeft = Math.max(1, u.multiAttack || 1);
                        break;
                    }
                    if (curAttacker < 0) {
                        finishedSteps = true;
                        return {type: 'done'};
                    }
                }
                const u = units[curAttacker];
                const t = units[curTarget];
                if (t.dead || t.escaped) {
                    /* цель выбыла посреди мультиатаки — серия перенацеливается на нового противника */
                    const nt = pickTargetFor(u);
                    if (nt < 0) {
                        curAttacker = -1;
                        continue;
                    }
                    curTarget = nt;
                    continue;
                }
                const aRoll = ri(rnd, u.attackMin, aMaxOf(u));
                const dRoll = ri(rnd, t.defenseMin, dMaxOf(t));
                let hit = aRoll > dRoll;
                let crit = false;
                if (!hit && state.rules.critsEnabled && aRoll === aMaxOf(u)) {
                    const chance = critChance(aMaxOf(u));
                    if (chance > 0 && rnd() < chance) {
                        hit = true;
                        crit = true;
                    }
                }
                if (hit && t.hero && t.hasAbilities !== false) {
                    if (blockKind.has(t.id)) {
                        /* «Герой»/«Барьер» активен в этом раунде — все последующие атаки
                           по юниту провальны безусловно (крит не пробивает блок) */
                        const ev = blockEvents.get(t.id);
                        if (ev)
                            ev.repelled++;
                        applyAttack(aRoll, dRoll, hit, crit, true);
                        attacksLeft--;
                        if (attacksLeft <= 0)
                            curAttacker = -1;
                        continue;
                    }
                    pending = {aRoll, dRoll, hit, crit};
                    const side = state.sides.find(s => s.id === t.sideId) || {};
                    return {
                        type: 'decision',
                        event: {
                            unitId: t.id, typeName: t.typeName, armyName: t.armyName,
                            sideId: t.sideId, sideName: side.name || '', sideColor: side.color || '',
                            hp: t.hp, maxHp: t.hpMax != null ? t.hpMax : t.hp,
                            shield: t.shield || 0,
                            shieldMax: t.shieldMax != null ? t.shieldMax : (t.shield || 0),
                            attackRoll: aRoll, attackMax: aMaxOf(u),
                            defenseRoll: dRoll, defenseMax: dMaxOf(t),
                            crit,
                            heroUses: t.heroUses || 0, shieldUses: t.shieldUses || 0, barrierUses: t.barrierUses || 0
                        }
                    };
                }
                applyAttack(aRoll, dRoll, hit, crit, false);
                attacksLeft--;
                if (attacksLeft <= 0)
                    curAttacker = -1;
            }
        }

        function decide(choice) {
            if (!pending)
                throw Error('Нет атаки, ожидающей решения по герою.');
            const t = units[curTarget];
            /* Валидация лимита ДО извлечения атаки: отклонённое решение
               не «съедает» зависшую атаку — игрок может ответить иначе. */
            const limits = {hero: HERO_LIMITS.hero, shield: HERO_LIMITS.shield, barrier: HERO_LIMITS.barrier};
            const used = {hero: t.heroUses || 0, shield: t.shieldUses || 0, barrier: t.barrierUses || 0};
            const names = {hero: '«Герой»', shield: '«Герой щита»', barrier: '«Барьер»'};
            if (choice !== 'skip' && used[choice] >= limits[choice])
                throw Error('Способность ' + names[choice] + ' уже исчерпана для этого юнита.');
            const {aRoll, dRoll, crit} = pending;
            pending = null;
            const side = state.sides.find(s => s.id === t.sideId) || {};
            const base = {
                seq: null, round: state.completedRounds + 1, kind: 'ability',
                unitId: t.id, typeName: t.typeName, armyName: t.armyName,
                sideId: t.sideId, sideName: side.name || ''
            };
            if (choice === 'hero') {
                t.heroUses = (t.heroUses || 0) + 1;
                blockKind.set(t.id, 'hero');
                const ev = {...base, ability: 'hero', repelled: 1, shieldValue: null};
                abilityEvents.push(ev);
                blockEvents.set(t.id, ev);
                applyAttack(aRoll, dRoll, true, crit, true); /* попадание отбито */
            } else if (choice === 'barrier') {
                t.barrierUses = (t.barrierUses || 0) + 1;
                blockKind.set(t.id, 'barrier');
                const ev = {...base, ability: 'barrier', repelled: 1, shieldValue: null};
                abilityEvents.push(ev);
                blockEvents.set(t.id, ev);
                applyAttack(aRoll, dRoll, true, crit, true); /* попадание отбито */
            } else if (choice === 'shield') {
                t.shieldUses = (t.shieldUses || 0) + 1;
                const d2 = dMaxOf(t);
                const hit2 = aRoll > d2 || crit; /* крит пробивает любую защиту */
                const ev = {...base, ability: 'shield', shieldValue: d2, attackRoll: aRoll,
                            oldDefense: dRoll, crit, repelled: hit2 ? 0 : 1};
                abilityEvents.push(ev);
                applyAttack(aRoll, d2, hit2, crit, false);
            } else {
                applyAttack(aRoll, dRoll, true, crit, false);
            }
            attacksLeft--;
            if (attacksLeft <= 0)
                curAttacker = -1;
            return abilityEvents.length ? abilityEvents[abilityEvents.length - 1] : null;
        }

        function commit() {
            if (!finishedSteps || pending)
                throw Error('Раунд не завершён — есть ожидающие решения по героям.');
            /* Тылы: бегство при потере поля боя либо отсчёт трёх раундов */
            for (const s of state.sides) {
                const p = pools.get(s.id);
                const fieldLost = !p.center.some(i => !units[i].dead && !units[i].escaped) &&
                                  !p.guard.some(i => !units[i].dead && !units[i].escaped);
                for (let i = 0; i < units.length; i++) {
                    const u = units[i];
                    if (u.sideId !== s.id || u.dead || u.escaped || u.wounded || u.sector !== 'rear')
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
            state.lastRolls = roundRolls;
            state.log.push({round: state.completedRounds, hits, hitsBy, killsBy});
            if (abilityEvents.length) {
                if (!Array.isArray(state.abilityEvents))
                    state.abilityEvents = [];
                state.abilityEvents.push(...abilityEvents);
            }
            pushSnapshot(state, fire, roundRolls);
            state.scores = computeScores(state);
            const standing = state.sides.filter(s => units.some(u => u.sideId === s.id && !u.dead && !u.escaped && !u.wounded));
            if (standing.length <= 1) {
                state.finished = true;
                state.winnerId = standing[0] ? standing[0].id : null;
                state.winnerName = standing[0] ? standing[0].name : 'Ничья';
            }
            return state;
        }

        return {next, decide, commit};
    }

    /* Неинтерактивный раунд (автосимуляция, история): попадания по героям проходят без решений. */
    function nextRound(state) {
        const r = createRound(state);
        if (!r)
            return state;
        for (;;) {
            const step = r.next();
            if (step.type === 'done')
                break;
            r.decide('skip');
        }
        return r.commit();
    }

    /* Срез состояния после указанного раунда — для навигации по истории боя. */
    function summarize(state, round) {
        round = Math.max(0, Math.min(state.completedRounds, Math.floor(round)));
        const snap = state.snapshots[round];
        const sectors = ['center', 'guard', 'rear'];
        const units = state.units.map((u, i) => ({
            ...u,
            hp: snap.hp[i],
            sector: sectors[snap.sector[i]],
            rearTurns: snap.rear[i],
            escaped: !!snap.esc[i],
            dead: !!snap.dead[i],
            wounded: !!(snap.w && snap.w[i]),
            shield: snap.sh ? snap.sh[i] : (u.shieldMax ?? 0),
            heroUses: snap.hu ? snap.hu[i] : 0,
            shieldUses: snap.su ? snap.su[i] : 0,
            barrierUses: snap.bu ? snap.bu[i] : 0
        }));
        return {
            units,
            scores: snap.scores.map(s => ({...s})),
            fireLines: snap.fire.map(f => f.length > 2 ? f.slice(0, 7) : [f[0], f[1]]),
            lastRolls: (snap.rolls || []).map(r => r && r.save ? {save: 1, u: r.u, roll: r.roll, ok: r.ok} : ({u: r[0], t: r[1], a: r[2], d: r[3], h: r[4], c: r[5]})),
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
       Возвращает {sideId, psi, rolls, failed}; rolls — лучший бросок Пси-защиты
       каждой стороны противника, failed — провалившие (строго ниже psiValue).
       Повторный вызов с sideId = null снимает все бафы и дебафы. */
    function applyTerritory(state, sideId, psiValue) {
        if (!state || !Array.isArray(state.sides))
            throw Error('Некорректное состояние боя.');
        if (!state.psi)
            state.psi = {activeSide: null, mods: {}, last: null};
        if (!Array.isArray(state.psiEvents))
            state.psiEvents = [];
        /* Снятие прежнего действия (повторная активация или явное отключение) — в журнал. */
        if (state.psi.activeSide != null || Object.keys(state.psi.mods).length) {
            const prev = state.sides.find(s => s.id === state.psi.activeSide);
            state.psiEvents.push({
                round: state.completedRounds,
                kind: 'off',
                sideId: state.psi.activeSide,
                sideName: prev ? prev.name : '',
                hadDebuffs: Object.values(state.psi.mods).some(v => v < 0)
            });
        }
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
        /* Пси-защиту бросает каждый живой юнит отдельно; проваливший получает персональный дебаф -5. */
        const failed = [], counts = {}, unitRolls = [];
        for (const s of state.sides) {
            if (s.id === activator.id)
                continue;
            counts[s.id] = {passed: 0, failed: 0};
            for (const u of state.units) {
                if (u.sideId !== s.id || u.dead || u.escaped)
                    continue;
                const r = ri(rnd, u.psiMin, u.psiMax);
                const isFail = r < psi;
                unitRolls.push({id: u.id, sideId: s.id, type: u.typeName, roll: r, failed: isFail});
                if (isFail) {
                    state.psi.mods[u.id] = -5;
                    counts[s.id].failed++;
                } else
                    counts[s.id].passed++;
            }
            if (counts[s.id].failed)
                failed.push(s.id);
        }
        state.rngState = Math.floor(rnd() * 4294967296);
        state.psi.last = {sideId: activator.id, psi, rolls: unitRolls.slice(), counts, failed: failed.slice()};
        state.psiEvents.push({
            round: state.completedRounds,
            kind: 'activate',
            sideId: activator.id,
            sideName: activator.name,
            psi,
            counts: JSON.parse(JSON.stringify(counts))
        });
        return state.psi.last;
    }

    return {
        MAX_UNITS,
        REAR_ESCAPE_ROUNDS,
        critChance,
        types,
        createBattle,
        createRound,
        nextRound,
        HERO_LIMITS,
        summarize,
        stats,
        HERO_ICONS,
        applyTerritory
    };
});
