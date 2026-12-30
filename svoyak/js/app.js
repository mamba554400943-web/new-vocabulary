(function () {
  const Engine = window.SvoyakEngine;
  const $view = document.getElementById("view");
  const $net = document.getElementById("netStatus");

  const store = {
    role: null,
    room: null,
    playerId: localStorage.getItem("svoyak.playerId") || Engine.uid(),
    nickname: localStorage.getItem("svoyak.nickname") || "",
    net: null,
    game: null,
    view: null,
    hostOnline: true,
    error: "",
    packChoice: "classic",
    localPack: null,
    timerTick: null,
    lastBuzzAt: 0,
  };
  localStorage.setItem("svoyak.playerId", store.playerId);

  const PACKS = {
    classic: "packs/classic.json",
    nauka: "packs/nauka.json",
  };

  function setNetStatus(s) {
    if (s.connected) {
      $net.textContent = "онлайн · " + (s.broker || "");
      $net.className = "pill ok";
    } else if (s.connecting) {
      $net.textContent = "подключение…";
      $net.className = "pill";
    } else {
      $net.textContent = s.error ? "нет связи" : "нет связи";
      $net.className = "pill bad";
    }
  }

  function beep(freq, dur) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq;
      o.connect(g);
      g.connect(ctx.destination);
      g.gain.value = 0.05;
      o.start();
      setTimeout(() => {
        o.stop();
        ctx.close();
      }, dur || 120);
    } catch (e) {}
  }

  function saveHost() {
    if (store.role !== "host" || !store.game) return;
    localStorage.setItem(
      "svoyak.host." + store.room,
      JSON.stringify({ game: store.game, savedAt: Date.now() })
    );
    localStorage.setItem("svoyak.lastHostRoom", store.room);
  }

  function loadHost(room) {
    try {
      const raw = localStorage.getItem("svoyak.host." + room);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function persistPlayer() {
    localStorage.setItem("svoyak.nickname", store.nickname);
    localStorage.setItem("svoyak.playerId", store.playerId);
    if (store.room) localStorage.setItem("svoyak.lastPlayerRoom", store.room);
  }

  async function fetchPack(key) {
    const res = await fetch(PACKS[key]);
    if (!res.ok) throw new Error("Не удалось загрузить пак");
    return await res.json();
  }

  function currentView() {
    if (store.role === "host" && store.game) return Engine.hostState(store.game);
    return store.view;
  }

  function me(view) {
    if (!view) return null;
    return (view.players || []).find((p) => p.id === store.playerId) || null;
  }

  function hostAction(action) {
    if (store.role !== "host" || !store.game) return;
    const res = Engine.apply(store.game, action, { isHost: true, playerId: store.playerId });
    if (!res.ok && res.error) store.error = res.error;
    else store.error = "";
    publishHost();
    render();
  }

  function playerAction(action) {
    if (!store.net) return;
    store.net.publishAction({
      ...action,
      playerId: store.playerId,
      nickname: store.nickname,
      t: Date.now(),
    });
  }

  function publishHost() {
    if (store.role !== "host" || !store.game || !store.net) return;
    saveHost();
    store.net.publishState(Engine.publicState(store.game));
  }

  function startTicker() {
    if (store.timerTick) clearInterval(store.timerTick);
    store.timerTick = setInterval(() => {
      if (store.role === "host" && store.game) {
        if (Engine.tick(store.game)) {
          publishHost();
          render();
          return;
        }
      }
      const el = document.getElementById("timer");
      const view = currentView();
      if (el && view && view.timerEndsAt) {
        const left = Math.max(0, Math.ceil((view.timerEndsAt - Date.now()) / 1000));
        el.textContent = left + " с";
      }
    }, 250);
  }

  function connect(role, room) {
    if (store.net) store.net.disconnect();
    store.role = role;
    store.room = room;
    store.net = new SvoyakNet.Net();
    store.net.on("status", setNetStatus);
    store.net.on("presence", (p) => {
      store.hostOnline = !!(p && p.host);
      render();
    });
    if (role === "host") {
      store.net.on("action", (act) => {
        if (!store.game) return;
        const beforeBuzz = store.game.buzzedId;
        const res = Engine.apply(store.game, act, { isHost: false, playerId: act.playerId });
        if (act.type === "join" && res.reassignedId) {
          // keep original id mapping on host; player will learn from state by nickname if needed
        }
        if (act.type === "buzz" && store.game.buzzedId && store.game.buzzedId !== beforeBuzz) beep(880, 140);
        publishHost();
        render();
      });
      store.net.on("status", (s) => {
        if (s.connected) publishHost();
      });
    } else {
      store.net.on("state", (st) => {
        store.view = st;
        const mine = (st.players || []).find(
          (p) => p.id === store.playerId || p.nickname.toLowerCase() === store.nickname.toLowerCase()
        );
        if (mine && mine.id !== store.playerId) {
          store.playerId = mine.id;
          persistPlayer();
        }
        render();
      });
      store.net.on("status", (s) => {
        if (s.connected) {
          playerAction({ type: "join", playerId: store.playerId, nickname: store.nickname });
        }
      });
    }
    store.net.connect(room, role);
    startTicker();
  }

  async function createRoom() {
    store.error = "";
    const room = SvoyakNet.randomCode();
    let pack;
    try {
      pack = store.localPack || (await fetchPack(store.packChoice));
    } catch (e) {
      store.error = e.message;
      render();
      return;
    }
    store.game = Engine.createGame(pack, room);
    connect("host", room);
    saveHost();
    history.replaceState(null, "", "?room=" + room + "&host=1");
    render();
  }

  function resumeHost() {
    const room = localStorage.getItem("svoyak.lastHostRoom");
    if (!room) return;
    const saved = loadHost(room);
    if (!saved || !saved.game) return;
    store.game = saved.game;
    connect("host", room);
    history.replaceState(null, "", "?room=" + room + "&host=1");
    render();
  }

  function joinRoom(room, nickname) {
    store.nickname = nickname.trim();
    store.room = room.trim().toUpperCase();
    if (!store.nickname || !store.room) {
      store.error = "Нужны код комнаты и имя";
      render();
      return;
    }
    persistPlayer();
    connect("player", store.room);
    history.replaceState(null, "", "?room=" + store.room);
    render();
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shareUrl() {
    const u = new URL(location.href);
    u.search = "?room=" + store.room;
    return u.toString();
  }

  function renderScores(view) {
    const myId = store.role === "player" ? store.playerId : null;
    return (
      '<div class="scoreboard" data-testid="scoreboard">' +
      (view.players || [])
        .map((p) => {
          const cls = [
            "score",
            p.id === myId ? "me" : "",
            p.connected ? "" : "off",
            p.id === view.chooserId ? "chooser" : "",
          ].join(" ");
          return (
            '<div class="' +
            cls +
            '" data-testid="score-' +
            escapeHtml(p.nickname) +
            '"><div class="name">' +
            escapeHtml(p.nickname) +
            (p.connected ? "" : " · нет связи") +
            '</div><div class="pts">' +
            p.score +
            "</div></div>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function renderBoard(view, canPick) {
    if (!view.board || !view.board.length) return "";
    return (
      '<div class="board" data-testid="board">' +
      view.board
        .map((theme, ti) => {
          return (
            '<div class="board-row"><div class="theme-name">' +
            escapeHtml(theme.name) +
            "</div>" +
            theme.cells
              .map((c, qi) => {
                const disabled = c.played || !canPick;
                return (
                  '<button class="cell' +
                  (c.played ? " played" : "") +
                  (canPick && !c.played ? " can" : "") +
                  '" data-testid="cell-' +
                  ti +
                  "-" +
                  qi +
                  '" ' +
                  (disabled ? "disabled" : "") +
                  ' data-theme="' +
                  ti +
                  '" data-q="' +
                  qi +
                  '">' +
                  (c.played ? "" : c.price) +
                  "</button>"
                );
              })
              .join("") +
            "</div>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function timerHtml(view) {
    if (!view.timerEndsAt) return "";
    const left = Math.max(0, Math.ceil((view.timerEndsAt - Date.now()) / 1000));
    return '<div class="timer" id="timer" data-testid="timer">' + left + " с</div>";
  }

  function questionHtml(view, isHost) {
    const q = view.current;
    if (!q && !(isHost && view.secret)) return "";
    const secret = view.secret || {};
    const text = isHost ? secret.text || q.fullText || q.text : q && q.showText !== false ? q.text : "";
    let html = '<div class="question-box" data-testid="question-box">';
    html +=
      '<div class="q-meta">' +
      escapeHtml((q && q.theme) || "") +
      (q && q.price ? " · " + q.price : "") +
      (q && q.type === "cat" ? " · КОТ В МЕШКЕ" : "") +
      (q && q.type === "auction" ? " · АУКЦИОН" : "") +
      "</div>";
    if (view.phase === "cat_pass") {
      html += '<div class="q-text">Кот в мешке' + (q && q.catTheme ? ": " + escapeHtml(q.catTheme) : "") + "</div>";
    } else if (view.phase === "auction" && !(q && q.showText)) {
      html += '<div class="q-text">Аукцион! Делайте ставки.</div>';
    } else {
      html += '<div class="q-text" data-testid="question-text">' + escapeHtml(text || "Ведущий читает вопрос…") + "</div>";
    }
    if (isHost && secret.answer && view.phase !== "lobby") {
      html += '<div class="q-answer" data-testid="host-answer">Ответ: ' + escapeHtml(secret.answer) + "</div>";
      if (secret.comment) html += '<div class="muted small">' + escapeHtml(secret.comment) + "</div>";
    }
    if (!isHost && view.phase === "reveal" && q && q.answer) {
      html += '<div class="q-answer">Ответ: ' + escapeHtml(q.answer) + "</div>";
    }
    if (view.current && view.current.typedAnswer && isHost) {
      html += '<div class="muted">Игрок написал: ' + escapeHtml(view.current.typedAnswer) + "</div>";
    }
    html += "</div>";
    return html;
  }

  function renderHome() {
    const params = new URLSearchParams(location.search);
    const preRoom = (params.get("room") || "").toUpperCase();
    const lastHost = localStorage.getItem("svoyak.lastHostRoom");
    $view.innerHTML =
      '<div class="home-grid">' +
      '<div class="card"><h1>Ведущий</h1><p class="muted">Создайте комнату и отправьте код друзьям.</p>' +
      '<div class="stack" style="margin-top:12px">' +
      "<label>Пак вопросов</label>" +
      '<select id="packSelect" data-testid="pack-select">' +
      '<option value="classic">Вечерняя классика</option>' +
      '<option value="nauka">Наука и вокруг</option>' +
      "</select>" +
      '<label class="btn ghost file-btn">Загрузить свой JSON или .siq<input type="file" id="packFile" accept=".json,.siq,application/json"></label>' +
      '<button class="btn gold wide" id="createBtn" data-testid="create-room">Создать комнату</button>' +
      (lastHost
        ? '<button class="btn ghost wide" id="resumeBtn" data-testid="resume-host">Продолжить игру ' +
          escapeHtml(lastHost) +
          "</button>"
        : "") +
      "</div></div>" +
      '<div class="card"><h1>Игрок</h1><p class="muted">Введите код и имя. Играть лучше с включённым звуком связи — отвечаете голосом, ведущий ставит баллы.</p>' +
      '<div class="stack" style="margin-top:12px">' +
      "<label>Код комнаты</label>" +
      '<input type="text" id="roomInput" data-testid="room-input" maxlength="8" value="' +
      escapeHtml(preRoom) +
      '" placeholder="ABCDE">' +
      "<label>Ваше имя</label>" +
      '<input type="text" id="nickInput" data-testid="nick-input" maxlength="24" value="' +
      escapeHtml(store.nickname) +
      '" placeholder="Например, Маша">' +
      '<button class="btn wide" id="joinBtn" data-testid="join-room">Войти</button>' +
      "</div></div></div>" +
      (store.error ? '<div class="error">' + escapeHtml(store.error) + "</div>" : "") +
      '<div class="card"><h2>Как играть</h2><p class="muted">Ведущий открывает вопрос, читает его и открывает кнопку. Кто первый нажал — отвечает. Верно: плюс цена, неверно: минус и кнопка снова открыта для остальных. Есть «кот в мешке», аукцион и финал со ставками.</p></div>';

    document.getElementById("packSelect").onchange = (e) => {
      store.packChoice = e.target.value;
      store.localPack = null;
    };
    document.getElementById("packFile").onchange = onPackFile;
    document.getElementById("createBtn").onclick = createRoom;
    const resume = document.getElementById("resumeBtn");
    if (resume) resume.onclick = resumeHost;
    document.getElementById("joinBtn").onclick = () => {
      joinRoom(document.getElementById("roomInput").value, document.getElementById("nickInput").value);
    };
  }

  async function onPackFile(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      let pack;
      if (/\.siq$/i.test(file.name)) pack = await SvoyakSiq.importSiq(file);
      else pack = JSON.parse(await file.text());
      store.localPack = Engine.normalizePack(pack);
      store.error = "";
      alert("Пак загружен: " + store.localPack.name);
    } catch (err) {
      store.error = "Не удалось прочитать пак: " + err.message;
      render();
    }
  }

  function renderLobby(view, isHost) {
    const url = shareUrl();
    let html = '<div class="card">';
    html += "<h1>Комната</h1>";
    html += '<div class="code-xl" data-testid="room-code">' + escapeHtml(store.room) + "</div>";
    html += '<p class="muted" style="text-align:center">Пак: ' + escapeHtml(view.packName || "") + "</p>";
    html += '<p class="small">Ссылка для игроков:<br><a class="linkish" href="' + escapeHtml(url) + '">' + escapeHtml(url) + "</a></p>";
    html += '<button class="btn ghost small" id="copyLink">Скопировать ссылку</button>';
    html += "</div>";
    html += '<div class="card"><h2>Игроки</h2><div class="players-list" data-testid="lobby-players">';
    (view.players || []).forEach((p) => {
      html +=
        '<div class="player-line"><span>' +
        escapeHtml(p.nickname) +
        (p.connected ? "" : " · нет связи") +
        "</span>" +
        (isHost ? '<button class="btn small ghost" data-kick="' + p.id + '">убрать</button>' : "") +
        "</div>";
    });
    if (!(view.players || []).length) html += '<div class="muted">Ждём игроков…</div>';
    html += "</div>";
    if (isHost) {
      html +=
        '<div class="stack" style="margin-top:12px">' +
        '<label class="btn ghost file-btn">Сменить пак (JSON / .siq)<input type="file" id="packFile" accept=".json,.siq"></label>' +
        '<button class="btn gold wide" id="startBtn" data-testid="start-game">Начать игру</button></div>';
    } else {
      html += '<p class="muted" style="margin-top:10px">Ждём, пока ведущий начнёт игру.</p>';
    }
    html += "</div>";
    $view.innerHTML = html;
    document.getElementById("copyLink").onclick = async () => {
      try {
        await navigator.clipboard.writeText(url);
      } catch (e) {
        prompt("Ссылка", url);
      }
    };
    $view.querySelectorAll("[data-kick]").forEach((btn) => {
      btn.onclick = () => hostAction({ type: "kick", playerId: btn.getAttribute("data-kick") });
    });
    const start = document.getElementById("startBtn");
    if (start) start.onclick = () => hostAction({ type: "start" });
    const pf = document.getElementById("packFile");
    if (pf) {
      pf.onchange = async (ev) => {
        await onPackFile(ev);
        if (store.localPack) hostAction({ type: "loadPack", pack: store.localPack });
      };
    }
  }

  function renderPlay(view, isHost) {
    const mine = me(view);
    const canPick =
      view.phase === "board" && (isHost || (mine && mine.id === view.chooserId));
    let html = "";
    if (!isHost && !store.hostOnline) {
      html += '<div class="banner">Ведущий переподключается. Подождите, счёт сохранится.</div>';
    }
    html += renderScores(view);
    html += '<div class="muted small" style="margin-bottom:8px">' + escapeHtml(view.roundName || "") +
      (view.chooserId
        ? " · выбирает " + escapeHtml(((view.players || []).find((p) => p.id === view.chooserId) || {}).nickname || "")
        : "") +
      "</div>";

    html += '<div class="layout-play"><div>';
    if (view.phase === "board" || view.phase === "lobby") html += renderBoard(view, canPick);
    if (view.phase !== "board" && view.phase !== "final_elim" && view.phase !== "final_wager" && view.phase !== "final_write" && view.phase !== "final_check" && view.phase !== "over") {
      html += questionHtml(view, isHost);
      html += timerHtml(view);
    }
    html += renderPhaseBody(view, isHost, mine);
    html += "</div><div>";
    if (isHost) html += renderHostPanel(view);
    html += "</div></div>";

    if (!isHost && view.phase === "buzzing") {
      const locked = view.buzzLock && view.buzzLock[store.playerId];
      html +=
        '<div class="buzzer-wrap"><button class="buzzer" id="buzzBtn" data-testid="buzzer" ' +
        (view.buzzerOpen && !locked ? "" : "disabled") +
        ">" +
        (locked ? "ВЫ УЖЕ ОТВЕЧАЛИ" : view.buzzerOpen ? "ЖАТЬ!" : "ЖДИТЕ") +
        "</button></div>";
    } else if (!isHost && view.phase === "answering" && view.buzzedId === store.playerId) {
      html +=
        '<div class="card"><label>Можно написать ответ</label><input type="text" id="typedAns" data-testid="typed-answer" placeholder="Ваш ответ">' +
        '<button class="btn wide" id="sendAns" style="margin-top:8px">Отправить ведущему</button></div>';
    } else if (!isHost && view.phase === "answering") {
      const who = (view.players || []).find((p) => p.id === view.buzzedId);
      html += '<div class="banner" data-testid="answering-banner">Отвечает ' + escapeHtml(who ? who.nickname : "игрок") + "</div>";
    }

    $view.innerHTML = html;
    bindPlay(view, isHost);
  }

  function renderPhaseBody(view, isHost, mine) {
    let html = "";
    if (view.phase === "cat_pass" && view.cat) {
      const from = (view.players || []).find((p) => p.id === view.cat.fromId);
      html += '<div class="card" data-testid="cat-pass"><h2>Кот в мешке</h2>';
      html += "<p>Открыл: " + escapeHtml(from ? from.nickname : "") + ". Нужно передать вопрос другому игроку.</p>";
      if (isHost || (mine && mine.id === view.cat.fromId)) {
        html += '<div class="stack">';
        (view.players || []).forEach((p) => {
          if (p.id === view.cat.fromId && view.players.length > 1) return;
          html +=
            '<button class="btn" data-pass="' +
            p.id +
            '" data-testid="pass-to-' +
            escapeHtml(p.nickname) +
            '">Передать: ' +
            escapeHtml(p.nickname) +
            "</button>";
        });
        html += "</div>";
      } else html += '<p class="muted">Ждём, кому передадут кота.</p>';
      html += "</div>";
    }
    if (view.phase === "auction" && view.auction) {
      const turn = (view.players || []).find((p) => p.id === view.auction.turnId);
      const high = (view.players || []).find((p) => p.id === view.auction.highId);
      html += '<div class="card" data-testid="auction"><h2>Аукцион</h2>';
      html += "<p>Ход: <b>" + escapeHtml(turn ? turn.nickname : "—") + "</b></p>";
      html +=
        "<p>Текущая ставка: <b>" +
        (view.auction.highBid || "нет") +
        "</b>" +
        (high ? " · " + escapeHtml(high.nickname) : "") +
        "</p>";
      html += "<p class='muted'>Минимум сейчас: " + view.auction.minBid + "</p>";
      if (isHost || (mine && mine.id === view.auction.turnId)) {
        html +=
          '<div class="row"><input type="number" id="bidAmt" data-testid="bid-amount" value="' +
          view.auction.minBid +
          '"><button class="btn gold" id="bidBtn" data-testid="bid-btn">Ставка</button>' +
          '<button class="btn" id="allInBtn">Ва-банк</button>' +
          '<button class="btn ghost" id="passBid" data-testid="pass-bid">Пас</button></div>';
      }
      html += "</div>";
    }
    if (view.phase === "reveal") {
      html += '<div class="banner">Вопрос закрыт. Можно возвращаться к табло.</div>';
      if (isHost) html += '<button class="btn gold wide" id="nextCell" data-testid="next-cell">К табло</button>';
    }
    if (view.phase === "final_elim" && view.final) {
      html += renderFinalElim(view, isHost, mine);
    }
    if ((view.phase === "final_wager" || view.phase === "final_write" || view.phase === "final_check") && view.final) {
      html += renderFinalPlay(view, isHost, mine);
    }
    if (view.phase === "over") {
      html += '<div class="card" data-testid="game-over"><h1>Игра окончена</h1>';
      const ranked = (view.players || []).slice().sort((a, b) => b.score - a.score);
      ranked.forEach((p, i) => {
        html += "<p>" + (i + 1) + ". " + escapeHtml(p.nickname) + " — <b>" + p.score + "</b></p>";
      });
      if (isHost) html += '<button class="btn gold wide" id="againBtn">Новая игра в этой комнате</button>';
      html += "</div>";
    }
    return html;
  }

  function renderFinalElim(view, isHost, mine) {
    const elimId = view.final.currentElimId;
    const elim = (view.players || []).find((p) => p.id === elimId);
    let html = '<div class="card" data-testid="final-elim"><h2>Финал: уберите тему</h2>';
    html += "<p>Сейчас убирает: <b>" + escapeHtml(elim ? elim.nickname : "—") + "</b></p>";
    html += '<div class="final-themes">';
    view.final.themes.forEach((t) => {
      const can = !t.eliminated && (isHost || (mine && mine.id === elimId));
      html +=
        '<button class="final-theme' +
        (t.eliminated ? " gone" : "") +
        '" data-elim="' +
        t.id +
        '" data-testid="elim-' +
        escapeHtml(t.name) +
        '" ' +
        (can ? "" : "disabled") +
        ">" +
        escapeHtml(t.name) +
        "</button>";
    });
    html += "</div></div>";
    return html;
  }

  function renderFinalPlay(view, isHost, mine) {
    const th = (view.final.themes || []).find((t) => t.id === view.final.currentThemeId) || view.final.themes.find((t) => !t.eliminated);
    let html = '<div class="card" data-testid="final-play"><h2>Финал · ' + escapeHtml(th ? th.name : "") + "</h2>";
    if (view.phase === "final_wager") {
      html += "<p>Сделайте ставку. Другие игроки её не видят.</p>";
      if (!isHost && mine) {
        const maxW = Math.max(1, mine.score);
        html +=
          '<input type="number" id="wagerAmt" data-testid="wager-amount" min="1" max="' +
          maxW +
          '" value="' +
          maxW +
          '"><button class="btn gold wide" id="wagerBtn" data-testid="wager-btn" style="margin-top:8px">Поставить</button>';
      } else if (isHost) {
        html += "<p class='muted'>Ждём ставки игроков.</p>";
        html += '<button class="btn" id="forceWrite">Открыть вопрос</button>';
      }
    }
    if (view.phase === "final_write" || view.phase === "final_check" || isHost) {
      const text = isHost && view.finalSecret ? view.finalSecret.text : th && th.text;
      if (text) html += '<div class="q-text" data-testid="final-question" style="margin:10px 0">' + escapeHtml(text) + "</div>";
      html += timerHtml(view);
    }
    if (view.phase === "final_write" && !isHost) {
      html +=
        '<textarea id="finalAns" data-testid="final-answer" placeholder="Ваш ответ"></textarea>' +
        '<button class="btn gold wide" id="finalSend" data-testid="final-send" style="margin-top:8px">Ответить</button>';
    }
    if (isHost && view.finalSecret) {
      html += '<div class="q-answer">Ответ: ' + escapeHtml(view.finalSecret.answer) + "</div>";
    }
    if (view.phase === "final_check") {
      html += "<h3>Проверка</h3>";
      (view.players || []).forEach((p) => {
        const ans = isHost || view.phase === "final_check" ? (view.final.answers || {})[p.id] : "";
        const wag = (view.final.wagers || {})[p.id];
        html +=
          '<div class="player-line"><div><b>' +
          escapeHtml(p.nickname) +
          "</b><div class='small'>ставка " +
          wag +
          " · " +
          escapeHtml(ans || "—") +
          "</div></div>";
        if (isHost) {
          html +=
            '<div class="row"><button class="btn ok small" data-final-ok="' +
            p.id +
            '" data-testid="final-ok-' +
            escapeHtml(p.nickname) +
            '">верно</button>' +
            '<button class="btn bad small" data-final-bad="' +
            p.id +
            '">неверно</button></div>';
        }
        html += "</div>";
      });
      if (isHost) html += '<button class="btn gold wide" id="finishFinal" data-testid="finish-final" style="margin-top:10px">Завершить игру</button>';
    }
    html += "</div>";
    return html;
  }

  function renderHostPanel(view) {
    let html = '<div class="card host-panel" data-testid="host-panel"><h2>Пульт ведущего</h2>';
    html += '<div class="host-actions">';
    if (view.phase === "reading") {
      html += '<button class="btn gold" id="unlockBtn" data-testid="unlock-buzzer">Открыть кнопку</button>';
    }
    if (view.phase === "answering") {
      html += '<button class="btn ok" id="correctBtn" data-testid="mark-correct">Верно</button>';
      html += '<button class="btn bad" id="wrongBtn" data-testid="mark-wrong">Неверно</button>';
    }
    html += '<button class="btn ghost" id="skipBtn" data-testid="skip-question">Пропуск</button>';
    html += '<button class="btn ghost" id="endRoundBtn" data-testid="end-round">Конец раунда</button>';
    html += "</div>";
    html += "<h3 style='margin-top:8px'>Счёт</h3>";
    (view.players || []).forEach((p) => {
      html +=
        '<div class="player-line"><span>' +
        escapeHtml(p.nickname) +
        " · " +
        p.score +
        '</span><span class="row">' +
        '<button class="btn small" data-adj="' +
        p.id +
        '" data-d="100">+100</button>' +
        '<button class="btn small ghost" data-adj="' +
        p.id +
        '" data-d="-100">−100</button>' +
        '<button class="btn small ghost" data-chooser="' +
        p.id +
        '">выбор</button></span></div>';
    });
    if (view.phase === "board") html += renderBoard(view, true);
    html += '<div class="log">' + (view.log || []).map((l) => "<div>" + escapeHtml(l.text) + "</div>").join("") + "</div>";
    html += "</div>";
    return html;
  }

  function bindPlay(view, isHost) {
    $view.querySelectorAll(".cell[data-theme]").forEach((btn) => {
      btn.onclick = () => {
        const payload = {
          type: "select",
          themeIndex: Number(btn.getAttribute("data-theme")),
          questionIndex: Number(btn.getAttribute("data-q")),
        };
        if (isHost) hostAction(payload);
        else playerAction(payload);
      };
    });
    $view.querySelectorAll("[data-pass]").forEach((btn) => {
      btn.onclick = () => {
        const payload = { type: "passCat", toId: btn.getAttribute("data-pass") };
        if (isHost) hostAction(payload);
        else playerAction(payload);
      };
    });
    $view.querySelectorAll("[data-elim]").forEach((btn) => {
      btn.onclick = () => {
        const payload = { type: "elimTheme", themeId: btn.getAttribute("data-elim") };
        if (isHost) hostAction(payload);
        else playerAction(payload);
      };
    });
    const buzz = document.getElementById("buzzBtn");
    if (buzz) {
      buzz.onclick = () => {
        const t = Date.now();
        if (t - store.lastBuzzAt < 250) return;
        store.lastBuzzAt = t;
        beep(660, 80);
        playerAction({ type: "buzz" });
      };
    }
    const unlock = document.getElementById("unlockBtn");
    if (unlock) unlock.onclick = () => hostAction({ type: "unlock" });
    const correct = document.getElementById("correctBtn");
    if (correct) correct.onclick = () => hostAction({ type: "correct" });
    const wrong = document.getElementById("wrongBtn");
    if (wrong) wrong.onclick = () => hostAction({ type: "wrong" });
    const skip = document.getElementById("skipBtn");
    if (skip) skip.onclick = () => hostAction({ type: "skip" });
    const endRound = document.getElementById("endRoundBtn");
    if (endRound) endRound.onclick = () => hostAction({ type: "endRound" });
    const nextCell = document.getElementById("nextCell");
    if (nextCell) nextCell.onclick = () => hostAction({ type: "closeQuestion" });
    $view.querySelectorAll("[data-adj]").forEach((btn) => {
      btn.onclick = () => hostAction({ type: "adjust", playerId: btn.getAttribute("data-adj"), delta: Number(btn.getAttribute("data-d")) });
    });
    $view.querySelectorAll("[data-chooser]").forEach((btn) => {
      btn.onclick = () => hostAction({ type: "setChooser", playerId: btn.getAttribute("data-chooser") });
    });
    const bidBtn = document.getElementById("bidBtn");
    if (bidBtn) {
      bidBtn.onclick = () => {
        const amount = Number(document.getElementById("bidAmt").value);
        if (isHost) hostAction({ type: "auctionBid", amount, playerId: view.auction.turnId });
        else playerAction({ type: "auctionBid", amount });
      };
    }
    const passBid = document.getElementById("passBid");
    if (passBid) {
      passBid.onclick = () => {
        if (isHost) hostAction({ type: "auctionPass", playerId: view.auction.turnId });
        else playerAction({ type: "auctionPass" });
      };
    }
    const allInBtn = document.getElementById("allInBtn");
    if (allInBtn) {
      allInBtn.onclick = () => {
        if (isHost) hostAction({ type: "auctionAllIn", playerId: view.auction.turnId });
        else playerAction({ type: "auctionAllIn" });
      };
    }
    const sendAns = document.getElementById("sendAns");
    if (sendAns) {
      sendAns.onclick = () => playerAction({ type: "typedAnswer", text: document.getElementById("typedAns").value });
    }
    const wagerBtn = document.getElementById("wagerBtn");
    if (wagerBtn) {
      wagerBtn.onclick = () => playerAction({ type: "wager", amount: Number(document.getElementById("wagerAmt").value) });
    }
    const forceWrite = document.getElementById("forceWrite");
    if (forceWrite) forceWrite.onclick = () => hostAction({ type: "forceFinalWrite" });
    const finalSend = document.getElementById("finalSend");
    if (finalSend) {
      finalSend.onclick = () => playerAction({ type: "finalAnswer", text: document.getElementById("finalAns").value });
    }
    $view.querySelectorAll("[data-final-ok]").forEach((btn) => {
      btn.onclick = () => hostAction({ type: "markFinal", playerId: btn.getAttribute("data-final-ok"), correct: true });
    });
    $view.querySelectorAll("[data-final-bad]").forEach((btn) => {
      btn.onclick = () => hostAction({ type: "markFinal", playerId: btn.getAttribute("data-final-bad"), correct: false });
    });
    const finishFinal = document.getElementById("finishFinal");
    if (finishFinal) finishFinal.onclick = () => hostAction({ type: "finishFinal" });
    const again = document.getElementById("againBtn");
    if (again) again.onclick = () => hostAction({ type: "backToLobby" });
  }

  function render() {
    if (!store.role) {
      renderHome();
      return;
    }
    const view = currentView();
    if (!view) {
      $view.innerHTML = '<div class="card"><p>Подключаемся к комнате ' + escapeHtml(store.room || "") + "…</p></div>";
      return;
    }
    if (view.phase === "lobby") renderLobby(view, store.role === "host");
    else renderPlay(view, store.role === "host");
  }

  window.addEventListener("beforeunload", () => {
    if (store.role === "player" && store.net) {
      store.net.publishAction({ type: "disconnect", playerId: store.playerId });
    }
    saveHost();
  });

  const params = new URLSearchParams(location.search);
  if (params.get("host") === "1" && params.get("room")) {
    const room = params.get("room").toUpperCase();
    const saved = loadHost(room);
    if (saved && saved.game) {
      store.game = saved.game;
      connect("host", room);
    }
  }
  render();
})();
