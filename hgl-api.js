/*
 * Huo Guo Lab QR ordering: connection layer (HGL_API)
 * ----------------------------------------------------
 * Every call between the ordering screens and the outside world goes through
 * this file. The screens (index.html) never talk to a server directly.
 *
 * DEMO MODE (default, apiBase: null)
 *   - The menu is read from menu.json next to index.html.
 *   - Orders, payments, order status and membership are simulated in the browser.
 *
 * LIVE MODE
 *   - Set HGL_CONFIG.apiBase, for example 'https://order.example.com/api'
 *     (either edit the default below, or define window.HGL_CONFIG before this file loads).
 *   - Each function then calls the endpoint named in its comment. Paths, request
 *     and response shapes match the IT handoff document
 *     ("Huo Guo Lab QR ordering: IT implementation handoff").
 *   - IT only needs to build the server side. Nothing in index.html has to change.
 *
 * Data shapes used by the screens
 *   Order request  : see buildOrder() in index.html, or the handoff document.
 *   Order response : { id, number, status, payment_status, payment_method, total, earned_points }
 *     status         : 'received' | 'preparing' | 'on_its_way' | 'served' | 'cancelled'
 *     payment_status : 'pending' (pay at cashier) | 'awaiting_payment' | 'paid' | 'failed'
 *   Payment start  : { qr_string?, redirect_url?, expires_at? }
 *   Member         : { id, phone, name, tier, points, vouchers:[{id,code}],
 *                      history:[{d, lines:{'itemId:variant':qty}, all, pts}] }
 */
window.HGL_CONFIG = Object.assign({
  apiBase: null,          // null = demo mode. Live: 'https://<your-domain>/api'
  menuUrl: 'menu.json',   // demo-mode menu file
  pollMs: 5000            // how often order status is checked in live mode
}, window.HGL_CONFIG || {});

