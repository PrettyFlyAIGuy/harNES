#!/usr/bin/env node
// Launch the BUILT app against a saved board and check what actually happened.
// This is the net under src/main, which unit tests cannot reach. Run `npm run
// build` first. HOME is a throwaway folder and the window stays hidden, so this
// cannot touch a real board or get in the way of work.
//
//   node scripts/smoke.mjs --board duos
//   node scripts/smoke.mjs --board duos --app ../harNES-spike --expect removed
//
// --expect feature  Summons is installed (the default)
// --expect removed  the build has no Summons; its saved data must still survive
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildBoard, uuid } from '../test/fixtures/boards.mjs'

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : fallback
}
const boardName = arg('board', 'plain')
const app = path.resolve(arg('app', '.'))
const expectation = arg('expect', 'feature')
const verbose = process.argv.includes('--verbose')

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-smoke-')))
const board = buildBoard(boardName, home)
// Open a layout another build saved, to prove a board survives the round trip.
const from = arg('layout', null)
if (from) {
  const text = fs.readFileSync(from, 'utf8').replace(/[^"]*\/work(?=[/"])/g, `${home}/work`)
  fs.writeFileSync(path.join(home, '.harnes', 'layout.json'), text)
}
const keepLayout = arg('keep-layout', null)
// How many cards a closed group is hiding on the board this run opens.
const opened = JSON.parse(fs.readFileSync(path.join(home, '.harnes', 'layout.json'), 'utf8'))
const hiddenCards = (opened.features?.collections?.collections ?? [])
  .filter((c) => c.collapsed)
  .flatMap((c) => c.paneIds)
  .filter((id) => !opened.panes.find((p) => p.id === id)?.railPinned).length
// The board this run opens: one a run before saved has the pane that run opened too.
const wanted = from ? opened.panes.length : board.panes.length

