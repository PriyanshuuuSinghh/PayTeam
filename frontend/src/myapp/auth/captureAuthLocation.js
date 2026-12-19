// Request location only when the user submits login or registration. A denial,
// missing browser API, or slow permission prompt must never block authentication.
export function captureAuthLocation({ geolocation, timeout = 15_000 } = {}) {
  return new Promise(resolve => {
    let finished = false;
    const finish = value => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeout);
    try {
      const source = geolocation === undefined ? globalThis.navigator?.geolocation : geolocation;
      if (!source) return finish(null);
      source.getCurrentPosition(position => {
        const coords = position?.coords;
        if (!Number.isFinite(coords?.latitude) || Math.abs(coords.latitude) > 90 ||
            !Number.isFinite(coords?.longitude) || Math.abs(coords.longitude) > 180) return finish(null);
        finish({
          latitude: Math.round(coords.latitude * 100) / 100,
          longitude: Math.round(coords.longitude * 100) / 100,
          accuracy: Number.isFinite(coords.accuracy) && coords.accuracy >= 0 ? Math.max(1000, Math.min(1000000, Math.ceil(coords.accuracy / 100) * 100)) : null,
        });
      }, () => finish(null), { enableHighAccuracy: false, maximumAge: 0, timeout });
    } catch { finish(null); }
  });
}

// Send coordinates with the first request if ready. A later reading can
// still be sent with verification or resend for this same OTP challenge.
export function createLocationContext({ geolocation, waitMs = 250 } = {}) {
  let active = null;
  return {
    async capture() {
      const fields = {};
      const ready = captureAuthLocation({ geolocation }).then(location => {
        if (location) fields.location = location;
      });
      let timer;
      await Promise.race([ready, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
      clearTimeout(timer);
      return fields;
    },
    bind(token, fields) {
      active = { token, fields, expiresAt: Date.now() + 300_000 };
    },
    read(token) {
      if (active && Date.now() >= active.expiresAt) active = null;
      return active && active.token === token ? { ...active.fields } : {};
    },
    clear(token) {
      if (token === undefined || active?.token === token) active = null;
    },
  };
}