window.HGL_API = (function () {
  const C = window.HGL_CONFIG;
  const live = () => !!C.apiBase;
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // One place for HTTP calls in live mode. Member session uses a cookie (credentials: 'include').
  async function call(method, path, body, token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(C.apiBase + path, {
      method, headers, credentials: 'include',
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status + ' on ' + path);
      err.status = res.status;
      try { err.body = await res.json(); } catch (e) { /* not JSON */ }
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  /* ---------------- demo-mode state (browser only) ---------------- */
  const demo = { menu: null, orders: {}, seq: 1040 };
  const MEM_KEY = 'hgl-member';
  const readMem = () => { try { return JSON.parse(localStorage.getItem(MEM_KEY) || 'null'); } catch (e) { return null; } };
  const writeMem = m => { try { m ? localStorage.setItem(MEM_KEY, JSON.stringify(m)) : localStorage.removeItem(MEM_KEY); } catch (e) { /* private mode */ } };
  const REWARDS = { rw1: 150, rw2: 250, rw3: 400 };
  const GOLD = 1000;
  const tierOf = pts => (pts >= GOLD ? 'gold' : 'member');
  function demoLinePrice(key) {
    const m = demo.menu; if (!m) return 0;
    const [id, v] = key.split(':');
    const it = m.items.find(x => x.id === id); if (!it) return 0;
    const va = it.variants.find(x => x.code === (v || 'one')) || it.variants[0];
    return va.price;
  }
  // Order tokens: in live mode the server returns one per order; the demo has none.
  const orderTokens = {};

  return {
    isDemo: () => !live(),

    /** GET /api/menu  ->  menu JSON (schema: see menu.json) */
    async getMenu() {
      if (live()) return call('GET', '/menu');
      const res = await fetch(C.menuUrl, { cache: 'no-cache' });
      if (!res.ok) throw new Error('menu.json ' + res.status);
      demo.menu = await res.json();
      return demo.menu;
    },
    /** Lets the screens hand over the built-in copy of the menu (used when menu.json cannot load, e.g. opened from disk). */
    useFallbackMenu(m) { demo.menu = m; },

    /** GET /api/tables/{token}  ->  { token, name, guests|null, outlet } */
    async getTable(token) {
      if (live()) return call('GET', '/tables/' + encodeURIComponent(token || ''));
      const m = /^T?(\d+)/i.exec(token || '');
      return { token: token || 'demo', name: m ? m[1] : '12', guests: token ? null : 4, outlet: 'Demo outlet' };
    },

    /** POST /api/orders  ->  order response. The server recalculates prices and totals. */
    async createOrder(order) {
      if (live()) {
        const o = await call('POST', '/orders', order);
        if (o.order_token) orderTokens[o.id] = o.order_token;
        return o;
      }
      await wait(400);
      const total = order.client_total; // demo only: a real server must calculate this itself
      const o = {
        id: 'demo-' + Date.now(), number: 'A-' + (demo.seq++), status: 'received',
        payment_method: order.payment_method,
        payment_status: order.payment_method === 'cash' ? 'pending' : 'awaiting_payment',
        total, placed_at: Date.now(), earned_points: 0
      };
      // Demo points: added when the order is placed. Live: the server adds them once the order is PAID.
      const m = readMem();
      if (m && order.member_id === m.id) {
        o.earned_points = Math.floor(total / 1000);
        m.points += o.earned_points; m.tier = tierOf(m.points);
        m.history.unshift({ d: new Date().toISOString(), lines: order.cart_keys, all: total, pts: o.earned_points });
        writeMem(m);
      }
      demo.orders[o.id] = o;
      return { ...o };
    },

    /** POST /api/orders/{id}/payment  { method }  ->  { qr_string?, redirect_url?, expires_at? } */
    async startPayment(orderId, method) {
      if (live()) return call('POST', '/orders/' + orderId + '/payment', { method }, orderTokens[orderId]);
      const o = demo.orders[orderId];
      // Simulated gateway webhook: payment succeeds after a few seconds.
      setTimeout(() => { if (o.payment_status === 'awaiting_payment') o.payment_status = 'paid'; }, method === 'qris' ? 4200 : 2600);
      return method === 'qris' ? { qr_string: 'DEMO-QRIS-' + o.number, expires_at: Date.now() + 15 * 60e3 } : { redirect_url: null };
    },

    /** POST /api/orders/{id}/pay-at-cashier  ->  order response */
    async payAtCashier(orderId) {
      if (live()) return call('POST', '/orders/' + orderId + '/pay-at-cashier', {}, orderTokens[orderId]);
      const o = demo.orders[orderId]; o.payment_method = 'cash'; o.payment_status = 'pending';
      return { ...o };
    },

    /** GET /api/orders/{id}  ->  order response */
    async getOrder(orderId) {
      if (live()) return call('GET', '/orders/' + orderId, undefined, orderTokens[orderId]);
      const o = demo.orders[orderId];
      // Simulated kitchen: preparing at once, on its way after 18 s, served after 32 s.
      const s = (Date.now() - o.placed_at) / 1000;
      o.status = s >= 32 ? 'served' : s >= 18 ? 'on_its_way' : 'preparing';
      return { ...o };
    },

    /**
     * Calls onChange(order) whenever status or payment_status changes. Returns a stop() function.
     * Live: polls GET /api/orders/{id} every pollMs. IT can swap this for
     * GET /api/orders/{id}/events (Server-Sent Events) without touching the screens.
     */
    watchOrder(orderId, onChange) {
      let last = '', stopped = false;
      const tick = async () => {
        if (stopped) return;
        try {
          const o = await this.getOrder(orderId);
          const key = o.status + '|' + o.payment_status;
          if (key !== last) { last = key; onChange(o); }
        } catch (e) { /* network blip: try again next tick */ }
        if (!stopped) setTimeout(tick, live() ? C.pollMs : 1000);
      };
      tick();
      return () => { stopped = true; };
    },

    /* ---------------- membership ---------------- */

    /** POST /api/member/otp  { phone }  (phone without +62, digits only) */
    async sendOtp(phone) {
      if (live()) return call('POST', '/member/otp', { phone: '+62' + phone });
      await wait(300); return { sent: true };
    },

    /** POST /api/member/verify  { phone, code, name, consent }  ->  member (and a session cookie) */
    async verifyOtp({ phone, code, name, consent }) {
      if (live()) return call('POST', '/member/verify', { phone: '+62' + phone, code, name, consent });
      await wait(300);
      if (!/^\d{6}$/.test(code)) throw Object.assign(new Error('bad code'), { status: 400 });
      const lines = { 'ushort:L': 1, bball: 1, vplat: 1, 'enoki:R': 1, efr: 2 };
      const soups = ['mala', 'golden', 'sig'].reduce((a, id) => a + ((demo.menu && (demo.menu.soups.find(s => s.id === id) || {}).price) || 0), 0);
      const all = Object.entries(lines).reduce((a, [k, q]) => a + demoLinePrice(k) * q, 0) + soups;
      const pts = Math.floor(all / 1000);
      const m = {
        id: 'HGL-' + phone.slice(-4) + Math.random().toString(36).slice(2, 4).toUpperCase(),
        phone, name, points: 100 + pts, vouchers: [],
        history: [{ d: new Date(Date.now() - 7 * 864e5).toISOString(), lines, all, pts }]
      };
      m.tier = tierOf(m.points);
      writeMem(m); return m;
    },

    /** GET /api/member/me  ->  member, or null when not logged in */
    async getMember() {
      if (live()) { try { return await call('GET', '/member/me'); } catch (e) { if (e.status === 401) return null; throw e; } }
      return readMem();
    },

    /** POST /api/member/rewards/{id}/redeem  ->  updated member (new voucher first in vouchers) */
    async redeem(rewardId) {
      if (live()) return call('POST', '/member/rewards/' + encodeURIComponent(rewardId) + '/redeem', {});
      const m = readMem(), cost = REWARDS[rewardId];
      if (!m || !cost || m.points < cost) throw Object.assign(new Error('not enough points'), { status: 409 });
      m.points -= cost; m.tier = tierOf(m.points);
      m.vouchers.unshift({ id: rewardId, code: 'HGL-' + Math.random().toString(36).slice(2, 6).toUpperCase() });
      writeMem(m); return m;
    },

    /** POST /api/member/logout */
    async logout() {
      if (live()) return call('POST', '/member/logout', {});
      writeMem(null); return null;
    }
  };
})();
