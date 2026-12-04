// B9: limites por IP, teto diário de chamadas pagas e concorrência limitada. Tudo em memória.

function createLimiter({ perHour, now = () => Date.now() }) {
  const hits = new Map();
  return {
    take(key) {
      const t = now();
      const list = (hits.get(key) || []).filter((x) => t - x < 3600_000);
      if (list.length >= perHour) {
        hits.set(key, list);
        return false;
      }
      list.push(t);
      hits.set(key, list);
      if (hits.size > 50_000) hits.clear(); // proteção de memória
      return true;
    },
  };
}

// Teto diário (UTC). Ao chegar em 80% e 100%, emite um alerta no log; no teto, só modo determinístico.
function createBudget({ dailyCap, log, now = () => Date.now() }) {
  let day = '';
  let used = 0;
  let alerted = 0;
  const roll = () => {
    const d = new Date(now()).toISOString().slice(0, 10);
    if (d !== day) {
      day = d;
      used = 0;
      alerted = 0;
    }
  };
  return {
    tryConsume() {
      roll();
      if (used >= dailyCap) return false;
      used++;
      const pct = used / dailyCap;
      if (pct >= 1 && alerted < 2) {
        alerted = 2;
        log?.({ event: 'budget_alert', level: 'cap_reached', used, cap: dailyCap });
      } else if (pct >= 0.8 && alerted < 1) {
        alerted = 1;
        log?.({ event: 'budget_alert', level: 'warning_80', used, cap: dailyCap });
      }
      return true;
    },
    get used() {
      roll();
      return used;
    },
  };
}

function createSemaphore(max) {
  let active = 0;
  return {
    tryAcquire() {
      if (active >= max) return null;
      active++;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          active--;
        }
      };
    },
    get active() {
      return active;
    },
  };
}

module.exports = { createLimiter, createBudget, createSemaphore };
