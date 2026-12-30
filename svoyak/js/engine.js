/* Host-side game engine for «Своя игра». Pure state transitions, no DOM. */
(function (global) {
  const MAX_PLAYERS = 8;
  const BUZZ_MS = 30000;
  const ANSWER_MS = 25000;
  const AUCTION_MS = 25000;
  const FINAL_WRITE_MS = 60000;

  function uid() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  function clone(x) {
    return JSON.parse(JSON.stringify(x));
  }

  function now() {
    return Date.now();
  }

  function playerById(state, id) {
    return state.players.find((p) => p.id === id) || null;
  }

  function connectedPlayers(state) {
    return state.players.filter((p) => p.connected);
  }

  function activePlayers(state) {
    return state.players.filter((p) => p.connected || p.score !== 0 || p.everJoined);
  }

  function roundPrices(roundIndex) {
    return roundIndex === 0 ? [100, 200, 300, 400, 500] : [200, 400, 600, 800, 1000];
  }

  function minPrice(state) {
    const prices = roundPrices(state.roundIndex);
    return prices[0];
  }

  function maxPrice(state) {
    const prices = roundPrices(state.roundIndex);
    return prices[prices.length - 1];
  }

  function remainingCells(state) {
    let n = 0;
    (state.board || []).forEach((theme) => {
      theme.cells.forEach((c) => {
        if (!c.played) n += 1;
      });
    });
    return n;
  }

  function nextChooser(state, preferredId) {
    if (preferredId && playerById(state, preferredId)) return preferredId;
    const pool = state.players.filter((p) => p.connected);
    if (!pool.length) return state.players[0] ? state.players[0].id : null;
    const sorted = pool.slice().sort((a, b) => a.score - b.score);
    return sorted[0].id;
  }

  function normalizePack(raw) {
    if (!raw || typeof raw !== "object") throw new Error("Пак должен быть JSON-объектом");
    const name = String(raw.name || "Пак без названия").trim();
    const roundsIn = Array.isArray(raw.rounds) ? raw.rounds : [];
    if (roundsIn.length < 1) throw new Error("В паке нужен хотя бы один раунд");
    const rounds = roundsIn.slice(0, 3).map((round, ri) => {
      const prices = Array.isArray(round.prices) && round.prices.length
        ? round.prices.map(Number)
        : roundPrices(ri);
      const themesIn = Array.isArray(round.themes) ? round.themes : [];
      if (!themesIn.length) throw new Error("В раунде нет тем");
      const themes = themesIn.slice(0, 8).map((theme) => {
        const qs = Array.isArray(theme.questions)
          ? theme.questions
          : Array.isArray(theme.cells)
            ? theme.cells
            : [];
        const cells = prices.map((price, qi) => {
          const q = qs[qi] || qs.find((x) => Number(x.price) === price) || {};
          const type = normalizeType(q.type);
          return {
            price: Number(q.price) || price,
            text: String(q.text || q.question || "").trim(),
            answer: String(q.answer || "").trim(),
            comment: String(q.comment || "").trim(),
            type,
            catTheme: String(q.catTheme || q.theme || "").trim(),
            catCost: q.catCost != null ? Number(q.catCost) : null,
          };
        });
        return { name: String(theme.name || "Тема").trim(), cells };
      });
      return {
        name: String(round.name || (ri === 0 ? "Раунд 1" : "Раунд 2")).trim(),
        prices,
        themes,
      };
    });

    let finalThemes = [];
    if (raw.final && Array.isArray(raw.final.themes)) {
      finalThemes = raw.final.themes.map((t) => ({
        name: String(t.name || "Тема").trim(),
        text: String(t.text || t.question || "").trim(),
        answer: String(t.answer || "").trim(),
        comment: String(t.comment || "").trim(),
      }));
    } else if (Array.isArray(raw.final)) {
      finalThemes = raw.final.map((t) => ({
        name: String(t.name || "Тема").trim(),
        text: String(t.text || t.question || "").trim(),
        answer: String(t.answer || "").trim(),
        comment: String(t.comment || "").trim(),
      }));
    }
    if (!finalThemes.length) {
      finalThemes = [{ name: "Финал", text: "Финальный вопрос не задан.", answer: "—" }];
    }
    return { name, rounds, final: { themes: finalThemes } };
  }

  function normalizeType(t) {
    const s = String(t || "normal").toLowerCase();
    if (s === "cat" || s === "bagcat" || s === "кот" || s === "кот в мешке") return "cat";
    if (s === "auction" || s === "stake" || s === "аукцион") return "auction";
    return "normal";
  }

  function buildBoard(round) {
    return round.themes.map((theme) => ({
      name: theme.name,
      cells: theme.cells.map((c) => ({ ...c, played: false })),
    }));
  }

  function createGame(pack, roomCode) {
    const normalized = normalizePack(pack);
    return {
      v: 1,
      room: roomCode,
      packName: normalized.name,
      pack: normalized,
      phase: "lobby",
      roundIndex: 0,
      board: [],
      players: [],
      chooserId: null,
      lastCorrectId: null,
      current: null,
      buzzerOpen: false,
      buzzedId: null,
      buzzLock: {},
      timerEndsAt: 0,
      timerKind: null,
      auction: null,
      cat: null,
      final: null,
      log: [],
      hostNote: "",
      updatedAt: now(),
    };
  }

  function pushLog(state, text) {
    state.log = (state.log || []).concat([{ t: now(), text }]).slice(-40);
  }

  function setTimer(state, ms, kind) {
    state.timerEndsAt = ms ? now() + ms : 0;
    state.timerKind = kind || null;
  }

  function clearQuestion(state) {
    state.current = null;
    state.buzzerOpen = false;
    state.buzzedId = null;
    state.buzzLock = {};
    state.auction = null;
    state.cat = null;
    setTimer(state, 0, null);
  }

  function openBoardOrAdvance(state) {
    clearQuestion(state);
    if (remainingCells(state) > 0) {
      state.phase = "board";
      if (!state.chooserId) state.chooserId = nextChooser(state, state.lastCorrectId);
      return;
    }
    if (state.roundIndex + 1 < state.pack.rounds.length) {
      startRound(state, state.roundIndex + 1);
      return;
    }
    startFinal(state);
  }

  function startRound(state, index) {
    state.roundIndex = index;
    state.board = buildBoard(state.pack.rounds[index]);
    state.phase = "board";
    state.chooserId = nextChooser(state, state.lastCorrectId);
    clearQuestion(state);
    pushLog(state, "Начат " + state.pack.rounds[index].name);
  }

  function startFinal(state) {
    const themes = state.pack.final.themes.map((t, i) => ({
      id: "f" + i,
      name: t.name,
      text: t.text,
      answer: t.answer,
      comment: t.comment || "",
      eliminated: false,
    }));
    const order = state.players
      .slice()
      .sort((a, b) => a.score - b.score || a.nickname.localeCompare(b.nickname, "ru"))
      .map((p) => p.id);
    state.phase = "final_elim";
    state.final = {
      themes,
      remaining: themes.map((t) => t.id),
      elimOrder: order,
      elimIndex: 0,
      currentThemeId: null,
      wagers: {},
      answers: {},
      marks: {},
      submitted: {},
    };
    clearQuestion(state);
    skipElimIfNeeded(state);
    pushLog(state, "Финальный раунд");
  }

  function remainingFinalThemes(state) {
    return state.final.themes.filter((t) => !t.eliminated);
  }

  function skipElimIfNeeded(state) {
    if (!state.final) return;
    while (remainingFinalThemes(state).length > 1 && state.final.elimIndex < state.final.elimOrder.length) {
      const pid = state.final.elimOrder[state.final.elimIndex];
      const p = playerById(state, pid);
      if (p) break;
      state.final.elimIndex += 1;
    }
    if (remainingFinalThemes(state).length <= 1) {
      const last = remainingFinalThemes(state)[0];
      state.final.currentThemeId = last ? last.id : null;
      beginFinalWagers(state);
    }
  }

  function beginFinalWagers(state) {
    state.phase = "final_wager";
    state.final.wagers = {};
    state.final.answers = {};
    state.final.marks = {};
    state.final.submitted = {};
    setTimer(state, 0, null);
    pushLog(state, "Тема финала: " + ((remainingFinalThemes(state)[0] || {}).name || ""));
  }

  function beginFinalWrite(state) {
    state.phase = "final_write";
    setTimer(state, FINAL_WRITE_MS, "final");
  }

  function allWagersIn(state) {
    return state.players.every((p) => state.final.wagers[p.id] != null);
  }

  function allAnswersIn(state) {
    return state.players.every((p) => state.final.submitted[p.id]);
  }

  function currentQuestionPublic(state, forHost) {
    if (!state.current) return null;
    const q = {
      theme: state.current.theme,
      price: state.current.price,
      type: state.current.type,
      text: state.phase === "cat_pass" || state.phase === "auction" ? "" : state.current.text,
      catTheme: state.current.catTheme || "",
      catCost: state.current.catCost,
      showText: !(state.phase === "cat_pass" || (state.phase === "auction" && !state.current.textShown)),
    };
    if (state.phase === "auction") {
      q.text = state.current.textShown ? state.current.text : "";
      q.showText = !!state.current.textShown;
    }
    if (state.phase === "cat_pass") {
      q.text = "";
      q.showText = false;
    }
    if (forHost || state.phase === "reveal" || state.phase === "final_check" || state.phase === "over") {
      q.answer = state.current.answer;
      q.comment = state.current.comment || "";
    }
    if (forHost) {
      q.answer = state.current.answer;
      q.comment = state.current.comment || "";
      q.fullText = state.current.text;
    }
    return q;
  }

  function publicState(state) {
    const forHost = false;
    return snapshot(state, forHost);
  }

  function hostState(state) {
    return snapshot(state, true);
  }

  function snapshot(state, forHost) {
    const players = state.players.map((p) => ({
      id: p.id,
      nickname: p.nickname,
      score: p.score,
      connected: p.connected,
    }));
    const board = (state.board || []).map((theme) => ({
      name: theme.name,
      cells: theme.cells.map((c) => ({
        price: c.price,
        played: c.played,
        type: forHost ? c.type : c.played ? "normal" : "hidden",
      })),
    }));
    const current = currentQuestionPublic(state, forHost);
    const out = {
      v: 1,
      room: state.room,
      packName: state.packName,
      phase: state.phase,
      roundIndex: state.roundIndex,
      roundName:
        state.phase === "over" || state.phase === "final_elim" || state.phase === "final_wager" || state.phase === "final_write" || state.phase === "final_check"
          ? "Финал"
          : state.pack.rounds[state.roundIndex]
            ? state.pack.rounds[state.roundIndex].name
            : "",
      board,
      players,
      chooserId: state.chooserId,
      lastCorrectId: state.lastCorrectId,
      current,
      buzzerOpen: state.buzzerOpen,
      buzzedId: state.buzzedId,
      buzzLock: state.buzzLock,
      timerEndsAt: state.timerEndsAt,
      timerKind: state.timerKind,
      auction: state.auction
        ? {
            turnId: state.auction.turnId,
            highBid: state.auction.highBid,
            highId: state.auction.highId,
            passed: state.auction.passed,
            minBid: state.auction.minBid,
            history: state.auction.history,
          }
        : null,
      cat: state.cat
        ? { fromId: state.cat.fromId, toId: state.cat.toId, stake: state.cat.stake, theme: state.cat.theme }
        : null,
      remaining: remainingCells(state),
      hostNote: state.hostNote || "",
      updatedAt: state.updatedAt,
      log: forHost ? state.log : (state.log || []).slice(-8),
    };
    if (state.final) {
      out.final = {
        themes: state.final.themes.map((t) => ({
          id: t.id,
          name: t.name,
          eliminated: t.eliminated,
          text: state.phase === "final_write" || state.phase === "final_check" || state.phase === "over" || forHost
            ? t.text
            : "",
          answer: forHost || state.phase === "final_check" || state.phase === "over" ? t.answer : "",
        })),
        remaining: state.final.remaining,
        elimOrder: state.final.elimOrder,
        elimIndex: state.final.elimIndex,
        currentElimId:
          state.phase === "final_elim" ? state.final.elimOrder[state.final.elimIndex] || null : null,
        currentThemeId: state.final.currentThemeId,
        wagers: state.phase === "final_check" || state.phase === "over" || forHost ? state.final.wagers : maskOwn(state.final.wagers),
        answers:
          state.phase === "final_check" || state.phase === "over" || forHost
            ? state.final.answers
            : maskSubmitted(state.final.submitted),
        submitted: state.final.submitted,
        marks: forHost || state.phase === "over" ? state.final.marks : {},
      };
      if (!forHost && (state.phase === "final_wager" || state.phase === "final_write")) {
        out.final.wagersPublic = Object.keys(state.final.wagers);
      }
    }
    if (forHost && state.current) {
      out.secret = {
        text: state.current.text,
        answer: state.current.answer,
        comment: state.current.comment || "",
        type: state.current.type,
      };
    }
    if (forHost && state.final && state.final.currentThemeId) {
      const th = state.final.themes.find((t) => t.id === state.final.currentThemeId);
      if (th) out.finalSecret = { text: th.text, answer: th.answer, comment: th.comment || "" };
    }
    return out;
  }

  function maskOwn(obj) {
    const out = {};
    Object.keys(obj || {}).forEach((k) => {
      out[k] = true;
    });
    return out;
  }

  function maskSubmitted(obj) {
    const out = {};
    Object.keys(obj || {}).forEach((k) => {
      if (obj[k]) out[k] = true;
    });
    return out;
  }

  function addOrReconnectPlayer(state, id, nickname) {
    const nick = String(nickname || "").trim().slice(0, 24);
    if (!nick) return { ok: false, error: "Введите имя" };
    let p = playerById(state, id);
    if (p) {
      p.connected = true;
      p.nickname = nick;
      p.everJoined = true;
      pushLog(state, nick + " снова в игре");
      return { ok: true, player: p };
    }
    const sameNick = state.players.find((x) => x.nickname.toLowerCase() === nick.toLowerCase());
    if (sameNick) {
      sameNick.connected = true;
      sameNick.everJoined = true;
      pushLog(state, nick + " переподключился");
      return { ok: true, player: sameNick, reassignedId: sameNick.id };
    }
    if (state.players.length >= MAX_PLAYERS) return { ok: false, error: "В комнате уже 8 игроков" };
    if (state.phase !== "lobby" && state.phase !== "over") {
      // allow late join
    }
    p = { id: id || uid(), nickname: nick, score: 0, connected: true, everJoined: true };
    state.players.push(p);
    pushLog(state, nick + " входит в комнату");
    return { ok: true, player: p };
  }

  function apply(state, action, meta) {
    const a = action || {};
    const type = a.type;
    const isHost = !!(meta && meta.isHost);
    const actorId = isHost && a.playerId ? a.playerId : (meta && meta.playerId) || a.playerId;
    state.updatedAt = now();

    if (type === "join") {
      return addOrReconnectPlayer(state, a.playerId, a.nickname);
    }

    if (type === "disconnect") {
      const p = playerById(state, a.playerId);
      if (p) {
        p.connected = false;
        pushLog(state, p.nickname + " отключился");
      }
      return { ok: true };
    }

    if (type === "kick" && isHost) {
      state.players = state.players.filter((p) => p.id !== a.playerId);
      if (state.chooserId === a.playerId) state.chooserId = nextChooser(state, null);
      return { ok: true };
    }

    if (type === "start" && isHost) {
      if (state.players.length < 1) return { ok: false, error: "Нужен хотя бы один игрок" };
      startRound(state, 0);
      return { ok: true };
    }

    if (type === "loadPack" && isHost) {
      if (state.phase !== "lobby") return { ok: false, error: "Пак можно сменить только в лобби" };
      const pack = normalizePack(a.pack);
      state.pack = pack;
      state.packName = pack.name;
      pushLog(state, "Загружен пак: " + pack.name);
      return { ok: true };
    }

    if (type === "select" && (isHost || actorId === state.chooserId)) {
      if (state.phase !== "board") return { ok: false, error: "Сейчас нельзя выбирать вопрос" };
      const ti = Number(a.themeIndex);
      const qi = Number(a.questionIndex);
      const theme = state.board[ti];
      if (!theme || !theme.cells[qi] || theme.cells[qi].played) return { ok: false, error: "Клетка недоступна" };
      const cell = theme.cells[qi];
      cell.played = true;
      state.current = {
        themeIndex: ti,
        questionIndex: qi,
        theme: theme.name,
        price: cell.price,
        text: cell.text || "Вопрос без текста",
        answer: cell.answer || "—",
        comment: cell.comment || "",
        type: cell.type,
        catTheme: cell.catTheme || theme.name,
        catCost: cell.catCost,
        textShown: cell.type === "normal",
      };
      state.buzzLock = {};
      state.buzzedId = null;
      state.buzzerOpen = false;
      if (cell.type === "cat") {
        state.phase = "cat_pass";
        state.cat = {
          fromId: isHost ? state.chooserId : actorId,
          toId: null,
          stake: cell.price,
          theme: cell.catTheme || theme.name,
        };
        setTimer(state, 0, null);
        pushLog(state, "Кот в мешке: " + (cell.catTheme || theme.name));
      } else if (cell.type === "auction") {
        startAuction(state);
      } else {
        state.phase = "reading";
        setTimer(state, 0, null);
        pushLog(state, theme.name + " за " + cell.price);
      }
      return { ok: true };
    }

    if (type === "passCat" && state.phase === "cat_pass") {
      const fromId = state.cat && state.cat.fromId;
      if (!isHost && actorId !== fromId) return { ok: false, error: "Передать кота может только открывший" };
      const toId = a.toId;
      if (!playerById(state, toId)) return { ok: false, error: "Нет такого игрока" };
      if (toId === fromId && state.players.length > 1) return { ok: false, error: "Нужно отдать кота другому игроку" };
      let stake = Number(a.stake);
      const minS = minPrice(state);
      const maxS = maxPrice(state);
      if (!stake || stake < minS) stake = state.current.price;
      if (stake > maxS) stake = maxS;
      if (stake < minS) stake = minS;
      state.cat.toId = toId;
      state.cat.stake = stake;
      state.current.price = stake;
      state.current.textShown = true;
      state.phase = "reading";
      state.buzzLock = {};
      state.players.forEach((p) => {
        if (p.id !== toId) state.buzzLock[p.id] = true;
      });
      pushLog(state, "Кот передан игроку " + playerById(state, toId).nickname);
      return { ok: true };
    }

    if (type === "unlock" && isHost) {
      if (state.phase !== "reading" && state.phase !== "buzzing") return { ok: false, error: "Сейчас нельзя открыть кнопку" };
      if (state.current && state.current.type === "cat") {
        state.phase = "answering";
        state.buzzedId = state.cat && state.cat.toId;
        state.buzzerOpen = false;
        setTimer(state, ANSWER_MS, "answer");
        return { ok: true };
      }
      if (state.current && state.current.type === "auction") {
        state.phase = "answering";
        state.buzzedId = state.auction && state.auction.highId;
        state.buzzerOpen = false;
        setTimer(state, ANSWER_MS, "answer");
        return { ok: true };
      }
      state.phase = "buzzing";
      state.buzzerOpen = true;
      state.buzzedId = null;
      setTimer(state, BUZZ_MS, "buzz");
      return { ok: true };
    }

    if (type === "buzz") {
      if (!state.buzzerOpen || state.phase !== "buzzing") return { ok: false, error: "Кнопка закрыта" };
      if (state.buzzLock[actorId]) return { ok: false, error: "Вы уже отвечали" };
      const p = playerById(state, actorId);
      if (!p) return { ok: false, error: "Вас нет в комнате" };
      state.buzzerOpen = false;
      state.buzzedId = actorId;
      state.phase = "answering";
      setTimer(state, ANSWER_MS, "answer");
      pushLog(state, p.nickname + " жмёт кнопку");
      return { ok: true };
    }

    if (type === "typedAnswer") {
      if (state.phase !== "answering" || actorId !== state.buzzedId) return { ok: false };
      state.current.typedAnswer = String(a.text || "").slice(0, 200);
      return { ok: true };
    }

    if ((type === "correct" || type === "wrong") && isHost) {
      if (state.phase !== "answering" || !state.buzzedId) return { ok: false, error: "Некого оценивать" };
      const p = playerById(state, state.buzzedId);
      const value = state.current ? state.current.price : 0;
      if (type === "correct") {
        if (p) p.score += value;
        state.lastCorrectId = state.buzzedId;
        state.chooserId = state.buzzedId;
        state.phase = "reveal";
        state.buzzerOpen = false;
        setTimer(state, 0, null);
        pushLog(state, (p ? p.nickname : "") + " +" + value);
      } else {
        if (p) p.score -= value;
        state.buzzLock[state.buzzedId] = true;
        pushLog(state, (p ? p.nickname : "") + " −" + value);
        const catOrAuction = state.current && (state.current.type === "cat" || state.current.type === "auction");
        const anyoneLeft = state.players.some((pl) => !state.buzzLock[pl.id]);
        if (catOrAuction || !anyoneLeft) {
          state.phase = "reveal";
          state.buzzedId = null;
          setTimer(state, 0, null);
        } else {
          state.phase = "buzzing";
          state.buzzerOpen = true;
          state.buzzedId = null;
          setTimer(state, BUZZ_MS, "buzz");
        }
      }
      return { ok: true };
    }

    if (type === "reveal" && isHost) {
      if (!state.current) return { ok: false };
      state.phase = "reveal";
      state.buzzerOpen = false;
      setTimer(state, 0, null);
      return { ok: true };
    }

    if (type === "closeQuestion" && isHost) {
      if (state.phase === "board" || state.phase === "lobby") return { ok: false };
      if (state.current && state.phase !== "reveal") {
        state.phase = "reveal";
        state.buzzerOpen = false;
        setTimer(state, 0, null);
        return { ok: true };
      }
      openBoardOrAdvance(state);
      return { ok: true };
    }

    if (type === "skip" && isHost) {
      if (state.current && state.phase !== "reveal") {
        state.phase = "reveal";
        state.buzzerOpen = false;
        setTimer(state, 0, null);
        return { ok: true };
      }
      openBoardOrAdvance(state);
      return { ok: true };
    }

    if (type === "adjust" && isHost) {
      const p = playerById(state, a.playerId);
      if (!p) return { ok: false };
      p.score += Number(a.delta) || 0;
      return { ok: true };
    }

    if (type === "setScore" && isHost) {
      const p = playerById(state, a.playerId);
      if (!p) return { ok: false };
      p.score = Number(a.score) || 0;
      return { ok: true };
    }

    if (type === "setChooser" && isHost) {
      if (playerById(state, a.playerId)) state.chooserId = a.playerId;
      return { ok: true };
    }

    if (type === "endRound" && isHost) {
      if (state.roundIndex + 1 < state.pack.rounds.length) startRound(state, state.roundIndex + 1);
      else startFinal(state);
      return { ok: true };
    }

    if (type === "auctionBid" && state.phase === "auction") {
      return handleAuctionBid(state, actorId, a, isHost);
    }
    if (type === "auctionPass" && state.phase === "auction") {
      return handleAuctionPass(state, actorId, isHost);
    }
    if (type === "auctionAllIn" && state.phase === "auction") {
      const p = playerById(state, actorId);
      if (!p) return { ok: false };
      return handleAuctionBid(state, actorId, { amount: Math.max(p.score, state.auction.minBid), allIn: true }, isHost);
    }

    if (type === "elimTheme" && state.phase === "final_elim") {
      const expected = state.final.elimOrder[state.final.elimIndex];
      if (!isHost && actorId !== expected) return { ok: false, error: "Сейчас убирает тему другой игрок" };
      const th = state.final.themes.find((t) => t.id === a.themeId);
      if (!th || th.eliminated) return { ok: false, error: "Тема уже убрана" };
      th.eliminated = true;
      state.final.remaining = remainingFinalThemes(state).map((t) => t.id);
      state.final.elimIndex += 1;
      pushLog(state, "Убрана тема «" + th.name + "»");
      skipElimIfNeeded(state);
      return { ok: true };
    }

    if (type === "wager" && state.phase === "final_wager") {
      const p = playerById(state, actorId);
      if (!p) return { ok: false };
      let w = Math.floor(Number(a.amount) || 0);
      const maxW = Math.max(1, p.score);
      if (p.score <= 0) w = 1;
      else {
        if (w < 1) w = 1;
        if (w > maxW) w = maxW;
      }
      state.final.wagers[actorId] = w;
      if (allWagersIn(state)) beginFinalWrite(state);
      return { ok: true };
    }

    if (type === "forceFinalWrite" && isHost && state.phase === "final_wager") {
      state.players.forEach((p) => {
        if (state.final.wagers[p.id] == null) state.final.wagers[p.id] = p.score > 0 ? 1 : 1;
      });
      beginFinalWrite(state);
      return { ok: true };
    }

    if (type === "finalAnswer" && (state.phase === "final_write" || state.phase === "final_wager")) {
      if (state.phase === "final_wager") return { ok: false, error: "Сначала ставка" };
      state.final.answers[actorId] = String(a.text || "").slice(0, 240);
      state.final.submitted[actorId] = true;
      if (allAnswersIn(state)) {
        state.phase = "final_check";
        setTimer(state, 0, null);
      }
      return { ok: true };
    }

    if (type === "forceFinalCheck" && isHost && (state.phase === "final_write" || state.phase === "final_wager")) {
      if (state.phase === "final_wager") {
        state.players.forEach((p) => {
          if (state.final.wagers[p.id] == null) state.final.wagers[p.id] = 1;
        });
      }
      state.players.forEach((p) => {
        if (!state.final.submitted[p.id]) {
          state.final.answers[p.id] = state.final.answers[p.id] || "";
          state.final.submitted[p.id] = true;
        }
      });
      state.phase = "final_check";
      setTimer(state, 0, null);
      return { ok: true };
    }

    if (type === "markFinal" && isHost && state.phase === "final_check") {
      const p = playerById(state, a.playerId);
      if (!p) return { ok: false };
      const wager = state.final.wagers[p.id] || 0;
      const prev = state.final.marks[p.id];
      if (prev === "correct") p.score -= wager;
      if (prev === "wrong") p.score += wager;
      if (a.correct) {
        p.score += wager;
        state.final.marks[p.id] = "correct";
      } else {
        p.score -= wager;
        state.final.marks[p.id] = "wrong";
      }
      return { ok: true };
    }

    if (type === "finishFinal" && isHost && state.phase === "final_check") {
      state.players.forEach((p) => {
        if (!state.final.marks[p.id]) {
          const wager = state.final.wagers[p.id] || 0;
          p.score -= wager;
          state.final.marks[p.id] = "wrong";
        }
      });
      state.phase = "over";
      setTimer(state, 0, null);
      pushLog(state, "Игра окончена");
      return { ok: true };
    }

    if (type === "timeout" && isHost) {
      if (state.phase === "buzzing") {
        state.phase = "reveal";
        state.buzzerOpen = false;
        setTimer(state, 0, null);
        pushLog(state, "Время на кнопку вышло");
      } else if (state.phase === "answering") {
        return apply(state, { type: "wrong" }, { isHost: true });
      } else if (state.phase === "final_write") {
        return apply(state, { type: "forceFinalCheck" }, { isHost: true });
      } else if (state.phase === "auction") {
        const turnId = state.auction && state.auction.turnId;
        if (turnId) return handleAuctionPass(state, turnId, true);
      }
      return { ok: true };
    }

    if (type === "backToLobby" && isHost) {
      const players = state.players;
      const room = state.room;
      const pack = state.pack;
      const fresh = createGame(pack, room);
      fresh.players = players.map((p) => ({ ...p, score: 0 }));
      Object.assign(state, fresh);
      return { ok: true };
    }

    return { ok: false, error: "Неизвестное действие" };
  }

  function startAuction(state) {
    const nominal = state.current.price;
    const order = state.players.map((p) => p.id);
    state.phase = "auction";
    state.current.textShown = false;
    state.auction = {
      turnId: order[0] || null,
      highBid: 0,
      highId: null,
      passed: {},
      minBid: nominal,
      nominal,
      order,
      history: [],
      openIndex: 0,
    };
    setTimer(state, AUCTION_MS, "auction");
    pushLog(state, "Аукцион, номинал " + nominal);
  }

  function auctionActiveIds(state) {
    return state.players.filter((p) => !state.auction.passed[p.id]).map((p) => p.id);
  }

  function nextAuctionTurn(state) {
    const active = auctionActiveIds(state);
    if (active.length <= 1) {
      finishAuction(state);
      return;
    }
    const order = state.auction.order;
    let idx = order.indexOf(state.auction.turnId);
    for (let i = 0; i < order.length; i++) {
      idx = (idx + 1) % order.length;
      const id = order[idx];
      if (!state.auction.passed[id]) {
        state.auction.turnId = id;
        setTimer(state, AUCTION_MS, "auction");
        return;
      }
    }
    finishAuction(state);
  }

  function finishAuction(state) {
    let winner = state.auction.highId;
    let bid = state.auction.highBid;
    if (!winner) {
      winner = state.chooserId || (state.players[0] && state.players[0].id);
      bid = state.auction.nominal;
    }
    state.auction.highId = winner;
    state.auction.highBid = bid;
    state.current.price = bid;
    state.current.textShown = true;
    state.phase = "reading";
    state.buzzedId = winner;
    state.buzzLock = {};
    state.players.forEach((p) => {
      if (p.id !== winner) state.buzzLock[p.id] = true;
    });
    setTimer(state, 0, null);
    const w = playerById(state, winner);
    pushLog(state, "Аукцион выиграл " + (w ? w.nickname : "") + " за " + bid);
  }

  function handleAuctionBid(state, actorId, a, isHost) {
    if (!isHost && actorId !== state.auction.turnId) return { ok: false, error: "Сейчас ход другого игрока" };
    const p = playerById(state, actorId);
    if (!p) return { ok: false };
    let amount = Math.floor(Number(a.amount) || 0);
    const maxBid = Math.max(p.score, state.auction.nominal);
    const minNeed = state.auction.highBid ? state.auction.highBid + 1 : state.auction.nominal;
    if (a.allIn) amount = Math.max(p.score, minNeed);
    if (amount < minNeed) return { ok: false, error: "Ставка слишком маленькая" };
    if (amount > maxBid && amount !== p.score) return { ok: false, error: "Нельзя ставить больше своей суммы" };
    if (p.score < state.auction.nominal && amount !== p.score && amount !== state.auction.nominal) {
      // all-in allowed
    }
    state.auction.highBid = amount;
    state.auction.highId = actorId;
    state.auction.minBid = amount + 1;
    state.auction.history.push({ id: actorId, amount });
    // ва-банк / all-in that others cannot beat if amount >= everyone else's max
    const othersMax = state.players
      .filter((x) => x.id !== actorId)
      .reduce((m, x) => Math.max(m, Math.max(x.score, 0)), 0);
    if (amount > othersMax && amount >= state.auction.nominal) {
      finishAuction(state);
      return { ok: true };
    }
    nextAuctionTurn(state);
    return { ok: true };
  }

  function handleAuctionPass(state, actorId, isHost) {
    if (!isHost && actorId !== state.auction.turnId) return { ok: false, error: "Сейчас ход другого игрока" };
    if (state.auction.highId === actorId && auctionActiveIds(state).length > 1) {
      // leader usually doesn't pass unless others still in; allow pass = leave
    }
    state.auction.passed[actorId] = true;
    const active = auctionActiveIds(state);
    if (active.length <= 1) {
      finishAuction(state);
      return { ok: true };
    }
    nextAuctionTurn(state);
    return { ok: true };
  }

  function tick(state) {
    if (state.timerEndsAt && now() >= state.timerEndsAt) {
      apply(state, { type: "timeout" }, { isHost: true });
      return true;
    }
    return false;
  }

  global.SvoyakEngine = {
    MAX_PLAYERS,
    createGame,
    apply,
    tick,
    publicState,
    hostState,
    normalizePack,
    uid,
    remainingCells,
  };
})(typeof window !== "undefined" ? window : globalThis);
