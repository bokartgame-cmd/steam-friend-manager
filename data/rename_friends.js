// Steam Friend Renamer
// Консольная утилита: ставит локальные никнеймы (видны только вам) людям из friends.txt.
//   - есть ник в файле          ->  "<приписка> <ник из файла>"
//   - ника в файле нет (только ID) -> "<приписка> <текущее имя из профиля Steam>"
// Файл тот же, что и для add_friends.js:  <SteamID64>,<Ник>   (ник необязателен)

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync } = require('child_process');

// ---------- Автоустановка зависимостей при первом запуске ----------
const REQUIRED_PACKAGES = ['steam-user', 'steamid', 'steam-session', 'qrcode-terminal'];

function ensureDependencies() {
  const missing = REQUIRED_PACKAGES.filter((name) => {
    try { require.resolve(name, { paths: [__dirname] }); return false; } catch (e) { return true; }
  });
  if (missing.length === 0) return;

  console.log('Первый запуск: устанавливаю зависимости (' + missing.join(', ') + ').');
  console.log('Это займёт около минуты, нужен доступ в интернет...\n');
  const hasPackageJson = fs.existsSync(path.join(__dirname, 'package.json'));
  const cmd = 'npm install --no-audit --no-fund' + (hasPackageJson ? '' : ' ' + REQUIRED_PACKAGES.join(' '));
  try {
    execSync(cmd, { cwd: __dirname, stdio: 'inherit' });
  } catch (e) {
    console.error('\n[ОШИБКА] Не удалось установить зависимости автоматически.');
    console.error('Проверьте интернет и что установлен Node.js (npm), либо выполните вручную в папке скрипта:');
    console.error('  npm install ' + REQUIRED_PACKAGES.join(' '));
    process.exit(1);
  }
  console.log('\nЗависимости установлены.\n');
}
ensureDependencies();

const SteamUser = require('steam-user');
const SteamID = require('steamid');

