// Steam Mass Friend Adder (SMFA)
// Консольная утилита: последовательная отправка заявок в друзья Steam по списку SteamID64.
// Зависимости: npm install steam-user steamid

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
  // Если рядом есть package.json — ставим всё из него, иначе ставим пакеты по именам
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

// ---------- Конфигурация (NFR-01) ----------
const CONFIG = {
  delayMs: 15000,              // задержка между заявками, мс
  listFile: 'friends.txt',     // файл со списком целей (в папке скрипта)
  defaultName: 'Неизвестно',   // заглушка, если имя не указано
  exitDelayMs: 3000,           // пауза перед завершением
};

// EResult-коды, которые мы обрабатываем отдельно
const ERESULT = {
  DuplicateName: 14,  // заявка уже отправлена / уже в друзьях
  Blocked: 40,        // пользователь заблокировал отправителя
  LimitExceeded: 25,  // превышен лимит — продолжать нельзя
  RateLimitExceeded: 84,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fatal(message) {
  console.error('\n[ОШИБКА] ' + message);
  process.exit(1);
}

// ---------- Ввод данных (FR-01, FR-02) ----------
function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}

// Ввод пароля с маскированием: символы не выводятся в консоль
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = function (str) {
      // Показываем только сам вопрос, вводимые символы скрываем
      if (str.includes(question)) process.stdout.write(str);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

// ---------- Чтение списка (FR-05 – FR-08) ----------
function loadTargets() {
  // friends.txt лежит в корневой папке (на уровень выше папки data)
  const file = path.join(__dirname, '..', CONFIG.listFile);

  if (!fs.existsSync(file)) {
    console.error(`Файл списка не найден: ${file}`);
    console.error('Создайте файл ' + CONFIG.listFile + ' рядом с start.bat (UTF-8).');
    console.error('Формат строки: <SteamID64>,<Имя>   (имя необязательно)');
    console.error('Пример:  76560000000000001,NickName');
    process.exit(1);
  }

  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const targets = [];

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return; // пустые строки игнорируем

    const idx = line.indexOf(',');
    const id = (idx === -1 ? line : line.slice(0, idx)).trim();
    const name = (idx === -1 ? '' : line.slice(idx + 1)).trim() || CONFIG.defaultName;

    // SteamID64 — ровно 17 цифр; дополнительно проверяем библиотекой steamid
    let valid = /^\d{17}$/.test(id);
    if (valid) {
      try { valid = new SteamID(id).isValid(); } catch (e) { valid = false; }
    }

    if (!valid) {
      console.warn(`[ПРЕДУПРЕЖДЕНИЕ] Строка ${i + 1} пропущена (неверный SteamID64): "${line}"`);
      return;
    }
    targets.push({ id, name });
  });

  return targets;
}

// ---------- Авторизация (FR-01 – FR-04) ----------
function login(logOnDetails) {
  return new Promise((resolve, reject) => {
    const client = new SteamUser();
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };

    client.on('loggedOn', () => done(resolve, client));

    // Steam Guard: запрашиваем код у пользователя и передаём его обратно в библиотеку.
    // domain === null  -> код из мобильного приложения Steam
    // domain === строка -> код пришёл на почту (показываем окончание адреса)
    // lastCodeWrong    -> предыдущий введённый код был неверным (Steam запросит снова)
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

    // Данные передаются только в память библиотеки, на диск не пишутся (FR-03)
    client.logOn(logOnDetails);
  });
}

