/* Minimal SIGame .siq importer: zip + content.xml, text questions. */
(function (global) {
  function localName(node) {
    return (node.localName || node.nodeName || "").replace(/^.*:/, "");
  }

  function children(el, name) {
    return Array.from(el.childNodes || []).filter((n) => n.nodeType === 1 && localName(n) === name);
  }

  function first(el, name) {
    return children(el, name)[0] || null;
  }

  function textOf(el) {
    return (el && (el.textContent || "")).replace(/\s+/g, " ").trim();
  }

  function collectTextAtoms(questionEl) {
    const bits = [];
    const scenario = first(questionEl, "scenario");
    if (scenario) {
      Array.from(scenario.getElementsByTagName("*")).forEach((n) => {
        if (localName(n) === "atom") {
          const typ = (n.getAttribute("type") || "text").toLowerCase();
          if (typ === "text" || !n.getAttribute("type")) bits.push(textOf(n));
          else if (typ === "say") bits.push(textOf(n));
          else bits.push("[" + typ + "]");
        }
      });
    }
    const params = first(questionEl, "params");
    if (params) {
      children(params, "param").forEach((param) => {
        const pname = (param.getAttribute("name") || "").toLowerCase();
        if (pname && pname !== "question") return;
        Array.from(param.getElementsByTagName("*")).forEach((n) => {
          if (localName(n) === "item") {
            const typ = (n.getAttribute("type") || "text").toLowerCase();
            if (typ === "text" || !n.getAttribute("type")) bits.push(textOf(n));
            else bits.push("[" + typ + "]");
          }
        });
        if (!first(param, "item") && textOf(param) && pname === "question") bits.push(textOf(param));
      });
    }
    return bits.filter(Boolean).join("\n").trim();
  }

  function collectAnswer(questionEl) {
    const right = first(questionEl, "right");
    if (right) {
      const answers = children(right, "answer").map(textOf).filter(Boolean);
      if (answers.length) return answers.join(" / ");
    }
    const params = first(questionEl, "params");
    if (params) {
      const ans = children(params, "param").find((p) => (p.getAttribute("name") || "") === "answer");
      if (ans) {
        const items = Array.from(ans.getElementsByTagName("*"))
          .filter((n) => localName(n) === "item")
          .map(textOf)
          .filter(Boolean);
        if (items.length) return items.join(" / ");
        if (textOf(ans)) return textOf(ans);
      }
    }
    return "";
  }

  function questionType(questionEl) {
    const t = (questionEl.getAttribute("type") || questionEl.getAttribute("typeName") || "").toLowerCase();
    if (t === "cat" || t === "bagcat") return "cat";
    if (t === "auction" || t === "stake") return "auction";
    const params = first(questionEl, "params");
    if (params) {
      const typeParam = children(params, "param").find((p) => (p.getAttribute("name") || "") === "theme");
      if (typeParam && (t === "cat" || questionEl.getAttribute("type") === "cat")) return "cat";
    }
    return "normal";
  }

  function catTheme(questionEl) {
    const params = first(questionEl, "params");
    if (!params) return "";
    const th = children(params, "param").find((p) => (p.getAttribute("name") || "") === "theme");
    return th ? textOf(th) : "";
  }

  function parseContentXml(xml) {
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    if (doc.querySelector("parsererror")) throw new Error("Не удалось разобрать content.xml");
    const pkg = doc.documentElement;
    const name = pkg.getAttribute("name") || "SIGame пак";
    const roundsRoot = first(pkg, "rounds") || pkg;
    const roundEls = children(roundsRoot, "round");
    const rounds = [];
    let final = { themes: [] };
    roundEls.forEach((roundEl, ri) => {
      const rtype = (roundEl.getAttribute("type") || "").toLowerCase();
      const themesRoot = first(roundEl, "themes") || roundEl;
      const themeEls = children(themesRoot, "theme");
      if (rtype === "final" || /финал/i.test(roundEl.getAttribute("name") || "")) {
        themeEls.forEach((themeEl) => {
          const questionsRoot = first(themeEl, "questions") || themeEl;
          const q = children(questionsRoot, "question")[0];
          final.themes.push({
            name: themeEl.getAttribute("name") || "Тема",
            text: q ? collectTextAtoms(q) : "",
            answer: q ? collectAnswer(q) : "",
          });
        });
        return;
      }
      const themes = themeEls.map((themeEl) => {
        const questionsRoot = first(themeEl, "questions") || themeEl;
        const questions = children(questionsRoot, "question").map((q) => ({
          price: Number(q.getAttribute("price") || 0),
          text: collectTextAtoms(q),
          answer: collectAnswer(q),
          type: questionType(q),
          catTheme: catTheme(q),
        }));
        return { name: themeEl.getAttribute("name") || "Тема", questions };
      });
      rounds.push({ name: roundEl.getAttribute("name") || "Раунд " + (ri + 1), themes });
    });
    if (!rounds.length) throw new Error("В паке нет обычных раундов");
    return { name, rounds, final };
  }

  async function importSiq(file) {
    if (!global.JSZip) throw new Error("JSZip не загружен");
    const zip = await global.JSZip.loadAsync(file);
    const entry =
      zip.file("content.xml") ||
      zip.file("Content.xml") ||
      Object.values(zip.files).find((f) => /content\.xml$/i.test(f.name));
    if (!entry) throw new Error("В архиве нет content.xml");
    const xml = await entry.async("string");
    return parseContentXml(xml);
  }

  global.SvoyakSiq = { importSiq, parseContentXml };
})(window);