// ---------- Конфигурация ----------
const CONFIG = {
  listFile: 'friends.txt',   // тот же файл, что у add_friends.js (на уровень выше папки data)
  separator: '',             // что ставить между припиской и ником (пусто = слитно)
  delayMs: 1500,             // пауза между переименованиями, мс
  personaChunk: 100,         // сколько профилей запрашивать за один раз
  requestTimeoutMs: 30000,   // таймаут ответа Steam на один запрос
  exitDelayMs: 3000,         // пауза перед завершением
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fatal(message) {
  console.error('\n[ОШИБКА] ' + message);
  process.exit(1);
}

// Ждёт колбэк-функцию, но не бесконечно
function withTimeout(promise, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Steam не ответил (${what}), таймаут ${CONFIG.requestTimeoutMs / 1000} сек.`)), CONFIG.requestTimeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------- Ввод данных ----------
function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = function (str) {
      if (str.includes(question)) process.stdout.write(str);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

// ---------- Чтение списка ----------
function loadTargets() {
  const file = path.join(__dirname, '..', CONFIG.listFile);

  if (!fs.existsSync(file)) {
    console.error(`Файл списка не найден: ${file}`);
    console.error('Создайте файл ' + CONFIG.listFile + ' рядом с start.bat (UTF-8).');
    console.error('Формат строки: <SteamID64>,<Ник>   (ник необязателен)');
    process.exit(1);
  }

  // BOM в начале файла (Блокнот в старых версиях Windows) сломал бы первый SteamID
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const targets = [];
  const seen = new Set();

  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;

    const idx = line.indexOf(',');
    const id = (idx === -1 ? line : line.slice(0, idx)).trim();
    const name = (idx === -1 ? '' : line.slice(idx + 1)).trim(); // пусто = ника в файле нет

    let valid = /^\d{17}$/.test(id);
    if (valid) {
      try { valid = new SteamID(id).isValid(); } catch (e) { valid = false; }
    }
    if (!valid) {
      console.warn(`[ПРЕДУПРЕЖДЕНИЕ] Строка ${i + 1} пропущена (неверный SteamID64): "${line}"`);
      return;
    }
    if (seen.has(id)) {
      console.warn(`[ПРЕДУПРЕЖДЕНИЕ] Строка ${i + 1} пропущена (повтор ${id}).`);
      return;
    }
    seen.add(id);
    targets.push({ id, name });
  });

  return targets;
}

// ---------- Авторизация (как в add_friends.js) ----------
function login(logOnDetails) {
  return new Promise((resolve, reject) => {
    const client = new SteamUser();
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };

    client.on('loggedOn', () => done(resolve, client));

    client.on('steamGuard', async (domain, callback, lastCodeWrong) => {
      if (lastCodeWrong) console.log('Неверный код Steam Guard, попробуйте ещё раз.');
      const source = domain
        ? `код из письма, отправленного на почту *@${domain}`
        : 'код из мобильного приложения Steam (Steam Guard)';
      const code = (await ask(`Введите ${source}: `)).toUpperCase();
      if (!code) {
        done(reject, new Error('Код Steam Guard не введён.'));
        return;
      }
      callback(code);
    });

    client.on('error', (err) => {
      let msg = 'Ошибка входа: ' + err.message;
      if (err.eresult === 5) msg = 'Неверное имя аккаунта или пароль.';
      else if (err.eresult === 84 || err.eresult === 25) msg = 'Слишком много попыток входа. Подождите и повторите позже.';
      done(reject, new Error(msg));
    });

    client.logOn(logOnDetails);
  });
}

async function getRefreshTokenViaQR() {
  let LoginSession, EAuthTokenPlatformType;
  try {
    ({ LoginSession, EAuthTokenPlatformType } = require('steam-session'));
  } catch (e) {
    throw new Error('Для QR-входа нужен пакет steam-session. Выполните: npm install steam-session qrcode-terminal');
  }

  let qrcode = null;
  try { qrcode = require('qrcode-terminal'); } catch (e) { /* покажем только ссылку */ }

  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const session = new LoginSession(EAuthTokenPlatformType.SteamClient);

    const outcome = new Promise((resolve, reject) => {
      session.on('remoteInteraction', () => console.log('QR отсканирован. Подтвердите вход в приложении Steam...'));
      session.on('authenticated', () => resolve(session.refreshToken));
      session.on('timeout', () => resolve(null));
      session.on('error', (err) => reject(err));
    });

    const { qrChallengeUrl } = await session.startWithQR();

    console.log('\nОткройте приложение Steam на телефоне → Steam Guard → «Войти по QR-коду» (значок камеры/сканера)');
    console.log('и отсканируйте код ниже:\n');
    if (qrcode) {
      qrcode.generate(qrChallengeUrl, { small: true });
    } else {
      console.log('(для отображения QR в консоли выполните: npm install qrcode-terminal)');
    }
    console.log('Ссылка (если QR не отображается): ' + qrChallengeUrl + '\n');

    const token = await outcome;
    if (token) return token;
    console.log(`QR-код истёк (попытка ${attempt}/${MAX_ATTEMPTS}), создаю новый...`);
  }
  throw new Error('QR-код не был отсканирован вовремя.');
}

// ---------- Обёртки над steam-user ----------
function getNicknames(client) {
  return withTimeout(new Promise((resolve, reject) => {
    client.getNicknames((err, nicknames) => (err ? reject(err) : resolve(nicknames || {})));
  }), 'список никнеймов');
}

function getPersonas(client, ids) {
  return withTimeout(new Promise((resolve, reject) => {
    client.getPersonas(ids, (err, personas) => (err ? reject(err) : resolve(personas || {})));
  }), 'профили пользователей');
}

function setNickname(client, id, nickname) {
  return withTimeout(new Promise((resolve, reject) => {
    client.setNickname(id, nickname, (err) => (err ? reject(err) : resolve()));
  }), 'установка никнейма');
}

// Текущие имена из профилей Steam для списка ID (порциями)
async function fetchProfileNames(client, ids) {
  const names = {};
  for (let i = 0; i < ids.length; i += CONFIG.personaChunk) {
    const chunk = ids.slice(i, i + CONFIG.personaChunk);
    const personas = await getPersonas(client, chunk);
    for (const id of chunk) {
      const p = personas[id];
      const n = p && typeof p.player_name === 'string' ? p.player_name.trim() : '';
      if (n) names[id] = n;
    }
  }
  return names;
}

// ---------- Основная логика ----------
async function main() {
  const targets = loadTargets();
  if (targets.length === 0) fatal('В списке нет ни одной корректной записи.');
  const withName = targets.filter((t) => t.name).length;
  console.log(`Загружено записей: ${targets.length} (с ником в файле: ${withName}, только ID: ${targets.length - withName})\n`);

  const prefix = await ask('Какую приписку поставить перед ником? ');
  if (!prefix) fatal('Приписка не может быть пустой.');
  console.log(`Будет так: "${prefix}${CONFIG.separator}<ник>"\n`);

  console.log('Способ входа:');
  console.log('  1 — QR-код (через мобильное приложение Steam)');
  console.log('  2 — логин и пароль (+ код Steam Guard)');
  const method = await ask('Выберите 1 или 2 [1]: ');

  let client;
  try {
    if (method === '2') {
      const accountName = await ask('Логин Steam: ');
      const password = await askHidden('Пароль: ');
      if (!accountName || !password) fatal('Логин и пароль не могут быть пустыми.');
      console.log('Вход в Steam...');
      client = await login({ accountName, password });
    } else {
      const refreshToken = await getRefreshTokenViaQR();
      console.log('Вход в Steam...');
      client = await login({ refreshToken });
    }
  } catch (e) {
    fatal(e.message);
  }
  console.log('Вход выполнен.\n');

  let finishing = false;
  client.on('disconnected', (eresult, msg) => {
    if (finishing) return;
    fatal(`Соединение со Steam потеряно (${msg || eresult}). Подождите немного и запустите снова.`);
  });
  client.on('error', (err) => {
    if (finishing) return;
    fatal(`Критическая ошибка сессии: ${err.message}. Подождите немного и запустите снова.`);
  });

  const stats = { renamed: 0, same: 0, noName: 0, failed: 0 };

  try {
    // Уже заданные никнеймы (чтобы показать, что будет перезаписано, и не трогать лишнего)
    const current = await getNicknames(client);

    // Для тех, у кого ника в файле нет, берём текущее имя из профиля
    const needProfile = targets.filter((t) => !t.name).map((t) => t.id);
    let profileNames = {};
    if (needProfile.length > 0) {
      console.log(`Запрашиваю текущие имена профилей: ${needProfile.length} шт...`);
      profileNames = await fetchProfileNames(client, needProfile);
    }

    // Составляем план
    const plan = [];
    for (const t of targets) {
      const base = t.name || profileNames[t.id];
      if (!base) {
        console.log(`  ✖ ${t.id}: ника в файле нет, и имя профиля получить не удалось — пропуск`);
        stats.noName++;
        continue;
      }
      const wanted = prefix + CONFIG.separator + base;
      const had = current[t.id] || '';
      if (had === wanted) {
        stats.same++;
        continue;
      }
      plan.push({ id: t.id, wanted, had, source: t.name ? 'файл' : 'профиль' });
    }

    if (plan.length === 0) {
      console.log('\nМеняить нечего: у всех уже стоят нужные никнеймы.');
      printStats(stats);
      finishing = true;
      client.logOff();
      setTimeout(() => process.exit(0), CONFIG.exitDelayMs);
      return;
    }

    console.log('\nПлан переименования:');
    plan.forEach((p, i) => {
      console.log(`  ${i + 1}. ${p.id}  →  "${p.wanted}"  [${p.source}]` + (p.had ? `   (сейчас никнейм: "${p.had}")` : ''));
    });
    const answer = (await ask(`\nПрименить к ${plan.length} пользователям? [Y/n]: `)).toLowerCase();
    if (answer === 'n' || answer === 'no' || answer === 'н') {
      console.log('Отменено, ничего не изменено.');
      finishing = true;
      client.logOff();
      setTimeout(() => process.exit(0), CONFIG.exitDelayMs);
      return;
    }

    // Применяем
    console.log('');
    const applied = [];
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      console.log(`[${i + 1}/${plan.length}] ${p.id} → "${p.wanted}"`);
      try {
        await setNickname(client, p.id, p.wanted);
        applied.push(p);
      } catch (err) {
        console.log(`    ✖ Ошибка: ${err.message}${err.eresult !== undefined ? ` (EResult ${err.eresult})` : ''}`);
        stats.failed++;
      }
      if (i < plan.length - 1) await sleep(CONFIG.delayMs);
    }

    // Steam иногда отвечает «успех», но не сохраняет — проверяем по факту
    if (applied.length > 0) {
      console.log('\nПроверяю, что Steam всё сохранил...');
      const after = await getNicknames(client);
      for (const p of applied) {
        if (after[p.id] === p.wanted) {
          stats.renamed++;
        } else {
          console.log(`  ✖ ${p.id}: Steam не сохранил никнейм (возможно, этот человек не в ваших друзьях).`);
          stats.failed++;
        }
      }
    }
  } catch (e) {
    fatal(e.message);
  }

  printStats(stats);
  finishing = true;
  client.logOff();
  console.log(`\nЗавершение через ${CONFIG.exitDelayMs / 1000} сек...`);
  setTimeout(() => process.exit(0), CONFIG.exitDelayMs);
}

function printStats(s) {
  console.log('\n===== Итоги =====');
  console.log(`Переименовано:            ${s.renamed}`);
  console.log(`Уже было как нужно:       ${s.same}`);
  console.log(`Нет имени (пропущено):    ${s.noName}`);
  console.log(`Ошибок:                   ${s.failed}`);
}

process.on('SIGINT', () => {
  console.log('\nПрервано пользователем (Ctrl+C).');
  process.exit(0);
});

main().catch((e) => fatal(e.message));
