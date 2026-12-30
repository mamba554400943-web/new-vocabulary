/* MQTT room transport. Host is the authority; broker only relays messages. */
(function (global) {
  const BROKERS = [
    { name: "EMQX", url: "wss://broker.emqx.io:8084/mqtt" },
    { name: "HiveMQ", url: "wss://broker.hivemq.com:8884/mqtt" },
  ];
  const PREFIX = "svoyak/v1/";

  function topic(room, leaf) {
    return PREFIX + room + "/" + leaf;
  }

  function randomCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let s = "";
    for (let i = 0; i < 5; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
    return s;
  }

  function Net(opts) {
    this.opts = opts || {};
    this.client = null;
    this.broker = null;
    this.room = null;
    this.role = null;
    this.connected = false;
    this._handlers = { state: [], action: [], status: [], presence: [] };
    this._tried = 0;
  }

  Net.prototype.on = function (ev, fn) {
    (this._handlers[ev] || (this._handlers[ev] = [])).push(fn);
  };

  Net.prototype._emit = function (ev, data) {
    (this._handlers[ev] || []).forEach((fn) => {
      try {
        fn(data);
      } catch (e) {
        console.error(e);
      }
    });
  };

  Net.prototype.connect = function (room, role) {
    this.room = String(room || "").toUpperCase();
    this.role = role;
    this._tried = 0;
    this._connectNext();
  };

  Net.prototype._connectNext = function () {
    if (this.client) {
      try {
        this.client.end(true);
      } catch (e) {}
      this.client = null;
    }
    if (this._tried >= BROKERS.length) {
      this.connected = false;
      this._emit("status", { connected: false, error: "Не удалось связаться с сервером синхронизации" });
      return;
    }
    const broker = BROKERS[this._tried++];
    this.broker = broker;
    this._emit("status", { connected: false, connecting: true, broker: broker.name });
    const clientId = "sv_" + this.role + "_" + Math.random().toString(16).slice(2, 10);
    const client = mqtt.connect(broker.url, {
      clientId,
      clean: true,
      reconnectPeriod: 2500,
      connectTimeout: 8000,
      keepalive: 20,
      protocolVersion: 4,
      will:
        this.role === "host"
          ? {
              topic: topic(this.room, "presence"),
              payload: JSON.stringify({ host: false, t: Date.now() }),
              qos: 1,
              retain: true,
            }
          : undefined,
    });
    this.client = client;
    let opened = false;
    const failTimer = setTimeout(() => {
      if (!opened) {
        try {
          client.end(true);
        } catch (e) {}
        this._connectNext();
      }
    }, 9000);

    client.on("connect", () => {
      opened = true;
      clearTimeout(failTimer);
      this.connected = true;
      const r = this.room;
      if (this.role === "host") {
        client.subscribe(topic(r, "action"), { qos: 1 });
        client.publish(
          topic(r, "presence"),
          JSON.stringify({ host: true, t: Date.now() }),
          { qos: 1, retain: true }
        );
      } else {
        client.subscribe(topic(r, "state"), { qos: 1 });
        client.subscribe(topic(r, "presence"), { qos: 1 });
      }
      this._emit("status", { connected: true, broker: broker.name });
    });

    client.on("reconnect", () => {
      this._emit("status", { connected: false, connecting: true, broker: broker.name });
    });

    client.on("close", () => {
      this.connected = false;
      this._emit("status", { connected: false, broker: broker.name });
    });

    client.on("error", (err) => {
      this._emit("status", { connected: false, error: String(err && err.message ? err.message : err), broker: broker.name });
    });

    client.on("message", (t, payload) => {
      let data = null;
      try {
        data = JSON.parse(payload.toString());
      } catch (e) {
        return;
      }
      if (t === topic(this.room, "state")) this._emit("state", data);
      else if (t === topic(this.room, "action")) this._emit("action", data);
      else if (t === topic(this.room, "presence")) this._emit("presence", data);
    });
  };

  Net.prototype.publishState = function (state) {
    if (!this.client || !this.connected) return;
    this.client.publish(topic(this.room, "state"), JSON.stringify(state), { qos: 1, retain: true });
  };

  Net.prototype.publishAction = function (action) {
    if (!this.client || !this.connected) return;
    this.client.publish(topic(this.room, "action"), JSON.stringify(action), { qos: 1, retain: false });
  };

  Net.prototype.publishPresence = function (payload) {
    if (!this.client || !this.connected) return;
    this.client.publish(topic(this.room, "presence"), JSON.stringify(payload), { qos: 1, retain: true });
  };

  Net.prototype.disconnect = function () {
    if (this.role === "host" && this.client && this.connected) {
      try {
        this.client.publish(
          topic(this.room, "presence"),
          JSON.stringify({ host: false, t: Date.now() }),
          { qos: 1, retain: true }
        );
      } catch (e) {}
    }
    if (this.client) {
      try {
        this.client.end(true);
      } catch (e) {}
    }
    this.client = null;
    this.connected = false;
  };

  global.SvoyakNet = { Net, randomCode, BROKERS };
})(window);