// ---------- Вход по QR-коду ----------
// Пользователь сканирует QR в мобильном приложении Steam и подтверждает вход.
// Пароль в программу не вводится. Токен хранится только в памяти (на диск не пишется).
async function getRefreshTokenViaQR() {
  let LoginSession, EAuthTokenPlatformType;
  try {
    ({ LoginSession, EAuthTokenPlatformType } = require('steam-session'));
  } catch (e) {
    throw new Error('Для QR-входа нужен пакет steam-session. Выполните: npm install steam-session qrcode-terminal');
  }

  let qrcode = null;
  try { qrcode = require('qrcode-terminal'); } catch (e) { /* покажем только ссылку */ }

  const MAX_ATTEMPTS = 3; // QR живёт ограниченное время, при истечении создаём новый
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const session = new LoginSession(EAuthTokenPlatformType.SteamClient);

    const outcome = new Promise((resolve, reject) => {
      session.on('remoteInteraction', () => console.log('QR отсканирован. Подтвердите вход в приложении Steam...'));
      session.on('authenticated', () => resolve(session.refreshToken));
      session.on('timeout', () => resolve(null)); // QR истёк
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

// Промис-обёртка над client.addFriend
function addFriend(client, steamId) {
  return new Promise((resolve, reject) => {
    client.addFriend(steamId, (err, personaName) => (err ? reject(err) : resolve(personaName)));
  });
}

// ---------- Основная логика ----------
async function main() {
  const targets = loadTargets();
  if (targets.length === 0) fatal('В списке нет ни одной корректной записи.');
  console.log(`Загружено целей: ${targets.length}`);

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

  // Критическая потеря соединения посреди работы (FR-17)
  // Флаг штатного завершения: наш собственный logOff() тоже вызывает 'disconnected',
  // это не ошибка, поэтому после окончания работы обработчики игнорируются.
  let finishing = false;
  client.on('disconnected', (eresult, msg) => {
    if (finishing) return;
    fatal(`Соединение со Steam потеряно (${msg || eresult}). Рекомендуется подождать некоторое время перед повторным запуском.`);
  });
  client.on('error', (err) => {
    if (finishing) return;
    fatal(`Критическая ошибка сессии: ${err.message}. Рекомендуется подождать перед повторным запуском.`);
  });

  const stats = { success: 0, skipped: 0, failed: 0 };

  for (let i = 0; i < targets.length; i++) {
    const { id, name } = targets[i];
    console.log(`[${i + 1}/${targets.length}] Добавляю ${name} (${id}) ...`);

    try {
      await addFriend(client, id);
      console.log('    ✔ Успешно: заявка отправлена');
      stats.success++;
    } catch (err) {
      const code = err.eresult;
      if (code === ERESULT.DuplicateName) {
        console.log('    ➖ Уже отправлено / пользователь уже в друзьях');
        stats.skipped++;
      } else if (code === ERESULT.Blocked) {
        console.log('    ⛔ Пользователь заблокировал отправителя');
        stats.skipped++;
      } else if (code === ERESULT.LimitExceeded || code === ERESULT.RateLimitExceeded) {
        console.error(`    ✖ Steam ограничил отправку (EResult ${code}). Остановка.`);
        console.error('Рекомендуется подождать (от нескольких часов до суток) перед повторным запуском.');
        stats.failed++;
        printStats(stats);
        client.logOff();
        process.exit(1);
      } else {
        console.log(`    ✖ Ошибка: ${err.message}${code !== undefined ? ` (EResult ${code})` : ''}`);
        stats.failed++;
      }
    }

    // Задержка между заявками (не после последней)
    if (i < targets.length - 1) await sleep(CONFIG.delayMs);
  }

  printStats(stats);
  finishing = true;
  client.logOff();
  console.log(`\nЗавершение через ${CONFIG.exitDelayMs / 1000} сек...`);
  setTimeout(() => process.exit(0), CONFIG.exitDelayMs);
}

function printStats(s) {
  console.log('\n===== Итоги =====');
  console.log(`Успешно отправлено: ${s.success}`);
  console.log(`Пропущено:          ${s.skipped}`);
  console.log(`Ошибок:             ${s.failed}`);
}

process.on('SIGINT', () => {
  console.log('\nПрервано пользователем (Ctrl+C).');
  process.exit(0);
});

main().catch((e) => fatal(e.message));