/** Runs in the renderer once the board is up. Its result comes back on stderr. */
const probe = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let snap = await window.harnes.getSnapshot();
  for (let i = 0; i < 60 && snap.sessions.length < ${wanted}; i++) { await sleep(250); snap = await window.harnes.getSnapshot(); }
  await sleep(2500);
  snap = await window.harnes.getSnapshot();
  const restored = snap.sessions.map((s) => ({ id: s.id, standby: !!s.standby, agentId: s.agentId }));
  // Open every pane, as you would, so anything parked really launches.
  for (const s of restored) { await window.harnes.setActive(s.id); await sleep(250); }
  await sleep(800);
  // CLAUDE COMMAND with a harmless flag of its own (and one harNES sets itself): the new pane's argv says what ran.
  await window.harnes.setSetting('claudeStart', 'claude --verbose --session-id not-this-one');
  await sleep(200);
  const created = await window.harnes.createSession({ cwd: ${JSON.stringify(path.join(home, 'work'))} }).catch((e) => 'ERR ' + e);
  await sleep(1500);
  // What the rail was built to show, on every board: your name for a pane, the review chip.
  await window.harnes.setLabel(restored[0].id, 'smoke label');
  await sleep(300);
  const sections = document.querySelectorAll('.rail-section').length;
  const headers = [...document.querySelectorAll('.cg-toggle')].map((b) => b.textContent);
  const viewAtRest = document.querySelector('.rail-view')?.textContent ?? null;
  // NO AGE AND NO WAITING TIME ON A CARD (2026-12-21). Everything on it is read but the pane's
  // name and the agent's own last line, which may hold a time of their own.
  const ages = [...document.querySelectorAll('.pcard')].flatMap((card) => {
    const c = card.cloneNode(true);
    c.querySelectorAll('.pcard-title, .pcard-name, .pcard-peek').forEach((e) => e.remove());
    const words = [];
    const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) words.push(walk.currentNode.textContent.trim());
    const t = words.filter(Boolean).join(' ');
    return /\\b(WAITING|WAITED|AGO)\\b|\\b\\d+:\\d\\d\\b|\\b\\d+ ?(s|sec|m|min|h|hr|hours?|d|days?)\\b/i.test(t) ? [t] : [];
  });
  const labelled = document.body.textContent.includes('smoke label');
  const cardsBefore = document.querySelectorAll('.pcard').length;
  // THE CARD'S CORNER, measured: the star at the title row's right end inside
  // the frame and padding, a feature's control 4px to its left, both 18px, no
  // overlap. Laid out whether shown or not, so no hover is needed.
  const corner = { seats: 0, both: 0, starOnly: 0, errors: [] };
  for (const seat of document.querySelectorAll('.rail .seat')) {
    const card = seat.querySelector(':scope > .pcard')?.getBoundingClientRect();
    const items = [...seat.querySelectorAll(':scope > .pcard-corner > *')];
    if (!card || items.length === 0) continue;
    corner.seats++;
    const star = items.at(-1), r = star.getBoundingClientRect();
    const bad = (why) => corner.errors.push((seat.querySelector('.pcard-title')?.textContent ?? '?') + ': ' + why);
    if (!star.classList.contains('pcard-fav')) bad('star is not outermost');
    if (Math.round(card.right - r.right) !== 10 || Math.round(r.top - card.top) !== 11) bad('star at ' + (card.right - r.right) + '/' + (r.top - card.top));
    if (Math.round(r.width) !== 18 || Math.round(r.height) !== 18) bad('star ' + r.width + 'x' + r.height);
    if (items.length === 1) { corner.starOnly++; continue; }
    corner.both++;
    const p = items.at(-2).getBoundingClientRect();
    if (Math.round(p.width) !== 18 || Math.round(p.height) !== 18) bad('picker ' + p.width + 'x' + p.height);
    if (Math.round(r.left - p.right) !== 4) bad('gap ' + (r.left - p.right));
    if (Math.round(p.top) !== Math.round(r.top)) bad('picker top ' + (p.top - r.top));
  }
  // THE COLUMNS, measured: FIND and the stage frame start on one line, and the
  // quest log's first panel sits one gap under its scope row (2026-12-18); cards, FIND, group bars and the dock share both
  // edges (a scrollbar takes no card width); the two column gaps are equal;
  // every shortcut hint is one size.
  const edge = (e) => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top) } };
  const find = document.querySelector('.rail .rail-find');
  const stageBox = document.querySelector('.stage-col > :not(.rail-head-spacer)');
  let firstQuest = document.querySelector('.quests > .rail-head')?.nextElementSibling ?? null;
  while (firstQuest && (firstQuest.getBoundingClientRect().height === 0 || !firstQuest.classList.contains('qgroup'))) firstQuest = firstQuest.nextElementSibling;
  const railBoxes = [find, ...document.querySelectorAll('.rail .pcard, .rail .rail-section, .rail .cg-selbar, .rail .rail-dock')].filter(Boolean).map(edge);
  const questBoxes = [...document.querySelectorAll('.quests > .rail-head, .quests > .qgroup')].map(edge);
  // THE QUEST LOG'S FIRST BOX, whatever it is (a summon card or a pane's
  // panel): its whole frame shows at scrollTop 0. The head is sticky and
  // opaque, so a box that starts under it loses its top edge; hit-test the
  // middle of the top border to prove it is the box that paints there. (On a
  // board with no quests the first thing is a line of text, with no border:
  // the same test then proves the head is not over it.)
  const quests = document.querySelector('.quests');
  const qHead = quests?.querySelector(':scope > .rail-head') ?? null;
  let qFirst = qHead?.nextElementSibling ?? null;
  while (qFirst && qFirst.getBoundingClientRect().height === 0) qFirst = qFirst.nextElementSibling;
  let questFrame = null;
  if (quests && qHead && qFirst) {
    quests.scrollTop = 0;
    const b = qFirst.getBoundingClientRect(), bw = parseFloat(getComputedStyle(qFirst).borderTopWidth) || 0;
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + bw / 2);
    questFrame = { top: Math.round(b.top), scroller: Math.round(quests.getBoundingClientRect().top), head: Math.round(qHead.getBoundingClientRect().bottom),
      border: bw, painted: !!hit && (hit === qFirst || qFirst.contains(hit)), hit: hit ? hit.className : null };
  }
  // ONE GAP UNDER A HEAD: a head's controls to the row or box under it equals
  // FIND to the first thing in the party list (docs/DESIGN-SYSTEM.md §8.2). The
  // quest log's scope is a row of its head: the controls to it, and it to the
  // first panel, are that same gap.
  const ctlBottom = (head) => head ? Math.max(...[...head.children].filter((c) => !c.matches('.rail-find, .rail-scope'))
    .flatMap((c) => c.matches('.rail-head-extra') ? [...c.children] : [c]).map((k) => k.getBoundingClientRect().bottom)) : null;
  const qScope = qHead?.querySelector(':scope > .rail-scope') ?? null;
  // From its top: a list longer than the rail is scrolled to the active card.
  const partyList = document.querySelector('.rail .rail-list');
  if (partyList) partyList.scrollTop = 0;
  let firstInList = partyList?.firstElementChild ?? null;
  while (firstInList && firstInList.getBoundingClientRect().height === 0) firstInList = firstInList.nextElementSibling;
  const underHead = {
    party: find ? Math.round(find.getBoundingClientRect().top - ctlBottom(document.querySelector('.rail > .rail-head'))) : null,
    quest: qScope ? Math.round(qScope.getBoundingClientRect().top - ctlBottom(qHead)) : null,
    scopeToFirst: qScope && qFirst ? Math.round(qFirst.getBoundingClientRect().top - qScope.getBoundingClientRect().bottom) : null,
    findToList: find && firstInList ? Math.round(firstInList.getBoundingClientRect().top - find.getBoundingClientRect().bottom) : null,
  };
  const columns = {
    questFrame, underHead,
    tops: { find: find && edge(find).t, stage: stageBox && edge(stageBox).t, quest: firstQuest && edge(firstQuest).t, questFirst: qFirst && edge(qFirst).t },
    railL: [...new Set(railBoxes.map((b) => b.l))], railR: [...new Set(railBoxes.map((b) => b.r))],
    questL: [...new Set(questBoxes.map((b) => b.l))], questR: [...new Set(questBoxes.map((b) => b.r))],
    gaps: stageBox && find ? [edge(stageBox).l - Math.max(...railBoxes.map((b) => b.r)), (questBoxes.length ? Math.min(...questBoxes.map((b) => b.l)) : NaN) - edge(stageBox).r] : null,
    hints: [...new Set([...document.querySelectorAll('.hk, .zk')].map((e) => getComputedStyle(e).fontSize))],
  };
  // Filed by hand, so the save below has to carry it.
  if (window.harnes.collectionsAssign) { await window.harnes.collectionsAssign(restored[4]?.id ?? restored[0].id, 'open'); await sleep(300); }
  // Real DOM events, the way the mouse sends them: a window that is hidden still handles them.
  let ui = null;
  if (document.querySelector('.rail-section')) {
    const groups = () => [...document.querySelectorAll('.cg-toggle')].map((b) => b.querySelector('.cg-name').textContent);
    const drag = (from, to, data) => {
      const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      return new Promise((r) => setTimeout(() => {
        to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        setTimeout(() => {
          to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          from.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
          r();
        }, 50);
      }, 50));
    };
    const memberIds = async (name) => (await window.harnes.getSnapshot()).features.collections.collections.find((c) => c.name === name)?.paneIds ?? [];
    ui = { order0: groups() };
    // A card dropped on the closed group's header goes in.
    const inGames = await memberIds('GAMES');
    const favorites = (await window.harnes.getSnapshot()).sessions.filter((x) => x.railPinned).map((x) => x.id);
    const filedByHand = restored[4]?.id;
    const loose = [...document.querySelectorAll('[data-pane]')].find((c) => !inGames.includes(c.dataset.pane) && !favorites.includes(c.dataset.pane) && c.dataset.pane !== filedByHand);
    const looseId = loose?.dataset.pane;
    const shut = [...document.querySelectorAll('.rail-section-drop')].find((d) => /GAMES/.test(d.textContent));
    if (loose && shut) { await drag(loose, shut); await sleep(400); }
    ui.droppedIn = !loose || !shut || (await memberIds('GAMES')).includes(looseId);
    // A group dropped on another moves before it.
    const head = (n) => [...document.querySelectorAll('.rail-section')].find((d) => d.textContent.includes(n));
    // A group whose cards are all favorites draws no header, so there may be nothing to drop on.
    if (head('GAMES') && head('WORK')) { await drag(head('GAMES'), head('WORK')); await sleep(400); }
    ui.order1 = groups();
    // The header closes and opens on a click.
    const before = document.querySelectorAll('.pcard').length;
    [...document.querySelectorAll('.cg-toggle')].find((b) => /GAMES/.test(b.textContent)).click(); await sleep(400);
    ui.opened = document.querySelectorAll('.pcard').length - before;
    [...document.querySelectorAll('.cg-toggle')].find((b) => /GAMES/.test(b.textContent)).click(); await sleep(400);
    // The control on a card opens its menu.
    const pick = document.querySelector('.cg-pick');
    pick.click(); await sleep(200);
    ui.menu = document.querySelectorAll('.cg-menu .cg-item').length;
    document.querySelector('.cg-scrim').click(); await sleep(200);
    ui.menuClosed = document.querySelector('.cg-menu') === null;
  }
  // THE MENU WINDOWS, driven by key (core/menuKeys): CONFIG keeps one frame on
  // every tab, its arrows move rows, change a row, switch tabs from the strip;
  // SPELLS keeps one frame for the list and the editor, its text fields keep their arrows, and CAST and ENTER cast.
  const menus = {};
  {
    const press = async (key) => { (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); await sleep(200); };
    const openBtn = (re) => [...document.querySelectorAll('button')].find((x) => re.test((x.textContent || '').trim()));
    openBtn(/^CONFIG$/)?.click(); await sleep(400);
    const frame = () => { const r = document.querySelector('.cfg')?.getBoundingClientRect(); return r ? Math.round(r.width) + 'x' + Math.round(r.height) : null; };
    const sizes = new Set();
    for (const t of document.querySelectorAll('.cfg-tab')) { t.click(); await sleep(120); sizes.add(frame()); }
    menus.cfgSizes = [...sizes];
    document.querySelector('.cfg-tab').click(); await sleep(150);
    document.querySelector('.cfg').focus(); await sleep(50);
    const tab = () => document.querySelector('.cfg-tab.on')?.textContent;
    const row = () => document.activeElement?.dataset?.row ?? null;
    const val = () => document.querySelector('.cfg-scroll .cfg-row.on .cfg-val-text')?.textContent;
    await press('ArrowRight'); menus.noRowRight = tab();
    await press('ArrowDown'); menus.enteredRow = row();
    await press('ArrowDown'); menus.movedRow = row();
    const before = val(); await press('ArrowRight'); await sleep(300); const after = val();
    menus.changed = before !== after && tab() === menus.noRowRight; menus.changeDetail = before + '>' + after + ' on ' + tab();
    await press('ArrowLeft'); await sleep(300);
    menus.restored = val() === before;
    await press('Escape'); menus.leftRow = row() === null;
    document.querySelector('.cfg-tab.on').focus(); await sleep(50);
    await press('ArrowRight'); menus.stripRight = tab() + ':' + (document.activeElement?.getAttribute('role') ?? '');
    await press('Home'); menus.home = tab();
    await press('Escape'); await press('Escape'); menus.cfgClosed = !document.querySelector('.cfg');
    openBtn(/^SPELLS/)?.click(); await sleep(400);
    const book = () => { const r = document.querySelector('.book')?.getBoundingClientRect(); return r ? Math.round(r.width) + 'x' + Math.round(r.height) : null; };
    menus.bookList = book();
    // These boards were saved with no spells, and an emptied book stays empty: its own button puts the starters back.
    if (!document.querySelector('.spell-card')) { document.querySelector('.spell-restore')?.click(); await sleep(600); }
    menus.bookCards = document.querySelectorAll('.spell-card').length;
    // A CLICK SELECTS AND NOTHING ELSE (2026-12-21): the card is the one selected, the footer names it, no editor, no cast.
    const editor = () => !!document.querySelector('.book-edit:not(.menu-hidden)');
    const act = (word) => [...document.querySelectorAll('.book-view:not(.book-edit) .book-acts button')].find((b) => b.textContent.trim() === word);
    const pickCard = async (i) => { document.querySelectorAll('.spell-card')[i]?.click(); await sleep(300);
      const on = [...document.querySelectorAll('.spell-card.on')]; const name = on[0]?.querySelector('.spell-name')?.textContent ?? null;
      return { one: on.length === 1 && on[0] === document.querySelectorAll('.spell-card')[i], name, footer: document.querySelector('.book-target')?.textContent ?? null, editor: editor(), cast: !!document.querySelector('.cast-msg') }; };
    menus.pick = await pickCard(1);
    act('EDIT')?.click(); await sleep(400);
    menus.editOpen = editor();
    menus.bookEdit = book();
    const name = document.activeElement;
    await press('ArrowLeft'); await press('ArrowRight');
    menus.nameKept = name?.dataset?.editRow === 'name' && document.activeElement === name;
    await press('Escape'); await press('Escape'); menus.bookClosed = !document.querySelector('.book');
    // CAST and ENTER cast the selected spell. The message names it once it has landed, then the book closes by itself.
    const casts = async (fire) => {
      openBtn(/^SPELLS/)?.click(); await sleep(400);
      const { name } = await pickCard(1);
      await fire();
      let said = null;
      for (let i = 0; i < 60 && !said; i++) { said = document.querySelector('.cast-msg')?.textContent ?? document.querySelector('.book-acts [role=alert]')?.textContent ?? null; await sleep(50); }
      for (let i = 0; i < 80 && document.querySelector('.book, .cast-msg'); i++) await sleep(50);
      const closed = !document.querySelector('.book, .cast-msg');
      if (!closed) { await press('Escape'); await press('Escape'); }
      return { name, said, closed };
    };
    menus.castClick = await casts(async () => act('CAST')?.click());
    menus.castEnter = await casts(() => press('Enter'));
  }
  // VIEW ▾ (core/railView), last, so nothing above runs on a filtered rail: its
  // counts are the cards' own words, a tick draws exactly those cards, the
  // days box steps with the arrows and is saved, and × puts the rail back.
  const view = {};
  {
    const press = async (el, key) => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); await sleep(200); };
    const words = () => [...document.querySelectorAll('.rail .pcard .pcard-word > span')].map((w) => w.textContent);
    const cardsAll = document.querySelectorAll('.rail .pcard').length;
    document.querySelector('.rail-view').click(); await sleep(300);
    view.rows = [...document.querySelectorAll('.rv-check')].map((r) => r.dataset.row);
    view.counts = Object.fromEntries([...document.querySelectorAll('.rv-check')].map((r) => [r.dataset.row, Number(r.querySelector('.rv-n').textContent)]));
    view.focusInMenu = !!document.activeElement?.closest('.rv-menu');
    // Walk each order, the live agent rows and the model disclosure to ACTIVE.
    { const menu = document.querySelector('.rv-menu');
      const steps = [...menu.querySelectorAll('[data-rv-item]:not(:disabled)')].indexOf(menu.querySelector('[data-row="ACTIVE"]'));
      view.orders = [...menu.querySelectorAll('.rv-radio')].map(b => b.textContent.trim());
      view.agentTotal = [...menu.querySelectorAll('[data-facet="agent"] .rv-n')].reduce((n, el) => n + Number(el.textContent), 0);
      for (let i = 0; i < steps; i++) await press(menu, 'ArrowDown');
      view.keyRow = document.activeElement?.dataset?.row ?? null;
      await press(menu, 'Home'); }
    const target = Object.entries(view.counts).find(([r, n]) => r !== 'ACTIVE' && n > 0)?.[0] ?? 'IDLE';
    view.target = target;
    document.querySelector('.rv-check[data-row="' + target + '"]').click(); await sleep(300);
    view.ticked = { cards: document.querySelectorAll('.rail .pcard').length, words: words(), button: document.querySelector('.rail-view').textContent,
      count: document.querySelector('.rail-find-count')?.textContent ?? null };
    const days = document.querySelector('.rv-days');
    // Up, not down: a board opened from another run's layout brings its days with it.
    view.daysFrom = Number(days.value);
    days.focus(); await press(days, 'ArrowUp'); await press(days, 'ArrowUp'); await sleep(300);
    view.days = document.querySelector('.rv-days').value;
    await press(document.querySelector('.rv-days'), 'Escape'); await sleep(200);
    view.closed = !document.querySelector('.rv-menu');
    document.querySelector('.rail-find-clear')?.click(); await sleep(300);
    view.cleared = { cards: document.querySelectorAll('.rail .pcard').length, before: cardsAll, button: document.querySelector('.rail-view').textContent };
    view.savedDays = (await window.harnes.getSnapshot()).settings.unusedDays;
  }
  const after = await window.harnes.getSnapshot();
  return JSON.stringify({
    view, viewAtRest,
    menus,
    restored, created,
    afterCreate: after.sessions.length,
    groups: (after.features?.summons ?? []).length,
    cards: cardsBefore,
    sections, headers, ages, labelled, ui, corner, columns,
    groupBridge: Object.keys(window.harnes).filter((k) => /^collections/.test(k)).length,
    brackets: document.querySelectorAll('.duo').length,
    bridge: Object.keys(window.harnes).filter((k) => /summon/i.test(k)).length,
  });
})()`

const env = {
  ...process.env,
  HOME: home,
  SHELL: '/bin/zsh',
  HARNES_SMOKE_HIDDEN: '1',
  HARNES_SMOKE_JS: probe,
  HARNES_SMOKE_JS_MS: '1500',
}
delete env.ELECTRON_RUN_AS_NODE

const electron = path.join(app, 'node_modules', '.bin', 'electron')
const child = spawn(electron, ['.', `--user-data-dir=${path.join(home, 'electron-data')}`], {
  cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', (d) => { output += d })
child.stderr.on('data', (d) => { output += d })
const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))

const until = async (test, ms) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (test()) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

const checks = []
const check = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail: String(detail) })

const answered = await until(() => /smoke-js( failed)?:/.test(output), 45_000)
const line = output.split('\n').find((l) => /smoke-js( failed)?:/.test(l)) ?? ''
let seen = null
try { seen = JSON.parse(line.slice(line.indexOf('{'))) } catch { /* reported below */ }
check('the app answered', answered && seen, line.slice(0, 200))

// Only this child, never a pattern: other copies of the app may be running.
child.kill('SIGTERM')
const quitAsked = Date.now()
// OUR SHUTDOWN IS WHAT IS UNDER TEST: the save, stopping every pane, asking to exit.
// The process itself going away after that belongs to Electron and macOS, and on a
// saturated machine even a bare Electron app can take over 40s to go. So the time
// is reported, and the check is the marker the app prints just before exiting.
const quit = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 20_000))])
check('it shuts down on request', /shutdown complete/.test(output), `process gone after ${Date.now() - quitAsked}ms`)
if (quit === null) {
  // The wrapper dying does not take the real app with it, so end what it started.
  try {
    for (const pid of execFileSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }).split('\n').filter(Boolean)) process.kill(Number(pid), 'SIGKILL')
  } catch { /* already gone */ }
  child.kill('SIGKILL')
}

// A child that refuses SIGTERM must not outlive the app. Given a moment, since the
// process table here can lag behind the signal.
const stubborn = () => {
  try { return execFileSync('pgrep', ['-f', `${home}/bin/stubborn`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length } catch { return 0 }
}
const stubbornStarted = fs.existsSync(path.join(home, 'stubborn.started'))
await until(() => stubborn() === 0, 5_000)
check('a child ignoring SIGTERM does not outlive the app', stubbornStarted && stubborn() === 0, `started ${stubbornStarted}, left ${stubborn()}`)
try { execFileSync('pkill', ['-9', '-f', `${home}/bin/stubborn`]) } catch { /* none */ }

const logDir = path.join(home, '.harnes', 'logs')
const logFile = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.startsWith('run-')).sort().pop() : null
const logs = logFile
  ? fs.readFileSync(path.join(logDir, logFile), 'utf8').split('\n').filter(Boolean).map((l) => {
    // A line cut off by the exit is reported, not a crash that hides every other check.
    try { return JSON.parse(l) } catch { return { lvl: 'warn', msg: `unreadable log line: ${l.slice(0, 80)}` } }
  })
  : []
// A stub agent has no model list to give, so the catalogue's complaint says nothing here.
// A slow look at open files is harNES's doing on a quiet Mac and says nothing on a busy one, where it is skipped, out loud.
const busy = os.loadavg()[0] / os.cpus().length
const slowScan = logs.find((l) => l.msg === 'files-scan-slow')
if (slowScan && busy > 1) console.log(`  skipped  how long the file scan took: load ${os.loadavg()[0].toFixed(0)} on ${os.cpus().length} cores`)
else check('the file scan is quick', !slowScan, JSON.stringify(slowScan))
const noisy = logs.filter((l) => (l.lvl === 'error' || l.lvl === 'warn') && l.msg !== 'files-scan-slow' && !/^models-.*-unavailable$/.test(l.msg))
check('no errors or warnings logged', logs.length > 0 && noisy.length === 0, noisy.slice(0, 3).map((l) => l.msg).join(', '))
check('renderer stayed up', !/render-process-gone|Render process crashed/.test(output))

const launches = fs.existsSync(path.join(home, 'launches.log'))
  ? fs.readFileSync(path.join(home, 'launches.log'), 'utf8').split('\n').filter(Boolean)
  : []
const launchOf = (id) => launches.filter((l) => l.includes(id))
// Read as a check, not a crash: a quit that leaves no board must say so and keep its HOME.
let saved = {}
let savedWhy = ''
try { saved = JSON.parse(fs.readFileSync(path.join(home, '.harnes', 'layout.json'), 'utf8')) } catch (err) { savedWhy = String(err) }
check('layout.json is there after quit and reads', savedWhy === '', savedWhy)
const savedGroups = saved.features?.summons ?? []

if (seen) {
  check(`every saved pane came back (${wanted})`, seen.restored.length === wanted, seen.restored.length)
  check('a new pane can be created', seen.afterCreate === wanted + 1, `${seen.created} -> ${seen.afterCreate}`)
  check('the new pane is on the rail', seen.cards === wanted + 1 - (expectation === 'feature' ? hiddenCards : 0), seen.cards)
  check('a pane can be named', seen.labelled)
  check('no card shows an age or a waiting time', Array.isArray(seen.ages) && seen.ages.length === 0, JSON.stringify(seen.ages))
  check('every card corner sits clear: star outermost, 18px boxes 4px apart, inside the frame', seen.corner?.seats > 0 && seen.corner.errors.length === 0, JSON.stringify(seen.corner))
  check('VIEW ▾ counts the old panes at rest', /^VIEW \d+ ▾$/.test(seen.viewAtRest ?? ''), seen.viewAtRest)
  const v = seen.view ?? {}
  check('VIEW offers all six orders and agent counts cover the full party',
    JSON.stringify(v.orders) === JSON.stringify(['MANUAL', 'STATUS', 'A-Z', 'Z-A', 'AGENT', 'MODEL']) && v.agentTotal === seen.afterCreate, JSON.stringify(v))
  check('VIEW ▾ lists ACTIVE then the six statuses, focus in the menu, the keys reach ACTIVE',
    JSON.stringify(v.rows) === JSON.stringify(['ACTIVE', 'HELP', 'FAILED', 'DONE', 'WORKING', 'IDLE', 'STANDBY']) && v.focusInMenu && v.keyRow === 'ACTIVE'
      && v.counts?.ACTIVE === ['HELP', 'FAILED', 'DONE', 'WORKING'].reduce((n, r) => n + (v.counts?.[r] ?? 0), 0), JSON.stringify(v))
  check('a ticked status draws exactly the cards printing it, as many as the menu counted',
    v.ticked?.cards === v.counts?.[v.target] && v.ticked.words.every((w) => w === v.target)
      && v.ticked.button === 'FILTER 1 ▾' && /^\d+ OF \d+$/.test(v.ticked.count ?? ''), JSON.stringify(v.ticked))
  check('the days box steps with the arrows, Esc closes the menu, × puts every card back',
    v.days === String(v.daysFrom + 2) && v.closed && v.cleared?.cards === v.cleared?.before && /^VIEW( \d+)? ▾$/.test(v.cleared?.button ?? ''), JSON.stringify(v))
  check('the chosen days are saved; the ticks are not', v.savedDays === v.daysFrom + 2 && saved.settings?.unusedDays === v.daysFrom + 2
    && !['railView', 'railOrder', 'show', 'snapshot'].some((k) => k in saved || k in (saved.settings ?? {})), `${v.savedDays} / ${saved.settings?.unusedDays}`)
  const col = seen.columns ?? {}
  check('FIND and the stage frame start on one line; the quest log\'s first panel sits under its scope row',
    col.tops?.find != null && col.tops.find === col.tops.stage
      && (col.tops.questFirst == null || col.tops.questFirst > col.tops.find), JSON.stringify(col.tops))
  const qf = col.questFrame
  check('the first quest box shows its whole frame: under the head, inside the scroller, its top border painted',
    qf == null || (qf.top >= qf.scroller && qf.top >= qf.head && qf.painted), JSON.stringify(qf))
  const uh = col.underHead ?? {}
  check('a head stands as far above its first row or box as FIND stands above the first card; the scope as far above the first panel',
    uh.party != null && uh.party === uh.findToList && uh.quest === uh.party
      && (uh.scopeToFirst == null || uh.scopeToFirst === uh.party), JSON.stringify(uh))
  check('cards, FIND, group bars and the dock share both edges; so do the quest log head and panels',
    col.railL?.length === 1 && col.railR?.length === 1 && (col.questL?.length ?? 0) <= 1 && (col.questR?.length ?? 0) <= 1,
    JSON.stringify({ railL: col.railL, railR: col.railR, questL: col.questL, questR: col.questR }))
  check('the gaps either side of the stage are equal', col.gaps?.length === 2 && col.gaps[0] === col.gaps[1], JSON.stringify(col.gaps))
  check('every shortcut hint is one size', col.hints?.length === 1, JSON.stringify(col.hints))
  const m = seen.menus ?? {}
  check('CONFIG keeps one frame on every tab', m.cfgSizes?.length === 1 && m.cfgSizes[0], JSON.stringify(m.cfgSizes))
  check('CONFIG: with no row, → is the next tab; ↓ goes into the rows, ↓ moves', m.noRowRight === 'SESSIONS' && m.enteredRow === '0' && m.movedRow === '1', JSON.stringify(m))
  check('CONFIG: → on a row changes it and stays on the tab; ← puts it back', m.changed && m.restored, m.changeDetail)
  check('CONFIG: ESC leaves the row; on the tab strip ← → Home move the tabs; ESC ESC closes',
    m.leftRow && m.stripRight === 'TERMINAL:tab' && m.home === 'BOARD' && m.cfgClosed, JSON.stringify(m))
  const cast = (c) => c?.name && c.said?.includes(c.name) && c.closed
  check('SPELLS: a card per spell; a click selects it, names it in the footer, and opens or casts nothing',
    m.bookCards > 1 && m.pick?.one && m.pick.name && m.pick.footer === m.pick.name && !m.pick.editor && !m.pick.cast, JSON.stringify(m.pick))
  check('SPELLS: EDIT opens the editor in the same frame, and NAME keeps its arrows',
    m.editOpen && m.bookList && m.bookList === m.bookEdit && m.nameKept && m.bookClosed, JSON.stringify(m))
  check('SPELLS: CAST casts the selected spell', cast(m.castClick), JSON.stringify(m.castClick))
  check('SPELLS: ENTER casts the selected spell', cast(m.castEnter), JSON.stringify(m.castEnter))
}
check('the saved board survived quit', saved.panes?.length === wanted + 1, saved.panes?.length)
// The quest log is the other file a quit must leave behind: the teardown writes it last.
let questsSaved = null
try { questsSaved = JSON.parse(fs.readFileSync(path.join(home, '.harnes', 'quests.json'), 'utf8')) } catch (err) { questsSaved = String(err) }
check('the quest log survived quit and reads', Array.isArray(questsSaved?.records) && (questsSaved.teardowns?.length ?? 0) > 0, typeof questsSaved === 'string' ? questsSaved : 'no teardown recorded')

if (boardName === 'plain' && seen) {
  const argv = launchOf(String(seen.created)).find((l) => l.includes('--session-id')) ?? ''
  check('CLAUDE COMMAND: the new pane ran with your flag first and harNES\'s own session id, not yours',
    /^claude --verbose --session-id [0-9a-f-]{36}/.test(argv) && !argv.includes('not-this-one'), argv)
}

if (boardName === 'plain') {
  const parked = seen?.restored.filter((s) => s.standby).length
  check('off-stage panes restore parked', parked === wanted - 1, parked)
  const panesLaunched = launches.filter((l) => /--resume|--session-id/.test(l))
  check('each pane launched once, when opened', panesLaunched.length === wanted + 1, panesLaunched.length)
}

if (boardName === 'duos') {
  check('saved duos are still on disk', savedGroups.length === board.parties.length, savedGroups.length)
  check('the old key is gone from the file', !('parties' in saved))
  if (expectation === 'feature') {
    check('duos came back', seen?.groups === 2, seen?.groups)
    check('duos are bracketed on the rail', seen?.brackets === 2, seen?.brackets)
    check('the bridge offers Summons', seen?.bridge > 0, seen?.bridge)
    // Members only: a pane outside the pairs may rest.
    const inDuo = (id) => savedGroups.some((g) => JSON.stringify(g).includes(JSON.stringify(id)))
    const parkedMembers = seen?.restored.filter((s) => s.standby && inDuo(s.id)).map((s) => s.id)
    check('duo members do not park', savedGroups.length > 0 && parkedMembers?.length === 0, parkedMembers?.join(', '))
    const reviewer = launchOf(uuid(3)).join(' ')
    check('a Claude reviewer launches without write tools', reviewer.includes('--disallowedTools'), reviewer)
    check('a duo member accepts relayed messages', reviewer.includes('crossSessionInbound'), reviewer)
    check('a Codex reviewer launches read-only', launches.some((l) => /^codex .*-s read-only/.test(l)), launches.filter((l) => l.startsWith('codex')).join(' | '))
    check('Codex\'s daemon starts first', launches.some((l) => l.includes('app-server daemon start')))
    check('capabilities are saved with the panes', saved.panes.find((p) => p.id === uuid(3))?.caps?.readOnly === true)
  } else {
    check('no duo is drawn', seen?.groups === 0 && seen?.brackets === 0, `${seen?.groups}/${seen?.brackets}`)
    if (from) {
      const reviewer = launchOf(uuid(3)).join(' ')
      check('a former reviewer still launches without write tools', reviewer.includes('--disallowedTools'), reviewer)
      check('a former Codex reviewer still launches read-only', launches.some((l) => /^codex .*-s read-only/.test(l)))
    }
    check('the bridge offers no Summons', seen?.bridge === 0, seen?.bridge)
  }
}

if (boardName === 'collections') {
  const savedGroups = saved.features?.collections?.collections ?? []
  check('groups are still on disk', savedGroups.length === 2, savedGroups.length)
  if (expectation === 'feature') {
    check('groups are drawn as sections', seen?.sections === 2, seen?.sections)
    check('a card with the group control has both in its corner', seen?.corner?.both > 0, JSON.stringify(seen?.corner))
    check('a closed group still says what it holds', seen?.headers?.some((h) => /GAMES/.test(h)), seen?.headers)
    check('a pane filed by hand is saved', savedGroups.find((g) => g.id === 'open')?.paneIds?.includes(uuid(5)), JSON.stringify(savedGroups))
    const shut = savedGroups.find((g) => g.name === 'GAMES')
    check('the closed group stays closed', shut?.collapsed === true)
    check('a card dropped on a closed header goes in', seen?.ui?.droppedIn, JSON.stringify(seen?.ui))
    check('a dragged group moves', seen?.ui?.order1?.[0] === 'GAMES', seen?.ui?.order1)
    check('the new order is saved', savedGroups[0]?.name === 'GAMES', savedGroups[0]?.name)
    check('a click opens a closed group', seen?.ui?.opened > 0, seen?.ui?.opened)
    check('the card control opens its menu', seen?.ui?.menu >= 2 && seen?.ui?.menuClosed, seen?.ui?.menu)
    check('the bridge offers groups', seen?.groupBridge > 0, seen?.groupBridge)
  } else {
    check('no sections are drawn', seen?.sections === 0, seen?.sections)
    check('every card is drawn', seen?.cards === wanted + 1, seen?.cards)
    check('the bridge offers no groups', seen?.groupBridge === 0, seen?.groupBridge)
  }
}

if (verbose) {
  console.log(output.slice(-3000))
  console.log('launches:\n' + launches.join('\n'))
}
if (keepLayout && savedWhy === '') fs.copyFileSync(path.join(home, '.harnes', 'layout.json'), keepLayout)
let failed = 0
for (const c of checks) {
  if (!c.ok) failed++
  console.log(`${c.ok ? '  ok ' : 'FAIL '} ${c.name}${c.ok || !c.detail ? '' : `  [${c.detail}]`}`)
}
console.log(`${boardName}/${expectation}: ${checks.length - failed}/${checks.length} passed`)
if (failed === 0) fs.rmSync(home, { recursive: true, force: true })
else {
  fs.writeFileSync(path.join(home, 'smoke-result.txt'), `${checks.map((c) => `${c.ok ? 'ok' : 'FAIL'} ${c.name} ${c.detail}`).join('\n')}\n\n${line}\n\n${output}`)
  console.log(`kept for inspection: ${home}`)
}
process.exit(failed === 0 ? 0 : 1)
