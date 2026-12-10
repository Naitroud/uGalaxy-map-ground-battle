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
    let manualLog = []; /* ручные убой: {round, seq, killsBy: {sideId: n}} */
    let actionSeq = 0; /* сквозная нумерация действий между раундами */
    let armiesLocked = false; /* панель армий заблокирована на время боя */
    let heroSession = null; /* пошаговый раунд: пауза на попаданиях по героям */
    let heroDialogOpen = false; /* открыт диалог решения по герою */
    let rollsOpen = false; /* раскрыт блок «Журнал боя» */
    window.__tactsim = {}; /* отладочный доступ из консоли */

    let animSpeed = 1; /* множитель скорости анимации из бегунка */
    let animState = null; /* {start, duration, active} — живое применение скорости без скачка */
    try {
        const v = parseFloat(localStorage.getItem('tactsim-anim-speed'));
        if (Number.isFinite(v) && v >= 0.25 && v <= 4)
            animSpeed = v;
    } catch (e) {}

    function animDuration() {
        const shots = result && result.fireLines ? result.fireLines.length : 0;
        return matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 :
            Math.min(5000, 750 + shots * 150) / animSpeed;
    }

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
        const sh = (t.shield ?? 0) > 0 ? ` · Щ ${t.shield}` : '';
        const base = `${t.name}: ${t.count} · HP ${t.hp}${sh} · МА ${t.multiAttack ?? 1} · У ${t.damage ?? 1} · А ${t.attackMin}–${t.attackMax} · З ${t.defenseMin}–${t.defenseMax} · ПЗ ${t.psiMin ?? t.defenseMin}–${t.psiMax ?? t.defenseMax}`;
        const fl = (t.cosmoKnight ? ' · КР' : '') + (t.integratedShields ? ' · ИЩ' : '');
        if (!t.hero)
            return base + fl;
        return base + fl + ' · ★ ' + (ENGINE.HERO_ICONS[t.icon] || 'Звезда') +
            (t.hasAbilities === false ? ' · без способностей' : '');
    }

    function armyCard(a) {
        const card = node('div', null, 'army-card');
        card.draggable = !armiesLocked;
        card.dataset.armyId = a.id;
        card.style.setProperty('--army-color', a.color || '#70dae8');
        const head = node('div', null, 'army-card-head');
        head.append(node('strong', a.name));
        const tools = node('div', null, 'army-card-tools');
        const edit = node('button', '✎', 'icon-btn small');
        edit.type = 'button';
        edit.setAttribute('aria-label', 'Редактировать армию ' + a.name);
        edit.onclick = () => {
            if (armiesLocked)
                return;
            openArmyDialog(a);
        };
        const del = node('button', '×', 'icon-btn small');
        del.type = 'button';
        del.setAttribute('aria-label', 'Удалить армию ' + a.name);
        del.onclick = () => {
            if (armiesLocked)
                return;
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
            select.onchange = () => {
                if (armiesLocked)
                    return;
                assign(a.id, select.value);
            };
            card.append(select);
        }
        card.ondragstart = e => {
            if (armiesLocked) {
                e.preventDefault();
                return;
            }
            e.dataTransfer.setData('text/plain', String(a.id));
        };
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

    /* Блокировка панели армий на время боя: карточки видны, интерактивы выключены */
    function setArmiesLocked(locked) {
        armiesLocked = locked;
        const panel = document.querySelector('.army-panel');
        if (!panel)
            return;
        panel.classList.toggle('locked', locked);
        /* Полный проход в обе стороны: снятие блокировки обязано вернуть disabled=false
           всем статическим кнопкам панели — они живут вне пересобираемого #army-list */
        panel.querySelectorAll('button, select, input').forEach(el => {
            el.disabled = locked;
        });
        panel.querySelectorAll('.army-card').forEach(el => {
            el.draggable = !locked;
        });
        /* Непрозрачный бейдж поверх кнопки «Создать армию»: читается на собственном
           фоне, позиция берётся из фактической геометрии кнопки при каждой блокировке */
        let badge = panel.querySelector('.lock-badge');
        if (locked) {
            const btn = $('army-add');
            if (!badge) {
                badge = document.createElement('div');
                badge.className = 'lock-badge';
                const t = document.createElement('span');
                t.className = 'lb-title';
                t.textContent = '⚔ Идёт сражение';
                const h = document.createElement('span');
                h.className = 'lb-hint';
                h.textContent = 'Недоступно до возврата к расстановке';
                badge.append(t, h);
                panel.appendChild(badge);
            }
            if (btn) {
                const r = btn.getBoundingClientRect(), pr = panel.getBoundingClientRect();
                badge.style.top = (r.top - pr.top) + 'px';
                badge.style.left = (r.left - pr.left) + 'px';
                badge.style.width = r.width + 'px';
            }
        } else if (badge) {
            badge.remove();
        }
        if (!locked) {
            /* пересборка карточек и сторон восстанавливает исходные состояния элементов */
            renderArmies();
            renderSides();
        }
    }

    /* ---------- ДИАЛОГ АРМИИ: ТИПЫ СОЛДАТ ---------- */

    let draft = null;
    const uid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2);

    /* Сетка редактора: «Количество» живёт в шапке карточки типа; «Щит» — справа от HP. */
    const TYPE_FIELDS = [
        ['hp', 'HP', 1, 300],
        ['shield', 'Щит', 0, 100000],
        ['multiAttack', 'МультиАтака', 1, 100],
        ['damage', 'Урон', 0, 100000],
        ['attackMin', 'Атака от', 0, 1000],
        ['attackMax', 'Атака до', 0, 1000],
        ['defenseMin', 'Защита от', 0, 1000],
        ['defenseMax', 'Защита до', 0, 1000],
        ['psiMin', 'Пси-защита от', 0, 1000],
        ['psiMax', 'Пси-защита до', 0, 1000]
    ];

    let heroPreviews = []; /* перерисовки живых превью героев открытого диалога */
    document.getElementById('army-color').addEventListener('input', () => heroPreviews.forEach(f => f()));

    function renderTypeList() {
        const list = $('type-list');
        list.replaceChildren();
        heroPreviews = [];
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
            const cntWrap = node('label', 'Кол-во');
            cntWrap.className = 'type-count';
            const cnt = node('input');
            cnt.type = 'number';
            cnt.value = t.count != null ? t.count : 10;
            cnt.min = 0;
            cnt.max = 100000;
            cnt.setAttribute('aria-label', `Количество — тип ${i + 1}`);
            cnt.oninput = () => t.count = cnt.value === '' ? '' : Number(cnt.value);
            cntWrap.append(cnt);
            top.append(name, cntWrap, rm);
            card.append(top);
            const grid = node('div', null, 'type-grid');
            for (const [key, label, min, max] of TYPE_FIELDS) {
                const l = node('label', label);
                const input = node('input');
                input.type = 'number';
                input.value = t[key] != null ? t[key] :
                    key === 'psiMin' ? (t.defenseMin ?? 5) :
                    key === 'psiMax' ? (t.defenseMax ?? 20) :
                    key === 'multiAttack' ? 1 :
                    key === 'damage' ? 1 :
                    key === 'shield' ? 0 : '';
                input.min = min;
                input.max = max;
                input.setAttribute('aria-label', `${label} — тип ${i + 1}`);
                input.oninput = () => t[key] = input.value === '' ? '' : Number(input.value);
                l.append(input);
                grid.append(l);
            }
            card.append(grid);
            /* Строка героя: флаг, выбор иконки из реестра движка, живое превью 32x32 */
            const hrow = node('div', null, 'hero-row');
            const hchk = node('input');
            hchk.type = 'checkbox';
            hchk.checked = !!t.hero;
            hchk.id = 'hero-chk-' + i;
            hchk.setAttribute('aria-label', 'Героический юнит — тип ' + (i + 1));
            const hlab = node('label', 'Героический юнит');
            hlab.htmlFor = hchk.id;
            const achk = node('input');
            achk.type = 'checkbox';
            achk.checked = t.hasAbilities !== false;
            achk.id = 'ab-chk-' + i;
            achk.setAttribute('aria-label', 'Способности — тип ' + (i + 1));
            achk.disabled = !t.hero;
            const alab = node('label', 'Способности');
            alab.htmlFor = achk.id;
            const hsel = node('select');
            hsel.setAttribute('aria-label', 'Иконка героя — тип ' + (i + 1));
            for (const [id, label] of Object.entries(ENGINE.HERO_ICONS))
                hsel.append(new Option(label, id));
            hsel.value = t.icon || 'star';
            hsel.disabled = !t.hero;
            const hprev = document.createElement('canvas');
            hprev.width = 32;
            hprev.height = 32;
            hprev.className = 'hero-preview';
            const redraw = () => {
                const c = hprev.getContext('2d');
                c.clearRect(0, 0, 32, 32);
                const col = $('army-color').value || draft.color || '#70dae8';
                const hr = 4 * HERO_SCALE; /* радиус героя = боевой радиус × 1.7 */
                if (!t.hero) { /* обычный юнит — без значка */
                    c.fillStyle = shade(col, 0.45);
                    c.beginPath();
                    c.arc(16, 16, 4, 0, Math.PI * 2);
                    c.fill();
                    c.lineWidth = Math.max(0.8, 4 * 0.3);
                    c.strokeStyle = col;
                    c.beginPath();
                    c.arc(16, 16, 4 + 1 + c.lineWidth / 2, 0, Math.PI * 2);
                    c.stroke();
                    return;
                }
                c.fillStyle = shade(col, 0.45);
                c.beginPath();
                c.arc(16, 16, hr, 0, Math.PI * 2);
                c.fill();
                c.lineWidth = Math.max(0.8, hr * 0.3);
                c.strokeStyle = col;
                c.beginPath();
                c.arc(16, 16, hr + 1 + c.lineWidth / 2, 0, Math.PI * 2);
                c.stroke();
                drawHeroIcon(c, t.icon || 'star', 16, 16, hr, shade(col, 0.45));
            };
            hchk.onchange = () => {
                t.hero = hchk.checked;
                hsel.disabled = !t.hero;
                achk.disabled = !t.hero;
                redraw();
            };
            achk.onchange = () => {
                t.hasAbilities = achk.checked;
            };
            hsel.onchange = () => {
                t.icon = hsel.value;
                redraw();
            };
            heroPreviews.push(redraw);
            redraw(); /* начальная отрисовка: селектор уже заполнен сохранённой иконкой */
            hrow.append(hchk, hlab, achk, alab, hsel, hprev);
            card.append(hrow);
            /* Строка флагов: Космо-рыцарь / Интегрированные щиты */
            const frow = node('div', null, 'flags-row');
            const kchk = node('input');
            kchk.type = 'checkbox';
            kchk.checked = !!t.cosmoKnight;
            kchk.id = 'ck-chk-' + i;
            kchk.setAttribute('aria-label', 'Космо-рыцарь — тип ' + (i + 1));
            const klab = node('label', 'Космо-рыцарь');
            klab.htmlFor = kchk.id;
            const ischk = node('input');
            ischk.type = 'checkbox';
            ischk.checked = !!t.integratedShields;
            ischk.id = 'is-chk-' + i;
            ischk.setAttribute('aria-label', 'Интегрированные щиты — тип ' + (i + 1));
            const islab = node('label', 'Интегрированные щиты');
            islab.htmlFor = ischk.id;
            kchk.onchange = () => {
                t.cosmoKnight = kchk.checked;
            };
            ischk.onchange = () => {
                t.integratedShields = ischk.checked;
            };
            frow.append(kchk, klab, ischk, islab);
            card.append(frow);
            list.append(card);
        });
        $('type-add').disabled = draft.types.length >= 20;
    }

    function openArmyDialog(item) {
        editingId = item ? String(item.id) : null;
        draft = item
            ? {id: item.id, name: item.name || '', color: item.color || '#70dae8', types: ENGINE.types(item).map(t => ({...t}))}
            : {id: uid(), name: '', color: PALETTE[armies.length % PALETTE.length],
               types: [{id: uid(), name: 'Ополчение', count: 20, hp: 3, shield: 0, attackMin: 5, attackMax: 20, defenseMin: 5, defenseMax: 20, multiAttack: 1, damage: 1, hero: false, icon: null, cosmoKnight: false, integratedShields: false}]};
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

    /* Справочник прочности щитов и урона оружия — диалоговое окно по кнопке «?»
       рядом с заголовком «СОСТАВ АРМИИ». Статический текст убран: цифры
       обновляются в одном месте — в разметке hints-dialog. */
    $('hints-btn').onclick = () => $('hints-dialog').showModal();
    document.querySelectorAll('#hints-dialog [data-close]').forEach(b =>
        b.addEventListener('click', () => $('hints-dialog').close()));

    $('type-add').onclick = () => {
        draft.types.push({id: uid(), name: 'Новый тип', count: 10, hp: 3, shield: 0, attackMin: 5, attackMax: 20, defenseMin: 5, defenseMax: 20, psiMin: 5, psiMax: 20, multiAttack: 1, damage: 1, hero: false, icon: null, cosmoKnight: false, integratedShields: false});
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
            $('battle-setup').hidden = true;
            $('battle-playback').hidden = false;
            selection.clear();
            complete();
            setArmiesLocked(true);
        } catch (e) {
            $('battle-error').textContent = e.message;
        }
    };

    /* ---------- КАНАВС: ФОРМАЦИЯ И ОТРИСОВКА ---------- */

    const canvas = $('battle-canvas');
    const ctx = canvas.getContext('2d');
    const CX = canvas.width / 2;
    const CY = canvas.height / 2;
    const SECTOR_RADIUS = {center: 140, guard: 205, rear: 268};
    const SPAN_CFG = {
        center: {k: 2.2, cap: 3.0},  /* Столкновение — растянутая дуга */
        guard: {k: 1.0, cap: 3.0},  /* арьергард — исходная плотная дуга */
        rear: {k: 1.0, cap: 2.6}
    };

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
                const cfg = SPAN_CFG[sector];
                const span = Math.min(Math.min(cfg.cap, 2 * Math.PI / nSides - 0.2), (0.5 + m * 0.02) * cfg.k);
                /* Герои раскидываются по дуге равномерно: разреженные слоты среди обычных
                   юнитов, а не подряд по индексам разворачивания (иначе — одна куча).
                   Слот героя k: floor((k + 0.5) * m / h) — герой встаёт в центр своей доли дуги. */
                const heroes = idx.filter(i => units[i].hero);
                const order = [];
                if (heroes.length && heroes.length < m) {
                    const normals = idx.filter(i => !units[i].hero);
                    const hs = new Set();
                    for (let k = 0; k < heroes.length; k++)
                        hs.add(Math.floor((k + 0.5) * m / heroes.length));
                    let hi = 0, ni = 0;
                    for (let k = 0; k < m; k++)
                        order.push(hs.has(k) ? heroes[hi++] : normals[ni++]);
                } else
                    order.push(...idx);
                order.forEach((ui, k) => {
                    const t = m === 1 ? 0 : (k / (m - 1) - 0.5) * span;
                    const a = angle + t;
                    /* Полосы расстановки: Столкновение — между дугами Столкновения и
                       арьергарда, арьергард — между дугами арьергарда и тыла, тыл —
                       на своей дуге. Корень из доли выравнивает плотность по площади
                       кольца (внешний край шире). Разброс детерминированный. */
                    let r;
                    if (sector === 'center')
                        r = SECTOR_RADIUS.center + Math.sqrt(jitter(ui)) * (SECTOR_RADIUS.guard - SECTOR_RADIUS.center);
                    else if (sector === 'guard')
                        r = SECTOR_RADIUS.guard + Math.sqrt(jitter(ui)) * (SECTOR_RADIUS.rear - SECTOR_RADIUS.guard);
                    else
                        r = SECTOR_RADIUS.rear + jitter(ui) * 14;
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

    /* Затемнение/осветление hex-цвета: k < 1 темнее, k > 1 светлее (каналы обрезаются до 255). */
    function shade(hex, k) {
        if (!/^#[0-9a-fA-F]{6}$/.test(hex))
            return hex;
        const r = Math.min(255, Math.round(parseInt(hex.slice(1, 3), 16) * k));
        const g = Math.min(255, Math.round(parseInt(hex.slice(3, 5), 16) * k));
        const b = Math.min(255, Math.round(parseInt(hex.slice(5, 7), 16) * k));
        return 'rgb(' + r + ',' + g + ',' + b + ')';
    }

    /* rgba из hex — для маркеров выстрела (орел и вспышка работают с прозрачностью) */
    function rgbaCol(hex, a) {
        if (!/^#[0-9a-fA-F]{6}$/.test(hex))
            return hex;
        return 'rgba(' + parseInt(hex.slice(1, 3), 16) + ',' + parseInt(hex.slice(3, 5), 16) + ',' +
            parseInt(hex.slice(5, 7), 16) + ',' + a.toFixed(3) + ')';
    }

    /* ---------- Анимация выстрела — вариант 2 «Импульс-кольцо» со стенда ----------
       Полный набор панели: линия по классу урона (dmgClass/LINE_STYLES/drawShotLine),
       маркер-кольцо у стрелка (drawRing), снаряд-импульс по линии (drawPulse),
       вспышка попадания с меткой урона (drawImpact). Свечение линий — через shadowBlur,
       НЕ широким штрихом, иначе вокруг тёмного ядра появятся двойные «рельсы».
       Поверх стендовых классов — семантика щита проекта: если щит поглотил часть
       урона, линия гаснет к цели (градиент пропорционально дошедшему урону);
       крит — белое горячее ядро поверх; гибель цели — кольцо попадания красным. */
    const MARKER_WHITE = '#fff6d6';
    const HIT_FRAC = 0.62; /* момент попадания импульса в цель */
    function dmgClass(d) {
        return d < 5 ? 0 : (d === 5 ? 1 : 2);
    }
    const LINE_STYLES = [
        { core: '#a855f7', glow: null },
        { core: '#4f8ef7', glow: '#4f8ef7', blur: 7 },
        { core: '#000000', glow: '#9fd0ff', blur: 9, haloBlur: 16, haloAlpha: 0.45 }
    ];
    function lineStyle(dmg) {
        return LINE_STYLES[dmgClass(dmg)];
    }
    function drawShotLine(g, x1, y1, x2, y2, dmg, a, fade, crit) {
        if (a <= 0)
            return;
        const st = lineStyle(dmg);
        const soft = fade != null && fade < 1; /* щит поглотил часть урона — линия гаснет к цели */
        const mkGrad = c => {
            const gr = g.createLinearGradient(x1, y1, x2, y2);
            gr.addColorStop(0, c);
            gr.addColorStop(1, rgbaCol(c, Math.max(0, fade)));
            return gr;
        };
        g.save();
        g.lineCap = 'round';
        if (st.glow) {
            const glowC = st.glow;
            g.globalAlpha = a;
            g.strokeStyle = soft ? mkGrad(glowC) : glowC;
            g.lineWidth = 1;
            g.shadowColor = glowC;
            g.shadowBlur = st.blur;
            g.beginPath();
            g.moveTo(x1, y1);
            g.lineTo(x2, y2);
            g.stroke();
            if (st.haloBlur) { /* широкий мягкий ореол тяжёлого */
                g.shadowBlur = st.haloBlur;
                g.globalAlpha = a * st.haloAlpha;
                g.beginPath();
                g.moveTo(x1, y1);
                g.lineTo(x2, y2);
                g.stroke();
            }
        }
        g.shadowBlur = 0;
        g.globalAlpha = a;
        g.strokeStyle = soft ? mkGrad(st.core) : st.core;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
        if (crit) { /* подтверждённый крит — белое горячее ядро поверх */
            g.strokeStyle = MARKER_WHITE;
            g.beginPath();
            g.moveTo(x1, y1);
            g.lineTo(x2, y2);
            g.stroke();
        }
        g.restore();
    }
    /* Маркер: импульс-кольцо у стрелка (0..0.3 фазы). Радиус масштабируется
       под фактический размер юнита проекта (на стенде U_R = 11, здесь точки мельче). */
    function drawRing(g, sx, sy, R, color, local, a) {
        const p = local / 0.3;
        if (p >= 1 || a <= 0)
            return;
        g.strokeStyle = rgbaCol(color, (1 - p) * a);
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(sx, sy, R + 2 + (12 + R * 2) * p, 0, 7);
        g.stroke();
    }
    /* Импульс по линии: снаряд-отрезок 7 px + хвост из трёх звеньев; летит до HIT_FRAC.
       Тонировка по классу урона: слабый — белый болт, тяжёлый — тёмное ядро в ореоле. */
    function drawPulse(g, s, local, a) {
        if (local <= 0.005 || local > HIT_FRAC)
            return;
        const k = local / HIT_FRAC;
        const px = s.x + (s.tx - s.x) * k, py = s.y + (s.ty - s.y) * k;
        const dx = s.tx - s.x, dy = s.ty - s.y, len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const st = lineStyle(s.dmg);
        const glowC = st.glow || st.core;
        const coreC = s.dmg >= 6 ? '#0a0f14' : '#ffffff';
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.lineCap = 'round';
        for (let i = 1; i <= 3; i++) { /* хвост */
            const off = 6 + i * 5, seg = 5 - i * 1.2;
            g.strokeStyle = rgbaCol(glowC, Math.max(0, a * (0.55 - 0.16 * i)));
            g.lineWidth = 2.2 - i * 0.5;
            g.beginPath();
            g.moveTo(px - ux * off, py - uy * off);
            g.lineTo(px - ux * (off + seg), py - uy * (off + seg));
            g.stroke();
        }
        g.strokeStyle = rgbaCol(glowC, 0.9 * a); /* свечение ядра */
        g.shadowColor = glowC;
        g.shadowBlur = 8;
        g.lineWidth = 4;
        g.beginPath();
        g.moveTo(px - ux * 3.5, py - uy * 3.5);
        g.lineTo(px + ux * 3.5, py + uy * 3.5);
        g.stroke();
        g.globalCompositeOperation = 'source-over'; /* сердцевина */
        g.shadowBlur = 0;
        g.strokeStyle = coreC;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(px - ux * 3.5, py - uy * 3.5);
        g.lineTo(px + ux * 3.5, py + uy * 3.5);
        g.stroke();
        g.restore();
    }
    /* Кольцо попадания у цели. Гибель цели — кольцо красным. Метку урона не рисуем. */
    function drawImpact(g, s, local) {
        if (local < HIT_FRAC || local > 0.88)
            return;
        const k = (local - HIT_FRAC) / (0.88 - HIT_FRAC);
        const col = s.killed ? '#ff6b6b' : s.tcolor;
        g.save();
        g.strokeStyle = rgbaCol(col, (1 - k) * 0.9);
        g.lineWidth = 2 - 1.2 * k;
        g.beginPath();
        g.arc(s.tx, s.ty, 3 + k * 20, 0, 7);
        g.stroke();
        g.restore();
    }

    /* ---------- Золотые значки героев ---------- */
    const HERO_GOLD = '#dfc189'; /* тот же золот, что --gold в стилях; значок героя всегда золотой */
    const HERO_SCALE = 1.7;      /* герой рисуется крупнее обычного юнита */
    /* Иконки рисуются в единичном пространстве [-1,1]; к моменту вызова ctx переведён
       в центр юнита и отмасштабирован на радиус героя. Вырезы (глазницы, зрачок,
       язычок пламени, грань кристалла, вырез полумесяца, контур щита, жилка пера,
       носовая прорезь шлема) заполняются цветом ядра армии — остаются «дырками». */
    const HERO_ICON_DRAW = {
        star(ctx) {
            ctx.beginPath();
            for (let k = 0; k < 10; k++) {
                const a = -Math.PI / 2 + k * Math.PI / 5;
                const rr = k % 2 ? 0.42 : 0.95;
                ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
            }
            ctx.closePath();
            ctx.fill();
        },
        crown(ctx) {
            ctx.beginPath();
            ctx.moveTo(-0.75, 0.35);
            ctx.lineTo(-0.75, -0.4);
            ctx.lineTo(-0.38, 0.05);
            ctx.lineTo(0, -0.5);
            ctx.lineTo(0.38, 0.05);
            ctx.lineTo(0.75, -0.4);
            ctx.lineTo(0.75, 0.35);
            ctx.closePath();
            ctx.fill();
            ctx.fillRect(-0.75, 0.42, 1.5, 0.28);
        },
        sword(ctx) {
            ctx.beginPath();
            ctx.moveTo(0, -1.0);
            ctx.lineTo(0.1, -0.75);
            ctx.lineTo(0.1, 0.3);
            ctx.lineTo(-0.1, 0.3);
            ctx.lineTo(-0.1, -0.75);
            ctx.closePath();
            ctx.fill();
            ctx.fillRect(-0.45, 0.36, 0.9, 0.14);
            ctx.fillRect(-0.08, 0.5, 0.16, 0.28);
            ctx.beginPath();
            ctx.arc(0, 0.86, 0.12, 0, Math.PI * 2);
            ctx.fill();
        },
        shield(ctx, core) {
            ctx.beginPath();
            ctx.moveTo(0, -0.88);
            ctx.lineTo(0.62, -0.55);
            ctx.lineTo(0.62, 0.1);
            ctx.lineTo(0, 0.88);
            ctx.lineTo(-0.62, 0.1);
            ctx.lineTo(-0.62, -0.55);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(0, -0.55);
            ctx.lineTo(0.38, -0.35);
            ctx.lineTo(0.38, 0.02);
            ctx.lineTo(0, 0.5);
            ctx.lineTo(-0.38, 0.02);
            ctx.lineTo(-0.38, -0.35);
            ctx.closePath();
            ctx.fillStyle = core;
            ctx.fill();
        },
        skull(ctx, core) {
            ctx.beginPath();
            ctx.arc(0, -0.18, 0.6, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillRect(-0.32, 0.28, 0.64, 0.32);
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.arc(-0.23, -0.2, 0.16, 0, Math.PI * 2);
            ctx.arc(0.23, -0.2, 0.16, 0, Math.PI * 2);
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(0, 0.02);
            ctx.lineTo(0.09, 0.22);
            ctx.lineTo(-0.09, 0.22);
            ctx.closePath();
            ctx.fill();
            ctx.lineWidth = 0.06;
            ctx.strokeStyle = core;
            ctx.beginPath();
            for (const x of [-0.2, -0.07, 0.07, 0.2]) {
                ctx.moveTo(x, 0.3);
                ctx.lineTo(x, 0.6);
            }
            ctx.stroke();
        },
        bolt(ctx) {
            ctx.beginPath();
            ctx.moveTo(0.12, -0.95);
            ctx.lineTo(-0.5, 0.08);
            ctx.lineTo(-0.08, 0.08);
            ctx.lineTo(-0.2, 0.95);
            ctx.lineTo(0.5, -0.18);
            ctx.lineTo(0.04, -0.18);
            ctx.closePath();
            ctx.fill();
        },
        flame(ctx, core) {
            ctx.beginPath();
            ctx.moveTo(0.15, -0.95);
            ctx.quadraticCurveTo(-0.65, -0.25, -0.35, 0.4);
            ctx.quadraticCurveTo(-0.2, 0.68, 0.05, 0.68);
            ctx.quadraticCurveTo(0.4, 0.65, 0.45, 0.1);
            ctx.quadraticCurveTo(0.45, -0.4, 0.15, -0.95);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.moveTo(0.12, 0.02);
            ctx.quadraticCurveTo(-0.12, 0.2, 0.0, 0.45);
            ctx.quadraticCurveTo(0.16, 0.42, 0.2, 0.25);
            ctx.quadraticCurveTo(0.22, 0.12, 0.12, 0.02);
            ctx.closePath();
            ctx.fill();
        },
        eye(ctx, core) {
            ctx.beginPath();
            ctx.moveTo(-0.85, 0);
            ctx.quadraticCurveTo(0, -0.75, 0.85, 0);
            ctx.quadraticCurveTo(0, 0.75, -0.85, 0);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.arc(0, 0, 0.28, 0, Math.PI * 2);
            ctx.fill();
        },
        moon(ctx, core) {
            ctx.beginPath();
            ctx.arc(0, 0, 0.85, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.arc(0.42, -0.35, 0.68, 0, Math.PI * 2);
            ctx.fill();
        },
        crystal(ctx, core) {
            ctx.beginPath();
            ctx.moveTo(0, -0.9);
            ctx.lineTo(0.55, -0.2);
            ctx.lineTo(0, 0.9);
            ctx.lineTo(-0.55, -0.2);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = core;
            ctx.lineWidth = 0.1;
            ctx.beginPath();
            ctx.moveTo(0, -0.9);
            ctx.lineTo(0, 0.9);
            ctx.moveTo(-0.55, -0.2);
            ctx.lineTo(0.55, -0.2);
            ctx.stroke();
        },
        trident(ctx) {
            ctx.fillRect(-0.07, -0.1, 0.14, 1.0);
            ctx.fillRect(-0.55, -0.1, 1.1, 0.14);
            for (const x of [-0.62, -0.07, 0.48]) {
                ctx.fillRect(x, -0.55, 0.14, 0.5);
                ctx.beginPath();
                ctx.moveTo(x - 0.02, -0.5);
                ctx.lineTo(x + 0.07, -0.78);
                ctx.lineTo(x + 0.16, -0.5);
                ctx.closePath();
                ctx.fill();
            }
        },
        helmet(ctx, core) {
            ctx.beginPath();
            ctx.arc(0, -0.1, 0.72, Math.PI, 0);
            ctx.lineTo(0.72, 0.62);
            ctx.lineTo(-0.72, 0.62);
            ctx.closePath();
            ctx.fill();
            ctx.fillRect(-0.1, -1.05, 0.2, 0.55);
            ctx.fillStyle = core;
            ctx.fillRect(-0.34, 0.12, 0.68, 0.5);
            ctx.fillStyle = HERO_GOLD;
            ctx.fillRect(-0.07, 0.12, 0.14, 0.5);
        },
        bow(ctx) {
            ctx.lineWidth = 0.13;
            ctx.beginPath();
            ctx.arc(0.3, 0, 0.68, Math.PI * 0.72, Math.PI * 1.28);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(-0.1, -0.44);
            ctx.lineTo(-0.1, 0.44);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(-0.55, 0);
            ctx.lineTo(0.5, 0);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(0.85, 0);
            ctx.lineTo(0.42, -0.18);
            ctx.lineTo(0.42, 0.18);
            ctx.closePath();
            ctx.fill();
        },
        feather(ctx, core) {
            ctx.beginPath();
            ctx.moveTo(0.6, -0.85);
            ctx.quadraticCurveTo(0.72, -0.15, 0.35, 0.35);
            ctx.quadraticCurveTo(0.05, 0.7, -0.45, 0.9);
            ctx.quadraticCurveTo(-0.2, 0.35, 0.15, -0.2);
            ctx.quadraticCurveTo(0.4, -0.55, 0.6, -0.85);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = core;
            ctx.lineWidth = 0.1;
            ctx.beginPath();
            ctx.moveTo(0.58, -0.8);
            ctx.lineTo(-0.42, 0.85);
            ctx.stroke();
        },
        chevron(ctx) {
            for (const y of [-0.28, 0.22]) {
                ctx.beginPath();
                ctx.moveTo(-0.55, y);
                ctx.lineTo(0, y - 0.3);
                ctx.lineTo(0.55, y);
                ctx.lineTo(0.55, y + 0.18);
                ctx.lineTo(0, y - 0.12);
                ctx.lineTo(-0.55, y + 0.18);
                ctx.closePath();
                ctx.fill();
            }
        },
        cross(ctx) {
            ctx.fillRect(-0.14, -0.85, 0.28, 1.7);
            ctx.fillRect(-0.85, -0.14, 1.7, 0.28);
        },
        claws(ctx) {
            for (const k of [-1, 0, 1]) {
                ctx.save();
                ctx.translate(k * 0.3, 0);
                ctx.rotate(-0.7);
                ctx.fillRect(-0.09, -0.78, 0.18, 1.56);
                ctx.restore();
            }
        },
        banner(ctx) {
            ctx.fillRect(-0.6, -0.92, 0.12, 1.84);
            ctx.beginPath();
            ctx.moveTo(-0.48, -0.8);
            ctx.lineTo(0.68, -0.5);
            ctx.lineTo(-0.48, -0.2);
            ctx.closePath();
            ctx.fill();
        },
        horns(ctx) {
            ctx.lineWidth = 0.24;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(-0.65, 0.55);
            ctx.quadraticCurveTo(-0.85, -0.5, -0.1, -0.72);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(0.65, 0.55);
            ctx.quadraticCurveTo(0.85, -0.5, 0.1, -0.72);
            ctx.stroke();
            ctx.lineCap = 'butt';
            ctx.fillRect(-0.55, 0.55, 1.1, 0.22);
        },
        sun(ctx) {
            ctx.beginPath();
            ctx.arc(0, 0, 0.42, 0, Math.PI * 2);
            ctx.fill();
            for (let k = 0; k < 8; k++) {
                ctx.save();
                ctx.rotate(k * Math.PI / 4);
                ctx.fillRect(-0.08, -0.9, 0.16, 0.4);
                ctx.restore();
            }
        }
    };

    function drawHeroIcon(ctx, iconId, x, y, r, core) {
        const fn = HERO_ICON_DRAW[iconId];
        if (!fn)
            return;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(r, r);
        ctx.fillStyle = HERO_GOLD;
        fn(ctx, core);
        ctx.restore();
    }

        function draw(round, p) {
        if (!result)
            return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.strokeStyle = '#152738';
        ctx.lineWidth = 1;
        for (const r of Object.values(SECTOR_RADIUS)) {
            ctx.beginPath();
            ctx.arc(CX, CY, r, 0, Math.PI * 2);
            ctx.stroke();
        }
        const prev = round > 0 ? ENGINE.summarize(fullResult, round - 1) : null;
        const pos = layoutPositions(result.units, fullResult.sides);
        const radius = result.units.length > 2500 ? 2.2 : result.units.length > 800 ? 3 : 4;
        const unitR = i => result.units[i].hero ? radius * HERO_SCALE : radius;
        const prevActive = i => prev && !prev.units[i].dead && !prev.units[i].escaped && !prev.units[i].wounded;
        /* Выстрелы раунда проигрываются последовательно: видна ровно одна линия,
           в момент начала следующего слота предыдущая исчезает, последняя гаснет в конце. */
        const shots = result.fireLines.length;
        let markerShot = null; /* активный выстрел для маркера стрелка */
        if (shots && p > 0) {
            const idx = Math.min(shots - 1, Math.floor(p * shots));
            const local = shots > 1 ? (p - idx / shots) * shots : p;
            let alpha = Math.min(1, local * 4);
            if (idx === shots - 1 && p > 0.9)
                alpha *= Math.max(0, 1 - (p - 0.9) / 0.1);
            if (alpha > 0) {
                const f = result.fireLines[idx];
                const ai = f[0], ti = f[1];
                /* данные выстрела: старые снимки хранят только [стрелок, цель] —
                   урон тогда берём из типа стрелка */
                const dmg = f[2] != null ? f[2] : (result.units[ai].damage ?? 1);
                const absorbed = f[3] || 0;
                const crit = !!f[4], pierce = !!f[5], killed = !!f[6];
                const dealt = Math.max(0, dmg - absorbed);
                const fade = absorbed > 0 ? dealt / dmg : 1;
                const a = pos[ai], b = pos[ti];
                markerShot = {x: a.x, y: a.y, tx: b.x, ty: b.y, r: unitR(ai),
                    color: sideColor(result.units[ai].sideId),
                    tcolor: sideColor(result.units[ti].sideId),
                    dmg, dealt, killed, crit, fade, local, alpha};
                drawShotLine(ctx, a.x, a.y, b.x, b.y, dmg, alpha, fade, crit);
            }
        }
        /* Два прохода: сначала все обычные юниты, затем герои —
           их значки всегда поверх ядер и колец соседей, какие бы индексы у тех ни были. */
        const drawUnit = i => {
            const u = result.units[i];
            const pt = pos[i];
            let alpha = 1;
            if (u.dead || u.wounded)
                alpha = prevActive(i) ? Math.max(0.18, 1 - 0.82 * p) : 0.18;
            else if (u.escaped)
                alpha = prevActive(i) ? Math.max(0.3, 1 - 0.7 * p) : 0.3;
            ctx.globalAlpha = alpha;
            const col = sideColor(u.sideId);
            const r = unitR(i);
            ctx.fillStyle = shade(u.armyColor || col, 0.45); /* ядро — приглушённый оттенок армии */
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
            ctx.fill();
            const lw = Math.max(0.8, r * 0.3);
            const gap = 1; /* зазор между ядром и обводкой */
            ctx.lineWidth = lw;
            ctx.strokeStyle = col; /* контур — полный цвет стороны */
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, r + gap + lw / 2, 0, Math.PI * 2); /* кольцо с зазором от ядра */
            ctx.stroke();
            if (u.hero) /* золотой значок героя поверх ядра, вырезы — цветом ядра */
                drawHeroIcon(ctx, u.icon, pt.x, pt.y, r, shade(u.armyColor || col, 0.45));
        };
        for (let i = 0; i < result.units.length; i++)
            if (!result.units[i].hero)
                drawUnit(i);
        for (let i = 0; i < result.units.length; i++)
            if (result.units[i].hero)
                drawUnit(i);
        ctx.globalAlpha = 1;
        if (markerShot) {
            drawRing(ctx, markerShot.x, markerShot.y, markerShot.r, markerShot.color, markerShot.local, markerShot.alpha);
            drawPulse(ctx, markerShot, markerShot.local, markerShot.alpha);
            drawImpact(ctx, markerShot, markerShot.local);
        }
        if (selection.size) {
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#eaf6ff';
            for (const i of selection) {
                const u = result.units[i];
                if (!u || u.dead || u.escaped || u.wounded)
                    continue;
                const pt = pos[i];
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, unitR(i) + 3, 0, Math.PI * 2);
                ctx.stroke();
            }
        }
        if (marquee) {
            ctx.save();
            ctx.fillStyle = 'rgba(234, 246, 255, .08)';
            ctx.strokeStyle = 'rgba(234, 246, 255, .7)';
            ctx.setLineDash([4, 3]);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.rect(Math.min(marquee.x0, marquee.x1), Math.min(marquee.y0, marquee.y1),
                     Math.abs(marquee.x1 - marquee.x0), Math.abs(marquee.y1 - marquee.y0));
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        }
    }

    /* ---------- КАНАВС: ВЫДЕЛЕНИЕ ЮНИТОВ И КНОПКА «УБИТЬ» ---------- */

    /* Выделение: ЛКМ — один юнит; Shift+ЛКМ — добавить/снять; протягивание ЛКМ — рамкой,
       Shift+рамка — добавить к уже выделенным; клик по пустому месту без Shift — снять всё. */
    let marquee = null; /* {x0, y0, x1, y1, shift} — рамка во время протягивания */
    const canvasXY = e => {
        const r = canvas.getBoundingClientRect();
        return {x: (e.clientX - r.left) * (canvas.width / r.width),
                y: (e.clientY - r.top) * (canvas.height / r.height)};
    };
    const unitRadius = () => result.units.length > 2500 ? 2.2 : result.units.length > 800 ? 3 : 4;
    const hitUnit = (x, y) => {
        const pos = layoutPositions(result.units, fullResult.sides);
        let best = -1, bestD = Infinity;
        for (let i = 0; i < result.units.length; i++) {
            const u = result.units[i];
            if (u.dead || u.escaped || u.wounded)
                continue;
            const tol = (u.hero ? unitRadius() * HERO_SCALE : unitRadius()) + 4;
            const d = (pos[i].x - x) * (pos[i].x - x) + (pos[i].y - y) * (pos[i].y - y);
            if (d <= tol * tol && d < bestD) {
                best = i;
                bestD = d;
            }
        }
        return best;
    };
    const unitsInRect = q => {
        const x0 = Math.min(q.x0, q.x1), x1 = Math.max(q.x0, q.x1);
        const y0 = Math.min(q.y0, q.y1), y1 = Math.max(q.y0, q.y1);
        const pos = layoutPositions(result.units, fullResult.sides);
        const radius = unitRadius();
        const picked = new Set();
        for (let i = 0; i < result.units.length; i++) {
            const u = result.units[i];
            if (u.dead || u.escaped || u.wounded)
                continue;
            const pt = pos[i];
            const rr = u.hero ? radius * HERO_SCALE : radius;
            if (pt.x >= x0 - rr && pt.x <= x1 + rr && pt.y >= y0 - rr && pt.y <= y1 + rr)
                picked.add(i);
        }
        return picked;
    };
    canvas.addEventListener('mousedown', e => {
        if (!result || e.button !== 0)
            return;
        const {x, y} = canvasXY(e);
        marquee = {x0: x, y0: y, x1: x, y1: y, shift: e.shiftKey};
        e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
        if (!marquee)
            return;
        const {x, y} = canvasXY(e);
        marquee.x1 = Math.max(0, Math.min(canvas.width, x));
        marquee.y1 = Math.max(0, Math.min(canvas.height, y));
        draw(result.completedRounds, 1);
    });
    window.addEventListener('mouseup', e => {
        if (!marquee || e.button !== 0)
            return;
        const q = marquee;
        marquee = null;
        if (Math.hypot(q.x1 - q.x0, q.y1 - q.y0) < 4) {
            /* сдвиг меньше порога — обычный клик: выделить одного юнита */
            const {x, y} = canvasXY(e);
            const best = hitUnit(x, y);
            if (best < 0) {
                if (!q.shift)
                    selection.clear();
            } else if (q.shift) {
                if (selection.has(best))
                    selection.delete(best);
                else
                    selection.add(best);
            } else {
                selection.clear();
                selection.add(best);
            }
        } else {
            const picked = unitsInRect(q);
            if (!q.shift)
                selection.clear();
            for (const i of picked)
                selection.add(i);
        }
        syncControls();
        draw(result.completedRounds, 1);
    });

    /* Сводка по сторонам — локальная копия computeScores движка для пересчёта после ручного убоя. */
    function recomputeScores(state) {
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

    function killSelected() {
        if (!fullResult || autoRunning || fullResult.finished)
            return;
        const targets = [...selection].filter(i => {
            const u = fullResult.units[i];
            return u && !u.dead && !u.escaped && !u.wounded;
        });
        if (!targets.length) {
            alert('Выделите на канвасе живых юнитов: ЛКМ — один, Shift+ЛКМ — несколько.');
            return;
        }
        const skipped = selection.size - targets.length;
        /* Жертвы по сторонам. */
        const victimsBySide = {};
        for (const i of targets) {
            const u = fullResult.units[i];
            victimsBySide[u.sideId] = (victimsBySide[u.sideId] || 0) + 1;
        }
        /* Атрибуция: две стороны — убийства автоматически противной стороне;
           три и более — диалог выбора стороны-убийцы, отмена прерывает действие. */
        let attributions;
        if (fullResult.sides.length <= 2) {
            attributions = [];
            for (const s of fullResult.sides) {
                const n = victimsBySide[s.id];
                if (!n)
                    continue;
                const killer = fullResult.sides.find(x => x.id !== s.id);
                if (!killer)
                    continue;
                attributions.push({killerId: killer.id, victims: [{id: s.id, n}]});
            }
        } else {
            openAttributionDialog(victimsBySide, chosen => {
                if (!chosen)
                    return; /* отмена: выделение и юниты не тронуты */
                applyManualKill(targets, [{killerId: chosen,
                    victims: fullResult.sides.filter(s => victimsBySide[s.id])
                        .map(s => ({id: s.id, n: victimsBySide[s.id]}))}], skipped);
            });
            return;
        }
        applyManualKill(targets, attributions, skipped);
    }

    /* Применение ручных убийств с уже решённой атрибуцией. */
    function applyManualKill(targets, attributions, skipped) {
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
        const standing = fullResult.sides.filter(s => fullResult.units.some(u => u.sideId === s.id && !u.dead && !u.escaped && !u.wounded));
        if (standing.length <= 1) {
            fullResult.finished = true;
            fullResult.winnerId = standing[0] ? standing[0].id : null;
            fullResult.winnerName = standing[0] ? standing[0].name : 'Ничья';
        }
        /* Одна запись журнала на сторону-убийцу, со своим seq — хронология действий. */
        for (const at of attributions) {
            const killsBy = {};
            for (const v of at.victims)
                killsBy[v.id] = (killsBy[v.id] || 0) + v.n;
            manualLog.push({round: fullResult.completedRounds, seq: ++actionSeq,
                killerId: at.killerId, killsBy});
        }
        selection.clear();
        result = fullResult;
        complete();
        if (!fullResult.finished) {
            let note = ' · убито вручную: ' + targets.length;
            if (attributions.length === 1) {
                const killer = fullResult.sides.find(s => s.id === attributions[0].killerId);
                if (killer)
                    note += ' → «' + killer.name + '»';
            }
            if (skipped)
                note += ' (ещё ' + skipped + ' вне боя — не убиты)';
            $('battle-round-status').textContent += note;
        }
    }

    /* Диалог атрибуции для трёх и более сторон: кому приписать убийства этого нажатия. */
    function openAttributionDialog(victimsBySide, onChoose) {
        const total = Object.values(victimsBySide).reduce((a, b) => a + b, 0);
        const parts = fullResult.sides.filter(s => victimsBySide[s.id])
            .map(s => '«' + s.name + '» — ' + victimsBySide[s.id]).join(', ');
        let dlg = $('attrib-dialog');
        if (!dlg) {
            dlg = document.createElement('dialog');
            dlg.id = 'attrib-dialog';
            document.body.append(dlg);
        }
        dlg.innerHTML = '<h2>Кому приписать убийства</h2>' +
            '<p class="attrib-note">Убито юнитов: ' + total + (parts ? ' (' + parts + ')' : '') + '</p>' +
            '<div class="attrib-list"></div>' +
            '<div class="dialog-actions"><button type="button" class="attrib-cancel">Отмена</button></div>';
        const list = dlg.querySelector('.attrib-list');
        for (const s of fullResult.sides) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'attrib-side-btn';
            const dot = document.createElement('span');
            dot.className = 'attrib-dot';
            dot.style.background = s.color || '#70dae8';
            b.append(dot, document.createTextNode(s.name));
            b.onclick = () => {
                dlg.close();
                onChoose(s.id);
            };
            list.append(b);
        }
        dlg.querySelector('.attrib-cancel').onclick = () => dlg.close();
        dlg.showModal(); /* Esc закрывает диалог — действие отменяется */
    }

    /* ---------- РАСШИРЕНИЕ ТЕРРИТОРИИ ---------- */

    let territory = {sideId: null, sideName: '', color: '', psi: null};

    /* Отладка из консоли: все броски Пси-защиты последней активации. */
    __tactsim.psiRolls = () => {
        const last = fullResult && fullResult.psi && fullResult.psi.last;
        return last ? last.rolls || [] : [];
    };

    function territoryStatus() {
        if (!territory.sideId)
            return '';
        const last = fullResult.psi && fullResult.psi.last;
        let note = 'Расширение территории: ' + territory.sideName + ' · Пси-атака ' + territory.psi;
        if (last && last.failed.length) {
            const names = last.failed
                .map(id => {
                    const s = fullResult.sides.find(x => x.id === id) || {};
                    const c = last.counts[id] || {passed: 0, failed: 0};
                    return s.name + ': ' + c.failed + ' из ' + (c.passed + c.failed);
                })
                .filter(Boolean);
            note += ' · провалили защиту: ' + names.join(', ');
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
        btn.disabled = autoRunning || heroDialogOpen || fullResult.finished;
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
        if (fullResult) {
            ENGINE.applyTerritory(fullResult, null); /* снятие фиксируется в psiEvents журнала */
            for (const ev of fullResult.psiEvents)
                if (ev.seq == null)
                    ev.seq = ++actionSeq;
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
            for (const ev of fullResult.psiEvents)
                if (ev.seq == null)
                    ev.seq = ++actionSeq; /* штампуем и попутное «отключено» при смене стороны */
            const s = fullResult.sides.find(x => x.id === $('territory-side').value) || {};
            territory.sideId = s.id;
            territory.sideName = s.name || '';
            territory.color = s.color || '';
            territory.psi = psi;
            $('territory-result').textContent = res.failed.length
                ? res.failed.map(id => {
                    const s = fullResult.sides.find(x => x.id === id) || {};
                    const c = res.counts[id] || {passed: 0, failed: 0};
                    return s.name + ': провалили ' + c.failed + ' из ' + (c.passed + c.failed);
                  }).join('; ') + ' — −5 провалившим.'
                : 'Пси-защиту никто не провалил: все юниты устояли.';
            $('territory-dialog').close();
            complete();
        } catch (e) {
            $('territory-error').textContent = e.message;
        }
    };

    /* ---------- ПРОИГРЫВАНИЕ ---------- */

    /* Текстовый журнал: те же данные, что рисует renderLog, но строками.
       Используется кнопкой «Скачать журнал». */
    /* Текст события способности героя — общий для журнала на экране и в файле. */
    function abilityNote(ab) {
        const who = '«' + ab.typeName + '» (' + ab.armyName + (ab.sideName ? ' · ' + ab.sideName : '') + ')';
        if (ab.ability === 'hero')
            return who + ' применил способность «Герой» — отбито атак в раунде: ' + ab.repelled;
        if (ab.ability === 'barrier')
            return who + ' применил способность «Барьер» — отбито атак в раунде: ' + ab.repelled;
        return who + ' применил способность «Герой щита» — защита усилена до порога ' + ab.shieldValue +
            (ab.repelled ? ' — атака отбита' : ' — атака пробила' + (ab.crit ? ' (крит)' : ''));
    }

    function buildLogText() {
        const lines = [];
        lines.push('ТАКТИЧЕСКИЙ СИМУЛЯТОР — ЖУРНАЛ РАУНДОВ');
        lines.push('Дата: ' + new Date().toLocaleString('ru-RU'));
        lines.push('Зерно генератора: ' + fullResult.seed);
        lines.push('Подтверждаемые криты: ' + (fullResult.rules.critsEnabled ? 'включены' : 'выключены'));
        for (const s of fullResult.sides)
            lines.push('  ' + s.name + ' — солдат в бою: ' + fullResult.units.filter(u => u.sideId === s.id).length);
        lines.push('');
        const evByRound = {};
        for (const ev of (fullResult.psiEvents || []))
            if (ev.round <= result.completedRounds)
                (evByRound[ev.round] = evByRound[ev.round] || []).push(ev);
        const abByRound = {};
        for (const ev of (fullResult.abilityEvents || []))
            if (ev.round <= result.completedRounds)
                (abByRound[ev.round] = abByRound[ev.round] || []).push(ev);
        let any = false;
        for (let r = 0; r <= result.completedRounds; r++) {
            const evs = evByRound[r] || [];
            const entry = r >= 1 ? fullResult.log[r - 1] : null;
            const manuals = manualLog.filter(e => e.round === r);
            const abs = abByRound[r] || [];
            if (!evs.length && !entry && !manuals.length && !abs.length)
                continue;
            any = true;
            lines.push('РАУНД ' + r);
            if (entry) {
                for (const s of fullResult.sides) {
                    const hits = entry.hitsBy ? (entry.hitsBy[s.id] || 0) : entry.hits;
                    const kills = entry.killsBy ? (entry.killsBy[s.id] || 0) : 0;
                    lines.push('  ' + s.name + ' — попаданий ' + hits + ' — убито противников ' + kills);
                }
            }
            const items = [];
            for (const ev of evs)
                items.push({seq: ev.seq == null ? 0 : ev.seq, kind: 'psi', ev});
            for (const mn of manuals)
                items.push({seq: mn.seq == null ? 0 : mn.seq, kind: 'manual', manual: mn});
            for (const ab of abs)
                items.push({seq: ab.seq == null ? 0 : ab.seq, kind: 'ability', ab});
            items.sort((a, b) => a.seq - b.seq);
            for (const it of items) {
                if (it.kind === 'ability')
                    lines.push('  Раунд ' + r + ': ' + abilityNote(it.ab));
                else if (it.kind === 'psi') {
                    const ev = it.ev;
                    if (ev.kind === 'activate') {
                        const parts = [];
                        for (const s of fullResult.sides) {
                            const c = ev.counts && ev.counts[s.id];
                            if (c && c.failed)
                                parts.push(s.name + ' — ' + c.failed + ' из ' + (c.passed + c.failed));
                        }
                        lines.push('  «' + ev.sideName + '» — Расширение территории активировано · Пси-атака ' + ev.psi +
                            (parts.length ? ' · провалили Пси-защиту: ' + parts.join('; ') + ' — −5 провалившим' : ' · Пси-защиту никто не провалил'));
                    } else
                        lines.push('  «' + (ev.sideName || '—') + '» — Расширение территории отключено: бонус и дебафы сняты');
                } else {
                    const killer = fullResult.sides.find(x => x.id === it.manual.killerId);
                    const victims = fullResult.sides.filter(s => it.manual.killsBy[s.id])
                        .map(s => '«' + s.name + '» — ' + it.manual.killsBy[s.id]).join(', ');
                    lines.push('  убито вручную (' + victims + ') — приписано «' + (killer ? killer.name : '—') + '»');
                }
            }
            /* Спас-броски от смерти раунда — из снапшота */
            const snapR = r >= 1 ? fullResult.snapshots[r] : null;
            if (snapR) {
                const sideName = id => {
                    const s = fullResult.sides.find(x => x.id === id);
                    return s ? s.name : '—';
                };
                for (const sv of (snapR.rolls || [])) {
                    if (!sv || !sv.save)
                        continue;
                    const t = fullResult.units[sv.u];
                    if (!t)
                        continue;
                    lines.push('  Раунд ' + r + ': ' + sideName(t.sideId) + ' — «' + t.typeName +
                        '» — совершил спас бросок от смерти: ' + sv.roll + ' — ' + (sv.ok ? 'выжил' : 'погиб'));
                }
            }
            lines.push('');
        }
        if (!any)
            lines.push('Событий пока нет.');
        lines.push('=== ИТОГИ СРАЖЕНИЯ ===');
        lines.push(result.winnerId
            ? 'Победитель: ' + result.winnerName + ' — противники уничтожены или бежали.'
            : 'Победитель не определён — поле не удержано.');
        const initialHp = fullResult.snapshots.length ? fullResult.snapshots[0].hp : null;
        const manualByKiller = {};
        let manualTotal = 0;
        for (const e of manualLog) {
            let sub = 0;
            for (const n of Object.values(e.killsBy))
                sub += n;
            manualByKiller[e.killerId] = (manualByKiller[e.killerId] || 0) + sub;
            manualTotal += sub;
        }
        for (const s of fullResult.sides) {
            const kills = fullResult.log.reduce((n, e) => n + ((e.killsBy && e.killsBy[s.id]) || 0), 0);
            let dead = 0, escaped = 0, wounded = 0, bw = 0;
            for (let i = 0; i < fullResult.units.length; i++) {
                const u = fullResult.units[i];
                if (u.sideId !== s.id)
                    continue;
                if (u.dead) {
                    dead++;
                    continue;
                }
                if (u.wounded) {
                    bw++;
                    continue;
                }
                if (u.escaped)
                    escaped++;
                const init = initialHp ? initialHp[i] : u.hp;
                if (u.hp < init)
                    wounded++;
            }
            const survivors = fullResult.units.filter(u => u.sideId === s.id && !u.dead).length;
            const manualKills = manualByKiller[s.id] || 0;
            lines.push('  ' + s.name + ': убито противников ' + (kills + manualKills) +
                (manualKills ? ' (в том числе вручную: ' + manualKills + ')' : '') +
                ' · потеряно: ' + dead);
            lines.push('  Выживших: ' + survivors + ' · из них ранено: ' + wounded +
                ' · тяжело ранено: ' + bw +
                (escaped ? ' · сбежало: ' + escaped : ''));
            const hs = heroStatusLines(s);
            if (hs.length) {
                lines.push('  Герои:');
                for (const h of hs)
                    lines.push('    ' + h);
            }
        }
        if (manualTotal)
            lines.push('Убито вручную: ' + manualTotal + ' — приписано сторонам-убийцам и включено в счёт убийств.');
        return lines.join('\r\n');
    }

    /* Скачивание журнала: Blob + временная ссылка, BOM для читаемости в Блокноте. */
    function downloadLog() {
        if (!fullResult || !result)
            return;
        const blob = new Blob(['\uFEFF' + buildLogText()], {type: 'text/plain;charset=utf-8'});
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const d = new Date();
        const pad = n => String(n).padStart(2, '0');
        a.download = 'журнал_раундов_' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
            '_' + pad(d.getHours()) + '-' + pad(d.getMinutes()) + '.txt';
        a.href = url;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /* Строки «Журнала боя»: все броски атак/защит и спас-броски просматриваемого раунда. */
    function rollLines(view, round) {
        const sideName = id => {
            const s = fullResult.sides.find(x => x.id === id);
            return s ? s.name : '—';
        };
        const lines = [];
        for (const r of (view.lastRolls || [])) {
            if (r && r.save) {
                const t = view.units[r.u];
                if (!t)
                    continue;
                lines.push({save: true, text: 'Раунд ' + round + ': ' + sideName(t.sideId) + ' — «' + t.typeName +
                    '» — совершил спас бросок от смерти: ' + r.roll + ' — ' + (r.ok ? 'выжил' : 'погиб')});
            } else {
                const u = view.units[r.u], t = view.units[r.t];
                if (!u || !t)
                    continue;
                lines.push({save: false, text: 'Раунд ' + round + ': ' + sideName(u.sideId) + ' — «' + u.typeName +
                    '» — совершил атаку против: «' + t.typeName + '» — Атака: ' + r.a + ' Защита: ' + r.d});
            }
        }
        return lines;
    }

    function renderLog() {
        const board = $('battle-scoreboard');
        board.replaceChildren(...result.scores.map(s => node('div', s.name + ' · ' + s.alive + ' солдат на поле · HP ' + s.hp + (s.wounded ? ' · тяжело ранено ' + s.wounded : '') + (s.escaped ? ' · сбежало ' + s.escaped : ''), 'score-line')));
        const log = $('battle-log');
        /* Журнал пересобирается заново на каждом обновлении — запоминаем, был ли он раскрыт. */
        const wasOpen = !!log.querySelector('details') && log.querySelector('details').open;
        log.replaceChildren();
        const tail = node('details');
        tail.open = wasOpen;
        tail.append(node('summary', 'Журнал раундов'));
        const body = node('div', null, 'log-scroll');
        /* События Расширения территории и ручные убийства идут по номеру раунда,
           на котором применены (активация до первого раунда видна сразу — раунд 0);
           внутри блока сортируются по seq — в порядке действий пользователя. */
        const evByRound = {};
        for (const ev of (fullResult.psiEvents || []))
            if (ev.round <= result.completedRounds)
                (evByRound[ev.round] = evByRound[ev.round] || []).push(ev);
        const abByRound = {};
        for (const ev of (fullResult.abilityEvents || []))
            if (ev.round <= result.completedRounds)
                (abByRound[ev.round] = abByRound[ev.round] || []).push(ev);
        for (let r = 0; r <= result.completedRounds; r++) {
            const evs = evByRound[r] || [];
            const entry = r >= 1 ? fullResult.log[r - 1] : null;
            const manuals = manualLog.filter(e => e.round === r);
            const abs = abByRound[r] || [];
            if (!evs.length && !entry && !manuals.length && !abs.length)
                continue;
            const wrap = node('div', null, 'log-round');
            wrap.dataset.round = r;
            /* Порядок блока = хронология: сначала бой раунда, потом действия пользователя
               (пси-события и ручные убийства) в порядке их совершения. */
            if (entry) {
                for (const s of fullResult.sides) {
                    const hits = entry.hitsBy ? (entry.hitsBy[s.id] || 0) : entry.hits;
                    const kills = entry.killsBy ? (entry.killsBy[s.id] || 0) : 0;
                    wrap.append(node('p', 'Раунд ' + r + ': ' + s.name + ' — попаданий ' + hits + ' — убито противников ' + kills));
                }
            }
            const items = [];
            for (const ev of evs)
                items.push({seq: ev.seq == null ? 0 : ev.seq, kind: 'psi', ev});
            for (const mn of manuals)
                items.push({seq: mn.seq == null ? 0 : mn.seq, kind: 'manual', manual: mn});
            for (const ab of abs)
                items.push({seq: ab.seq == null ? 0 : ab.seq, kind: 'ability', ab});
            items.sort((a, b) => a.seq - b.seq);
            for (const it of items) {
                if (it.kind === 'ability')
                    wrap.append(node('p', 'Раунд ' + r + ': ' + abilityNote(it.ab), 'log-hero'));
                else if (it.kind === 'psi') {
                    const ev = it.ev;
                    if (ev.kind === 'activate') {
                        const parts = [];
                        for (const s of fullResult.sides) {
                            const c = ev.counts && ev.counts[s.id];
                            if (c && c.failed)
                                parts.push(s.name + ' — ' + c.failed + ' из ' + (c.passed + c.failed));
                        }
                        wrap.append(node('p', 'Раунд ' + r + ': «' + ev.sideName + '» — Расширение территории активировано · Пси-атака ' + ev.psi +
                            (parts.length ? ' · провалили Пси-защиту: ' + parts.join('; ') + ' — −5 провалившим' : ' · Пси-защиту никто не провалил'),
                            'log-psi'));
                    } else
                        wrap.append(node('p', 'Раунд ' + r + ': «' + (ev.sideName || '—') + '» — Расширение территории отключено: бонус и дебафы сняты', 'log-psi log-psi-off'));
                } else {
                    const killer = fullResult.sides.find(x => x.id === it.manual.killerId);
                    const victims = fullResult.sides.filter(s => it.manual.killsBy[s.id])
                        .map(s => '«' + s.name + '» — ' + it.manual.killsBy[s.id]).join(', ');
                    wrap.append(node('p', 'Раунд ' + r + ': убито вручную (' + victims +
                        ') — приписано «' + (killer ? killer.name : '—') + '»', 'log-manual'));
                }
            }
            body.append(wrap);
        }
        if (result.finished)
            body.append(summaryBlock());
        tail.append(body);
        log.append(tail);
        /* «Журнал боя»: все броски атак/защит и спас-броски текущего раунда */
        const rollBlock = node('details');
        rollBlock.open = rollsOpen;
        rollBlock.addEventListener('toggle', () => { rollsOpen = rollBlock.open; });
        rollBlock.append(node('summary', 'Журнал боя'));
        const rbody = node('div', null, 'log-scroll');
        const rls = rollLines(result, result.completedRounds);
        if (rls.length)
            for (const l of rls)
                rbody.append(node('p', l.text, l.save ? 'log-roll log-save' : 'log-roll'));
        else
            rbody.append(node('p', 'В этом раунде атак не было', 'log-roll'));
        rollBlock.append(rbody);
        log.append(rollBlock);
        const viewed = body.querySelector('[data-round="' + result.completedRounds + '"]');
        if (viewed)
            viewed.scrollIntoView({block: 'nearest'});
    }

    /* Статус каждого героического юнита стороны на конец боя:
       жив/погиб/сбежал/тяжело ранен, остаток HP. */
    function heroStatusLines(s) {
        const out = [];
        for (const u of fullResult.units) {
            if (u.sideId !== s.id || !u.hero)
                continue;
            const name = '★ ' + u.typeName + ' [' + (ENGINE.HERO_ICONS[u.icon] || 'Звезда') + ']';
            if (u.dead) {
                out.push(name + ' — погиб');
                continue;
            }
            if (u.wounded) {
                out.push(name + ' — тяжело ранен (выбыл из боя)');
                continue;
            }
            const hp = 'HP ' + u.hp + '/' + u.hpMax;
            if (u.escaped) {
                out.push(name + ' — сбежал, ' + hp);
                continue;
            }
            if (u.hasAbilities === false) {
                out.push(name + ' — жив, ' + hp + ' · без способностей');
                continue;
            }
            out.push(name + ' — жив, ' + hp);
        }
        return out;
    }

    function summaryBlock() {
        const wrap = node('div', null, 'log-final');
        wrap.append(node('p', '⚔ ИТОГИ СРАЖЕНИЯ', 'lf-title'));
        wrap.append(node('p', result.winnerId
            ? 'Победитель: ' + result.winnerName + ' — противники уничтожены или бежали.'
            : 'Победитель не определён — поле не удержано.', 'lf-winner'));
        const initialHp = fullResult.snapshots.length ? fullResult.snapshots[0].hp : null;
        const manualByKiller = {};
        let manualTotal = 0;
        for (const e of manualLog) {
            let sub = 0;
            for (const n of Object.values(e.killsBy))
                sub += n;
            manualByKiller[e.killerId] = (manualByKiller[e.killerId] || 0) + sub;
            manualTotal += sub;
        }
        for (const s of fullResult.sides) {
            const kills = fullResult.log.reduce((n, e) => n + ((e.killsBy && e.killsBy[s.id]) || 0), 0);
            let dead = 0, escaped = 0, wounded = 0, bw = 0;
            for (let i = 0; i < fullResult.units.length; i++) {
                const u = fullResult.units[i];
                if (u.sideId !== s.id)
                    continue;
                if (u.dead) {
                    dead++;
                    continue;
                }
                if (u.wounded) {
                    bw++;
                    continue;
                }
                if (u.escaped)
                    escaped++;
                /* ранен: жив и текущее HP ниже начального из снапшота раунда 0
                   (считаются и сбежавшие — они тоже среди выживших) */
                const init = initialHp ? initialHp[i] : u.hp;
                if (u.hp < init)
                    wounded++;
            }
            const survivors = fullResult.units.filter(u => u.sideId === s.id && !u.dead).length;
            const row = node('div', null, 'lf-side');
            row.style.setProperty('--side-color', s.color || '#70dae8');
            row.append(node('p', s.name, 'lf-name'));
            const manualKills = manualByKiller[s.id] || 0;
            row.append(node('p', 'Убито противников: ' + (kills + manualKills) +
                (manualKills ? ' (в том числе вручную: ' + manualKills + ')' : '') +
                ' · потеряно: ' + dead, 'lf-line'));
            row.append(node('p', 'Выживших: ' + survivors + ' · из них ранено: ' + wounded + ' · тяжело ранено: ' + bw, 'lf-line'));
            const hs = heroStatusLines(s);
            if (hs.length) {
                row.append(node('p', 'Герои:', 'lf-line'));
                for (const h of hs)
                    row.append(node('p', h, 'lf-line'));
            }
            wrap.append(row);
        }
        if (manualTotal)
            wrap.append(node('p', 'Убито вручную: ' + manualTotal + ' — приписано сторонам-убийцам и включено в счёт убийств.', 'lf-manual'));
        if (fullResult.finished) {
            const dl = node('button', 'Скачать журнал', 'ghost-btn log-download');
            dl.type = 'button';
            dl.onclick = downloadLog;
            wrap.append(dl);
        }
        return wrap;
    }

    /* Досрочное завершение: победитель — сторона с наибольшим числом живых на поле */
    function endBattle() {
        if (!fullResult || autoRunning || fullResult.finished)
            return;
        const standingCount = s => fullResult.units.filter(u => u.sideId === s.id && !u.dead && !u.escaped && !u.wounded).length;
        const sorted = [...fullResult.sides].sort((a, b) => standingCount(b) - standingCount(a));
        const winner = sorted.length && standingCount(sorted[0]) > standingCount(sorted[1] || sorted[0]) ? sorted[0] : null;
        fullResult.finished = true;
        fullResult.winnerId = winner ? winner.id : null;
        fullResult.winnerName = winner ? winner.name : 'Ничья';
        result = fullResult;
        complete();
    }

    function syncControls() {
        const busy = autoRunning || heroDialogOpen;
        $('round-prev').disabled = result.completedRounds === 0 || busy;
        $('round-next').disabled = busy || result.completedRounds >= fullResult.completedRounds;
        $('round-extend').disabled = busy || fullResult.finished;
        $('battle-full').disabled = busy || fullResult.finished;
        $('battle-full').textContent = autoRunning ? 'Остановить расчёт' : 'Симулировать полное сражение';
        $('battle-end').disabled = busy || fullResult.finished;
        $('battle-kill').disabled = busy || fullResult.finished || !selection.size;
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
        /* Длительность растёт с числом выстрелов и делится на скорость из бегунка */
        animState = {start: performance.now(), duration: animDuration(), active: true};
        function tick(now) {
            const p = animState.duration ? Math.min(1, (now - animState.start) / animState.duration) : 1;
            draw(result.completedRounds, p);
            if (p < 1)
                frame = requestAnimationFrame(tick);
            else {
                animState.active = false;
                complete();
            }
        }
        frame = requestAnimationFrame(tick);
    }

    /* Проигрывание раунда с паузами: на каждом попадании по герою раунд замирает,
       игрок выбирает вариант в диалоге, затем бой продолжается до конца раунда. */
    function advanceRound(animate = true) {
        if (fullResult.finished || autoRunning || heroSession)
            return;
        heroSession = ENGINE.createRound(fullResult);
        if (!heroSession) {
            complete();
            return;
        }
        pumpHeroRound(animate);
    }

    function pumpHeroRound(animate) {
        for (;;) {
            const step = heroSession.next();
            if (step.type === 'done') {
                const session = heroSession;
                heroSession = null;
                session.commit();
                result = fullResult;
                if (animate)
                    animateLatest();
                else
                    complete();
                return;
            }
            showHeroHitDialog(step.event, choice => {
                if (!heroSession)
                    return;
                const ev = heroSession.decide(choice);
                if (ev)
                    ev.seq = ++actionSeq;
                pumpHeroRound(animate);
            });
            return;
        }
    }

    /* Появляется на каждом попадании по героическому юниту (пока активен «Герой»
       или «Барьер», дальнейшие атаки раунда по нему отбиваются без диалога).
       Решения: 'skip' — принять атаку как есть; 'hero' — отбить все атаки раунда
       (1 раз за бой); 'barrier' — то же, отдельный лимит 1 раз за бой; 'shield' —
       бросок защиты заменяется верхним порогом с учётом Расширения территории
       (2 раза за бой); крит пробивает любую защиту — спасают только «Герой»/«Барьер». */
    function showHeroHitDialog(ev, onDecide) {
        let dlg = $('hero-hit-dialog');
        if (!dlg) {
            dlg = document.createElement('dialog');
            dlg.id = 'hero-hit-dialog';
            document.body.append(dlg);
            dlg.addEventListener('cancel', e => { /* Esc — атака принимается как есть */
                e.preventDefault();
                closeAs('skip');
            });
        }
        function closeAs(choice) {
            if (!dlg.open)
                return;
            dlg.close();
            heroDialogOpen = false;
            syncControls();
            onDecide(choice);
        }
        const leftHero = ENGINE.HERO_LIMITS.hero - (ev.heroUses || 0);
        const leftBarrier = ENGINE.HERO_LIMITS.barrier - (ev.barrierUses || 0);
        const leftShield = ENGINE.HERO_LIMITS.shield - (ev.shieldUses || 0);
        dlg.innerHTML = '<h2>По юниту попали!</h2>' +
            '<p class="hero-hit-note">Героический юнит «' + ev.typeName + '» · армия «' + ev.armyName + '»' +
            (ev.sideName ? ' · сторона «' + ev.sideName + '»' : '') + '</p>' +
            '<div class="hero-hit-stats">' +
            '<p>Текущее HP: <strong>' + Math.max(0, ev.hp) + ' / ' + ev.maxHp + '</strong></p>' +
            '<p>' + (ev.shieldMax > 0 ?
                'Щит: <strong>' + Math.max(0, ev.shield) + ' / ' + ev.shieldMax + '</strong>' +
                (ev.shield <= 0 ? ' <em>(разрушен)</em>' : '') :
                'Щит: нет') + '</p>' +
            '<p>Бросок атаки ' + ev.attackRoll + ' против защиты ' + ev.defenseRoll +
            (ev.crit ? ' · <span class="hero-hit-crit">подтверждённый крит — пробивает любую защиту, кроме «Героя» и «Барьера»</span>' : '') + '</p>' +
            '</div>' +
            '<div class="hero-hit-actions">' +
            '<button type="button" class="ghost-btn hero-skip">Пропустить — принять атаку как есть</button>' +
            '<button type="button" class="primary-btn hero-use"' + (leftHero > 0 ? '' : ' disabled') + '>' +
            'Герой — отбить все атаки в этом раунде<small>' +
            (leftHero > 0 ? 'осталось: ' + leftHero + ' из ' + ENGINE.HERO_LIMITS.hero + ' за бой'
                : 'лимит исчерпан (' + ENGINE.HERO_LIMITS.hero + ' за бой)') + '</small></button>' +
            '<button type="button" class="primary-btn hero-barrier"' + (leftBarrier > 0 ? '' : ' disabled') + '>' +
            'Барьер — отбить все атаки в этом раунде<small>' +
            (leftBarrier > 0 ? 'осталось: ' + leftBarrier + ' из ' + ENGINE.HERO_LIMITS.barrier + ' за бой'
                : 'лимит исчерпан (' + ENGINE.HERO_LIMITS.barrier + ' за бой)') + '</small></button>' +
            '<button type="button" class="primary-btn hero-shield"' + (leftShield > 0 ? '' : ' disabled') + '>' +
            'Герой щита — защита = верхний порог ' + ev.defenseMax + '<small>' +
            (leftShield > 0 ? 'осталось: ' + leftShield + ' из ' + ENGINE.HERO_LIMITS.shield + ' за бой · учитывает Расширение территории'
                : 'лимит исчерпан (' + ENGINE.HERO_LIMITS.shield + ' за бой)') + '</small></button>' +
            '</div>';
        dlg.querySelector('.hero-skip').onclick = () => closeAs('skip');
        dlg.querySelector('.hero-use').onclick = () => closeAs('hero');
        dlg.querySelector('.hero-barrier').onclick = () => closeAs('barrier');
        dlg.querySelector('.hero-shield').onclick = () => closeAs('shield');
        heroDialogOpen = true;
        syncControls();
        dlg.showModal();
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

    /* Бегунок скорости анимации: живое применение без скачка прогресса */
    const speedInput = $('anim-speed');
    const speedLabel = $('anim-speed-value');
    if (speedInput) {
        speedInput.value = String(animSpeed);
        speedLabel.textContent = '×' + animSpeed;
        speedInput.addEventListener('input', () => {
            animSpeed = parseFloat(speedInput.value) || 1;
            speedLabel.textContent = '×' + animSpeed;
            try {
                localStorage.setItem('tactsim-anim-speed', String(animSpeed));
            } catch (e) {}
            /* перезапуск без скачка: текущий прогресс сохраняется, меняется только темп */
            if (animState && animState.active && animState.duration) {
                const now = performance.now();
                const p = Math.min(1, (now - animState.start) / animState.duration);
                const nd = animDuration();
                animState.start = now - p * nd;
                animState.duration = nd;
            }
        });
    }

    $('round-prev').onclick = () => selectRound(Math.max(0, result.completedRounds - 1));
    $('round-next').onclick = () => selectRound(Math.min(fullResult.completedRounds, result.completedRounds + 1));
    $('round-extend').onclick = () => advanceRound(true);
    $('battle-full').onclick = fullBattle;
    $('battle-kill').onclick = killSelected;
    $('battle-end').onclick = endBattle;
    $('battle-again').onclick = () => {
        autoRunning = false;
        cancelAnimationFrame(frame);
        selection.clear();
        territory = {sideId: null, sideName: '', color: '', psi: null};
        $('battle-playback').hidden = true;
        $('battle-setup').hidden = false;
        $('battle-error').textContent = '';
        setArmiesLocked(false);
    };

    /* Закрытие диалогов по клику по фону. Клик по подложке попадает на сам элемент dialog.
       Мазок через границу окна (mousedown на фоне, mouseup внутри или наоборот) даёт click
       на dialog с координатами ВНУТРИ окна, поэтому точка клика сверяется с прямоугольником. */
    /* ---------- СТАРТ ---------- */
    initSides();
    renderArmies();
    renderSides();
})();
