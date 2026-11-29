/* app.js — интерфейс тактического симулятора: армии, стороны, канвас, проигрывание раундов.
   Зависит только от battle-engine.js. Список армий хранится в localStorage. */
'use strict';
(() => {
    const ENGINE = window.BattleEngine;
    const $ = id => document.getElementById(id);
    const STORE_KEY = 'tactsim-armies-v1';
    const PALETTE = ['#70dae8', '#ff9b83', '#d3b6ff', '#e0cb83', '#89db9b', '#e69aca'];
    const MAX_ROUNDS_AUTO = 200;

    const DEMO = [
        {id: 'demo-1', name: 'Легион Аврора', count: 150, hp: 3, attackMin: 2, attackMax: 5, defenseMin: 1, defenseMax: 3, color: '#70dae8'},
        {id: 'demo-2', name: 'Орда Крайта', count: 150, hp: 3, attackMin: 1, attackMax: 5, defenseMin: 1, defenseMax: 3, color: '#ff9b83'}
    ];

    let armies = loadArmies();
    let editingId = null;
    let sides = [];
    let fullResult = null;
    let result = null;
    let frame = 0;
    let autoRunning = false;
    let selection = new Set();
    let manualLog = []; /* ручные убой: {round, killsBy: {sideId: n}} */
    window.__tactsim = {}; /* отладочный доступ из консоли браузера */

    function loadArmies() {
        try {
            const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
            if (Array.isArray(raw))
                return raw.filter(a => a && typeof a.name === 'string' && a.name.trim());
        } catch (e) {}
        return DEMO.map(a => ({...a}));
    }
    function saveArmies() {
        try {
            localStorage.setItem(STORE_KEY, JSON.stringify(armies));
        } catch (e) {}
    }

    const node = (tag, text, cls) => {
        const e = document.createElement(tag);
        if (text != null)
            e.textContent = text;
        if (cls)
            e.className = cls;
        return e;
    };

    /* ---------- ЛЕВАЯ ПАНЕЛЬ: СПИСОК АРМИЙ ---------- */

    function typeLine(t) {
        return `${t.name}: ${t.count} · HP ${t.hp} · А ${t.attackMin}–${t.attackMax} · З ${t.defenseMin}–${t.defenseMax} · ПЗ ${t.psiMin ?? t.defenseMin}–${t.psiMax ?? t.defenseMax}`;
    }

    function armyCard(a) {
        const card = node('div', null, 'army-card');
        card.draggable = true;
        card.dataset.armyId = a.id;
        card.style.setProperty('--army-color', a.color || '#70dae8');
        const head = node('div', null, 'army-card-head');
        head.append(node('strong', a.name));
        const tools = node('div', null, 'army-card-tools');
        const edit = node('button', '✎', 'icon-btn small');
        edit.type = 'button';
        edit.setAttribute('aria-label', 'Редактировать армию ' + a.name);
        edit.onclick = () => openArmyDialog(a);
        const del = node('button', '×', 'icon-btn small');
        del.type = 'button';
        del.setAttribute('aria-label', 'Удалить армию ' + a.name);
        del.onclick = () => {
            if (!confirm('Удалить армию «' + a.name + '»?'))
                return;
            armies = armies.filter(x => String(x.id) !== String(a.id));
            sides.forEach(s => s.armyIds = s.armyIds.filter(id => String(id) !== String(a.id)));
            saveArmies();
            renderArmies();
            renderSides();
        };
        tools.append(edit, del);
        head.append(tools);
        card.append(head);
        const st = ENGINE.stats(a);
        card.append(node('small', st.count + ' солдат'));
        const comp = node('div', null, 'army-comp');
        for (const t of st.types)
            comp.append(node('small', typeLine(t)));
        card.append(comp);
        const used = sides.some(s => s.armyIds.some(id => String(id) === String(a.id)));
        if (used) {
            card.append(node('small', 'Введена в сражение', 'army-in-battle'));
        } else {
            const select = node('select');
            select.setAttribute('aria-label', 'Сторона для армии ' + a.name);
            select.append(new Option('Не участвует', ''), ...sides.map(s => new Option(s.name, s.id)));
            select.onchange = () => assign(a.id, select.value);
            card.append(select);
        }
        card.ondragstart = e => e.dataTransfer.setData('text/plain', String(a.id));
        return card;
    }

    function renderArmies() {
        const list = $('army-list');
        if (!armies.length) {
            list.replaceChildren(node('p', 'Армий нет. Создайте первую — кнопка «＋ Создать армию» выше.', 'panel-hint'));
            return;
        }
        list.replaceChildren(...armies.map(armyCard));
    }

    /* ---------- ДИАЛОГ АРМИИ: ТИПЫ СОЛДАТ ---------- */

    let draft = null;
    const uid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2);

    const TYPE_FIELDS = [
        ['count', 'Численность', 0, 100000],
        ['hp', 'HP', 1, 300],
        ['attackMin', 'Атака от', 0, 1000],
        ['attackMax', 'Атака до', 0, 1000],
        ['defenseMin', 'Защита от', 0, 1000],
        ['defenseMax', 'Защита до', 0, 1000],
        ['psiMin', 'Пси-защита от', 0, 1000],
        ['psiMax', 'Пси-защита до', 0, 1000]
    ];

    function renderTypeList() {
        const list = $('type-list');
        list.replaceChildren();
        draft.types.forEach((t, i) => {
            const card = node('article', null, 'type-form');
            const top = node('div', null, 'type-form-head');
            const name = node('input');
            name.value = t.name;
            name.maxLength = 100;
            name.placeholder = 'Название типа';
            name.setAttribute('aria-label', 'Название типа солдат');
            name.oninput = () => t.name = name.value;
            const rm = node('button', 'Удалить тип', 'ghost-btn');
            rm.type = 'button';
            rm.disabled = draft.types.length === 1;
            rm.onclick = () => {
                draft.types.splice(i, 1);
                renderTypeList();
            };
            top.append(name, rm);
            card.append(top);
            const grid = node('div', null, 'type-grid');
            for (const [key, label, min, max] of TYPE_FIELDS) {
                const l = node('label', label);
                const input = node('input');
                input.type = 'number';
                input.value = t[key] != null ? t[key] : (key === 'psiMin' ? (t.defenseMin ?? 5) : key === 'psiMax' ? (t.defenseMax ?? 20) : '');
                input.min = min;
                input.max = max;
                input.setAttribute('aria-label', `${label} — тип ${i + 1}`);
                input.oninput = () => t[key] = input.value === '' ? '' : Number(input.value);
                l.append(input);
                grid.append(l);
            }
            card.append(grid);
            list.append(card);
        });
        $('type-add').disabled = draft.types.length >= 20;
    }

    function openArmyDialog(item) {
        editingId = item ? String(item.id) : null;
        draft = item
            ? {id: item.id, name: item.name || '', color: item.color || '#70dae8', types: ENGINE.types(item).map(t => ({...t}))}
            : {id: uid(), name: '', color: PALETTE[armies.length % PALETTE.length],
               types: [{id: uid(), name: 'Ополчение', count: 20, hp: 3, attackMin: 5, attackMax: 20, defenseMin: 5, defenseMax: 20}]};
        $('army-dialog-title').textContent = item ? 'РЕДАКТИРОВАНИЕ АРМИИ' : 'НОВАЯ АРМИЯ';
        $('army-name').value = draft.name;
        $('army-color').value = draft.color;
        $('army-error').textContent = '';
        renderTypeList();
        $('army-dialog').showModal();
    }

    $('army-form').addEventListener('submit', e => {
        if (e.submitter && e.submitter.value === 'cancel')
            return;
        e.preventDefault();
        draft.name = $('army-name').value.trim();
        draft.color = $('army-color').value;
        try {
            const ts = ENGINE.types(draft);
            const total = ts.reduce((n, t) => n + t.count, 0);
            if (!total)
                throw Error('Суммарная численность должна быть больше нуля.');
            if (total > ENGINE.MAX_UNITS)
                throw Error(`Всего солдат: ${total} — превышен лимит ${ENGINE.MAX_UNITS}.`);
            draft.types = ts;
        } catch (err) {
            $('army-error').textContent = err.message;
            return;
        }
        if (editingId != null) {
            const i = armies.findIndex(a => String(a.id) === editingId);
            if (i >= 0)
                armies[i] = draft;
        } else {
            armies.push(draft);
        }
        saveArmies();
        $('army-dialog').close();
        renderArmies();
        renderSides();
    });

    $('type-add').onclick = () => {
        draft.types.push({id: uid(), name: 'Новый тип', count: 10, hp: 3, attackMin: 5, attackMax: 20, defenseMin: 5, defenseMax: 20, psiMin: 5, psiMax: 20});
        renderTypeList();
    };
    $('army-add').onclick = () => openArmyDialog(null);

    /* ---------- ЭКСПОРТ / ИМПОРТ / ОЧИСТКА АРМИЙ ---------- */

    function downloadArmies() {
        if (!armies.length) {
            alert('Список армий пуст — экспортировать нечего.');
            return;
        }
        try {
            const blob = new Blob([JSON.stringify(armies, null, 2)], {type: 'application/json'});
            const url = URL.createObjectURL(blob);
            const link = node('a');
            link.href = url;
            link.download = 'armies.json';
            document.body.append(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        } catch (e) {
            alert('Экспорт не удался: ' + e.message);
        }
    }

    function importArmies(file) {
        if (!file)
            return;
        const reader = new FileReader();
        reader.onload = () => {
            let list;
            try {
                list = JSON.parse(reader.result);
            } catch (e) {
                alert('Файл повреждён или это не JSON.');
                return;
            }
            if (!Array.isArray(list)) {
                alert('В файле должен быть массив армий.');
                return;
            }
            const ok = [];
            const seen = new Set(armies.map(a => String(a.id)));
            for (const raw of list) {
                try {
                    const types = ENGINE.types(raw);
                    if (!String(raw.name ?? '').trim())
                        throw Error('пустое имя');
                    if (!types.reduce((n, t) => n + t.count, 0))
                        throw Error('нулевая численность');
                    const id = raw.id != null ? String(raw.id) : uid();
                    if (seen.has(id))
                        continue;
                    seen.add(id);
                    ok.push({id, name: String(raw.name).trim(), color: raw.color || PALETTE[armies.length % PALETTE.length], types});
                } catch (e) { /* некорректная армия — пропускаем */ }
            }
            if (!ok.length) {
                alert('В файле нет корректных армий: нужно непустое имя и численность больше нуля.');
                return;
            }
            armies.push(...ok);
            saveArmies();
            renderArmies();
            alert('Импортировано армий: ' + ok.length + (ok.length < list.length ? ' из ' + list.length : ''));
        };
        reader.readAsText(file);
    }

    function clearArmies() {
        if (!confirm('Удалить все армии? Это действие нельзя отменить.'))
            return;
        armies = [];
        saveArmies();
        renderArmies();
        renderSides();
    }

    $('army-export').onclick = downloadArmies;
    $('army-import').onclick = () => $('army-import-file').click();
    $('army-import-file').onchange = e => { importArmies(e.target.files[0]); e.target.value = ''; };
    $('army-clear').onclick = clearArmies;

    /* ---------- РАССТАНОВКА: СТОРОНЫ КОНФЛИКТА ---------- */

    function initSides() {
        sides = [
            {id: 'side-1', name: 'Сторона 1', color: PALETTE[0], armyIds: []},
            {id: 'side-2', name: 'Сторона 2', color: PALETTE[1], armyIds: []}
        ];
    }

    function assign(armyId, sideId) {
        sides.forEach(s => s.armyIds = s.armyIds.filter(id => String(id) !== String(armyId)));
        const target = sides.find(s => s.id === sideId);
        if (target)
            target.armyIds.push(String(armyId));
        renderSides();
        renderArmies();
    }

    function renderSides() {
        const wrap = $('battle-sides');
        wrap.replaceChildren();
        sides.forEach((side, i) => {
            const el = node('section', null, 'battle-side');
            el.style.setProperty('--side-color', side.color);
            el.dataset.sideId = side.id;
            const head = node('div', null, 'battle-side-head');
            const name = node('input');
            name.value = side.name;
            name.maxLength = 80;
            name.setAttribute('aria-label', 'Название стороны ' + (i + 1));
            name.onchange = () => {
                side.name = name.value.trim() || 'Сторона ' + (i + 1);
                renderSides();
                renderArmies();
            };
            head.append(name);
            if (sides.length > 2) {
                const rm = node('button', '×', 'icon-btn small');
                rm.type = 'button';
                rm.setAttribute('aria-label', 'Удалить сторону');
                rm.onclick = () => {
                    sides = sides.filter(s => s !== side);
                    renderSides();
                    renderArmies();
                };
                head.append(rm);
            }
            const chips = node('div', null, 'battle-side-chips');
            for (const id of side.armyIds) {
                const a = armies.find(x => String(x.id) === String(id));
                if (!a)
                    continue;
                const chip = node('span', a.name + ' · ' + ENGINE.stats(a).count, 'army-chip');
                chip.style.setProperty('--army-color', a.color);
                const x = node('button', '×', 'chip-remove');
                x.type = 'button';
                x.setAttribute('aria-label', 'Убрать армию ' + a.name + ' со стороны');
                x.onclick = () => {
                    side.armyIds = side.armyIds.filter(v => String(v) !== String(id));
                    renderSides();
                    renderArmies();
                };
                chip.append(x);
                chips.append(chip);
            }
            if (!side.armyIds.length)
                chips.append(node('small', 'Пока пусто', 'chip-empty'));
            el.append(head, node('small', 'ПЕРЕТАЩИТЕ СЮДА АРМИИ', 'side-hint'), chips);
            el.ondragover = e => {
                e.preventDefault();
                el.classList.add('dragover');
            };
            el.ondragleave = () => el.classList.remove('dragover');
            el.ondrop = e => {
                e.preventDefault();
                el.classList.remove('dragover');
                const id = e.dataTransfer.getData('text/plain');
                if (id)
                    assign(id, side.id);
            };
            wrap.append(el);
        });
        $('battle-add-side').disabled = sides.length >= 6;
    }

    $('battle-add-side').onclick = () => {
        if (sides.length >= 6)
            return;
        sides.push({
            id: 'side-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)),
            name: 'Сторона ' + (sides.length + 1),
            color: PALETTE[sides.length % PALETTE.length],
            armyIds: []
        });
        renderSides();
        renderArmies();
    };

    $('battle-start').onclick = () => {
        try {
            $('battle-error').textContent = '';
            const ready = sides.filter(s => s.armyIds.length);
            if (ready.length < 2)
                throw Error('Нужно минимум две стороны с армиями.');
            const clean = ready.map(s => ({id: s.id, name: s.name, color: s.color, armyIds: s.armyIds.map(String)}));
            fullResult = ENGINE.createBattle({
                armies,
                sides: clean,
                seed: crypto.getRandomValues(new Uint32Array(1))[0],
                critsEnabled: $('battle-crits').checked
            });
            manualLog = [];
            territory = {sideId: null, sideName: '', color: '', psi: null};
            result = fullResult;
            window.__tactsim.fullResult = fullResult;
            window.__tactsim.result = result;
            window.__tactsim.psiRolls = () => (fullResult.psi && fullResult.psi.last && fullResult.psi.last.detail) || [];
            window.__tactsim.lastRolls = () => fullResult.lastRolls || [];
            $('battle-setup').hidden = true;
            $('battle-playback').hidden = false;
            selection.clear();
            complete();
        } catch (e) {
            $('battle-error').textContent = e.message;
        }
    };

    /* ---------- КАНАВС: ФОРМАЦИЯ И ОТРИСОВКА ---------- */

    const canvas = $('battle-canvas');
    const ctx = canvas.getContext('2d');
    const CX = 500, CY = 380;
    const SECTOR_RADIUS = {center: 140, guard: 205, rear: 268};

    function jitter(i) {
        let h = (i * 2654435761) >>> 0;
        return (h % 1000) / 1000;
    }

    /* Формация дугой вокруг центра поля: Столкновение — ближе, арьергард — дальше, тыл — край. */
    function layoutPositions(units, sides) {
        const pos = new Array(units.length);
        const nSides = Math.max(2, sides.length);
        sides.forEach((side, si) => {
            const angle = -Math.PI / 2 + si * 2 * Math.PI / nSides;
            for (const sector of ['center', 'guard', 'rear']) {
                const idx = [];
                for (let i = 0; i < units.length; i++)
                    if (units[i].sideId === side.id && units[i].sector === sector)
                        idx.push(i);
                if (!idx.length)
                    continue;
                const m = idx.length;
                const span = Math.min(2.6, 0.5 + m * 0.02);
                idx.forEach((ui, k) => {
                    const t = m === 1 ? 0 : (k / (m - 1) - 0.5) * span;
                    const a = angle + t;
                    const r = SECTOR_RADIUS[sector] + jitter(ui) * 14;
                    pos[ui] = {x: CX + Math.cos(a) * r, y: CY + Math.sin(a) * r};
                });
            }
        });
        for (let i = 0; i < units.length; i++)
            if (!pos[i])
                pos[i] = {x: CX, y: CY};
        return pos;
    }

    function sideColor(id) {
        const s = fullResult.sides.find(x => x.id === id);
        return s ? s.color : '#91a4b6';
    }

    function draw(round, p) {
        if (!result)
            return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.strokeStyle = '#152738';
        ctx.lineWidth = 1;
        for (const r of [140, 205, 268]) {
            ctx.beginPath();
            ctx.arc(CX, CY, r, 0, Math.PI * 2);
            ctx.stroke();
        }
        const prev = round > 0 ? ENGINE.summarize(fullResult, round - 1) : null;
        const pos = layoutPositions(result.units, fullResult.sides);
        const radius = result.units.length > 2500 ? 2.2 : result.units.length > 800 ? 3 : 4;
        const prevActive = i => prev && !prev.units[i].dead && !prev.units[i].escaped;
        if (result.fireLines.length) {
            ctx.save();
            ctx.lineWidth = 1;
            ctx.strokeStyle = 'rgba(255, 214, 140, ' + (0.65 * p).toFixed(3) + ')';
            for (const [ai, ti] of result.fireLines) {
                const a = pos[ai], b = pos[ti];
                ctx.beginPath();
                ctx.moveTo(a.x, a.y);
                ctx.lineTo(b.x, b.y);
                ctx.stroke();
            }
            ctx.restore();
        }
        for (let i = 0; i < result.units.length; i++) {
            const u = result.units[i];
            const pt = pos[i];
            let alpha = 1;
            if (u.dead)
                alpha = prevActive(i) ? Math.max(0.18, 1 - 0.82 * p) : 0.18;
            else if (u.escaped)
                alpha = prevActive(i) ? Math.max(0.3, 1 - 0.7 * p) : 0.3;
            ctx.globalAlpha = alpha;
            ctx.fillStyle = sideColor(u.sideId);
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        if (selection.size) {
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#eaf6ff';
            for (const i of selection) {
                const u = result.units[i];
                if (!u || u.dead || u.escaped)
                    continue;
                const pt = pos[i];
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, radius + 3, 0, Math.PI * 2);
                ctx.stroke();
            }
        }
    }

    /* ---------- КАНАВС: ВЫДЕЛЕНИЕ ЮНИТОВ И КНОПКА «УБИТЬ» ---------- */

    /* Клик ЛКМ — выделить одного юнита; Shift+ЛКМ — добавить/снять из выделения;
       клик по пустому месту без Shift — снять всё выделение. */
    canvas.addEventListener('click', e => {
        if (!result || e.button !== 0)
            return;
        const r = canvas.getBoundingClientRect();
        const x = (e.clientX - r.left) * (canvas.width / r.width);
        const y = (e.clientY - r.top) * (canvas.height / r.height);
        const pos = layoutPositions(result.units, fullResult.sides);
        const radius = result.units.length > 2500 ? 2.2 : result.units.length > 800 ? 3 : 4;
        const tol = radius + 4;
        let best = -1, bestD = Infinity;
        for (let i = 0; i < result.units.length; i++) {
            const u = result.units[i];
            if (u.dead || u.escaped)
                continue;
            const d = (pos[i].x - x) * (pos[i].x - x) + (pos[i].y - y) * (pos[i].y - y);
            if (d <= tol * tol && d < bestD) {
                best = i;
                bestD = d;
            }
        }
        if (best < 0) {
            if (!e.shiftKey)
                selection.clear();
        } else if (e.shiftKey) {
            if (selection.has(best))
                selection.delete(best);
            else
                selection.add(best);
        } else {
            selection.clear();
            selection.add(best);
        }
        syncControls();
        draw(result.completedRounds, 1);
    });

    /* Сводка по сторонам — локальная копия computeScores движка для пересчёта после ручного убоя. */
    function recomputeScores(state) {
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

    function killSelected() {
        if (!fullResult || autoRunning || fullResult.finished)
            return;
        const targets = [...selection].filter(i => {
            const u = fullResult.units[i];
            return u && !u.dead && !u.escaped;
        });
        if (!targets.length) {
            alert('Выделите на канвасе живых юнитов: ЛКМ — один, Shift+ЛКМ — несколько.');
            return;
        }
        const skipped = selection.size - targets.length;
        for (const i of targets) {
            fullResult.units[i].hp = 0;
            fullResult.units[i].dead = true;
            const snap = fullResult.snapshots[fullResult.completedRounds];
            if (snap) {
                snap.hp[i] = 0;
                snap.dead[i] = 1;
            }
        }
        fullResult.scores = recomputeScores(fullResult);
        const snap = fullResult.snapshots[fullResult.completedRounds];
        if (snap)
            snap.scores = fullResult.scores.map(s => ({...s}));
        /* Если живой осталась одна сторона — бой завершён сразу. */
        const standing = fullResult.sides.filter(s => fullResult.units.some(u => u.sideId === s.id && !u.dead && !u.escaped));
        if (standing.length <= 1) {
            fullResult.finished = true;
            fullResult.winnerId = standing[0] ? standing[0].id : null;
            fullResult.winnerName = standing[0] ? standing[0].name : 'Ничья';
        }
        const manualBySide = {};
        for (const i of targets) {
            const u = fullResult.units[i];
            manualBySide[u.sideId] = (manualBySide[u.sideId] || 0) + 1;
        }
        let manualEntry = manualLog.find(e => e.round === fullResult.completedRounds);
        if (!manualEntry) {
            manualEntry = {round: fullResult.completedRounds, killsBy: {}};
            manualLog.push(manualEntry);
        }
        for (const [sid, n] of Object.entries(manualBySide))
            manualEntry.killsBy[sid] = (manualEntry.killsBy[sid] || 0) + n;
        selection.clear();
        result = fullResult;
        complete();
        if (!fullResult.finished)
            $('battle-round-status').textContent += ' · убито вручную: ' + targets.length + (skipped ? ' (ещё ' + skipped + ' вне боя — не убиты)' : '');
    }

    /* ---------- РАСШИРЕНИЕ ТЕРРИТОРИИ ---------- */

    let territory = {sideId: null, sideName: '', color: '', psi: null};

    function territoryStatus() {
        if (!territory.sideId)
            return '';
        const last = fullResult.psi && fullResult.psi.last;
        let note = 'Расширение территории: ' + territory.sideName + ' · Пси-атака ' + territory.psi;
        if (last && last.rolls) {
            const parts = [];
            for (const s of fullResult.sides) {
                const r = last.rolls[s.id];
                if (!r || (!r.passed && !r.failed))
                    continue;
                parts.push(s.name + ': провалили ' + r.failed + ' из ' + (r.passed + r.failed) + ' юнитов');
            }
            if (parts.length)
                note += ' · ' + parts.join(', ');
        }
        return note;
    }

    function territorySync() {
        const btn = $('territory-btn');
        if (!btn)
            return;
        if (!fullResult || $('battle-playback').hidden) {
            btn.disabled = true;
            btn.classList.remove('territory-active');
            btn.style.background = '';
            btn.style.borderColor = '';
            btn.textContent = 'Расширение территории';
            return;
        }
        btn.disabled = autoRunning || fullResult.finished;
        if (territory.sideId) {
            btn.classList.add('territory-active');
            btn.style.background = territory.color;
            btn.style.borderColor = territory.color;
            btn.textContent = 'Расширение территории · ' + territory.sideName;
        } else {
            btn.classList.remove('territory-active');
            btn.style.background = '';
            btn.style.borderColor = '';
            btn.textContent = 'Расширение территории';
        }
    }

    function territoryReset() {
        if (fullResult && fullResult.psi) {
            fullResult.psi.activeSide = null;
            fullResult.psi.mods = {};
        }
        territory = {sideId: null, sideName: '', color: '', psi: null};
        territorySync();
    }

    $('territory-btn').onclick = () => {
        if (!fullResult)
            return;
        if (territory.sideId) { /* повторное нажатие — выключение */
            territoryReset();
            complete();
            return;
        }
        const sel = $('territory-side');
        sel.replaceChildren(...fullResult.sides.map(s => {
            const o = document.createElement('option');
            o.value = s.id;
            o.textContent = s.name;
            return o;
        }));
        $('territory-psi').value = '';
        $('territory-result').textContent = '';
        $('territory-error').textContent = '';
        $('territory-dialog').showModal();
    };

    $('territory-cancel').onclick = () => $('territory-dialog').close();

    $('territory-roll').onclick = () => {
        let a = Math.max(1, Math.round(Number($('territory-dice-from').value) || 1));
        let b = Math.max(1, Math.round(Number($('territory-dice-to').value) || 20));
        if (a > b)
            [a, b] = [b, a];
        $('territory-psi').value = String(a + Math.floor(Math.random() * (b - a + 1)));
    };

    $('territory-activate').onclick = () => {
        $('territory-error').textContent = '';
        const psi = Number($('territory-psi').value);
        if (!Number.isInteger(psi) || psi < 1 || psi > 1000) {
            $('territory-error').textContent = 'Впишите результат Пси-атаки (целое 1–1000) или бросьте куб.';
            return;
        }
        try {
            const res = ENGINE.applyTerritory(fullResult, $('territory-side').value, psi);
            const s = fullResult.sides.find(x => x.id === $('territory-side').value) || {};
            territory.sideId = s.id;
            territory.sideName = s.name || '';
            territory.color = s.color || '';
            territory.psi = psi;
            const parts = [];
            for (const sid of Object.keys(res.rolls || {})) {
                const r = res.rolls[sid];
                if (!r.passed && !r.failed)
                    continue;
                const n = (fullResult.sides.find(x => x.id === sid) || {}).name || sid;
                parts.push(n + ': провалили ' + r.failed + ' из ' + (r.passed + r.failed) + ' юнитов');
            }
            $('territory-result').textContent = parts.length
                ? parts.join(', ') + ' — −5 к броскам провалившим.'
                : 'Пси-защиту никто не провалил: все юниты устояли.';
            $('territory-dialog').close();
            complete();
        } catch (e) {
            $('territory-error').textContent = e.message;
        }
    };

    /* ---------- ПРОИГРЫВАНИЕ ---------- */

    function renderLog() {
        const board = $('battle-scoreboard');
        board.replaceChildren(...result.scores.map(s => node('div', s.name + ' · ' + s.alive + ' солдат на поле · HP ' + s.hp + (s.escaped ? ' · сбежало ' + s.escaped : ''), 'score-line')));
        const log = $('battle-log');
        /* Журнал пересобирается заново на каждом обновлении — запоминаем, был ли он раскрыт. */
        const wasOpen = !!log.querySelector('details') && log.querySelector('details').open;
        log.replaceChildren();
        const tail = node('details');
        tail.open = wasOpen;
        tail.append(node('summary', 'Журнал раундов'));
        const body = node('div', null, 'log-scroll');
        for (const entry of fullResult.log.slice(0, result.completedRounds)) {
            const wrap = node('div', null, 'log-round');
            wrap.dataset.round = entry.round;
            for (const s of fullResult.sides) {
                const hits = entry.hitsBy ? (entry.hitsBy[s.id] || 0) : entry.hits;
                const kills = entry.killsBy ? (entry.killsBy[s.id] || 0) : 0;
                wrap.append(node('p', 'Раунд ' + entry.round + ': ' + s.name + ' — попаданий ' + hits + ' — убито противников ' + kills));
            }
            const manual = manualLog.find(e => e.round === entry.round);
            if (manual)
                for (const s of fullResult.sides) {
                    const n = manual.killsBy[s.id];
                    if (n)
                        wrap.append(node('p', 'Раунд ' + entry.round + ': убито вручную юнитов стороны «' + s.name + '» — ' + n, 'log-manual'));
                }
            body.append(wrap);
        }
        if (result.finished)
            body.append(node('p', result.winnerId ? 'Итог: ' + result.winnerName + ' удерживает поле.' : 'Итог: ничья — поле не удержал никто.'));
        tail.append(body);
        log.append(tail);
        const viewed = body.querySelector('[data-round="' + result.completedRounds + '"]');
        if (viewed)
            viewed.scrollIntoView({block: 'nearest'});
    }

    function syncControls() {
        $('round-prev').disabled = result.completedRounds === 0 || autoRunning;
        $('round-next').disabled = autoRunning || result.completedRounds >= fullResult.completedRounds;
        $('round-extend').disabled = autoRunning || fullResult.finished;
        $('battle-full').disabled = fullResult.finished;
        $('battle-full').textContent = autoRunning ? 'Остановить расчёт' : 'Симулировать полное сражение';
        $('battle-kill').disabled = autoRunning || fullResult.finished || !selection.size;
        $('battle-kill').textContent = selection.size ? 'Убить (' + selection.size + ')' : 'Убить';
        territorySync();
    }

    function complete() {
        window.__tactsim.fullResult = fullResult;
        window.__tactsim.result = result;
        cancelAnimationFrame(frame);
        draw(result.completedRounds, 1);
        $('battle-round-status').textContent = result.finished ? 'ПОБЕДИТЕЛЬ: ' + result.winnerName : 'Раунд ' + result.completedRounds + ' · бой продолжается';
        const tnote = territoryStatus();
        if (tnote)
            $('battle-round-status').textContent += ' · ' + tnote;
        renderLog();
        syncControls();
    }

    function animateLatest() {
        const start = performance.now();
        const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 750;
        function tick(now) {
            const p = duration ? Math.min(1, (now - start) / duration) : 1;
            draw(result.completedRounds, p);
            if (p < 1)
                frame = requestAnimationFrame(tick);
            else
                complete();
        }
        frame = requestAnimationFrame(tick);
    }

    function advanceRound(animate = true) {
        if (fullResult.finished || autoRunning)
            return;
        fullResult = ENGINE.nextRound(fullResult);
        result = fullResult;
        if (animate)
            animateLatest();
        else
            complete();
    }

    function selectRound(n) {
        cancelAnimationFrame(frame);
        result = ENGINE.summarize(fullResult, n);
        complete();
    }

    function fullBattle() {
        if (autoRunning) {
            autoRunning = false;
            complete();
            return;
        }
        if (fullResult.finished)
            return;
        autoRunning = true;
        complete();
        function chunk() {
            if (!autoRunning)
                return;
            try {
                for (let i = 0; i < 5 && !fullResult.finished && fullResult.completedRounds < MAX_ROUNDS_AUTO; i++)
                    ENGINE.nextRound(fullResult);
                result = fullResult;
                draw(result.completedRounds, 1);
                $('battle-round-status').textContent = result.finished ? 'ПОБЕДИТЕЛЬ: ' + result.winnerName : 'Раунд ' + result.completedRounds + ' · бой продолжается';
                renderLog();
                syncControls();
            } catch (e) {
                $('battle-error').textContent = e.message;
                autoRunning = false;
                complete();
                return;
            }
            if (fullResult.finished || fullResult.completedRounds >= MAX_ROUNDS_AUTO) {
                autoRunning = false;
                complete();
                return;
            }
            requestAnimationFrame(chunk);
        }
        requestAnimationFrame(chunk);
    }

    $('round-prev').onclick = () => selectRound(Math.max(0, result.completedRounds - 1));
    $('round-next').onclick = () => selectRound(Math.min(fullResult.completedRounds, result.completedRounds + 1));
    $('round-extend').onclick = () => advanceRound(true);
    $('battle-full').onclick = fullBattle;
    $('battle-kill').onclick = killSelected;
    $('battle-again').onclick = () => {
        autoRunning = false;
        cancelAnimationFrame(frame);
        selection.clear();
        territory = {sideId: null, sideName: '', color: '', psi: null};
        $('battle-playback').hidden = true;
        $('battle-setup').hidden = false;
        $('battle-error').textContent = '';
    };

    /* ---------- СТАРТ ---------- */
    initSides();
    renderArmies();
    renderSides();
})();
