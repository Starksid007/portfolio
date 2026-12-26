import { config, destinations, shopLocation, stages } from './config.mjs';
import { initialStock, product, stockLimit, unitText } from './catalog.mjs';

export function distanceKm(a, b) {
  const radians = value => value * Math.PI / 180;
  const h = Math.sin(radians(b.lat - a.lat) / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function quote(state, destination = state.destination, cart = state.cart) {
  const dealer = state.dealer;
  const distance = distanceKm(dealer.location, destination);
  const lines = Object.entries(cart).flatMap(([id, quantity]) => product(id) && quantity > 0 ? [{ ...product(id), quantity }] : []);
  const materials = lines.reduce((total, row) => total + row.price * row.quantity, 0);
  const withinRange = distance - config.radiusKm <= 1e-9;
  const short = lines.find(line => line.quantity > (dealer.stock[line.id] ?? 0));
  const reason = !withinRange ? `This site is outside the ${config.radiusKm} km demo delivery area.`
    : !dealer.open ? 'The demo dealer is currently paused.'
    : short ? `The demo dealer cannot supply ${short.romanName}: ${dealer.stock[short.id] ?? 0} ${unitText(short.unit, dealer.stock[short.id] ?? 0)} available.` : '';
  return { distance, withinRange, lines, materials, fee: config.deliveryFee, reason, eligible: !reason };
}

const fixtures = () => {
  const lastWeek = new Date(Date.now() - 2 * 86400000).toISOString();
  const order = (id, status, index, lines) => {
    const destination = destinations[index];
    return { id, status, destination, lines, materials: lines.reduce((sum, line) => sum + product(line.id).price * line.quantity, 0), fee: config.deliveryFee,
      owner: 'sample', name: 'Aarav (sample)', contact: 'Demo contact only', dealerId: status === 'finding' ? null : config.demoDealer,
      events: stages.slice(0, stages.findIndex(([key]) => key === status) + 1).map(([key]) => ({ status: key, at: lastWeek })), declined: false };
  };
  return {
    destination: destinations[0], cart: {}, customer: null, dealerSession: false, application: null, nextOrder: 1050,
    dealer: { name: 'Kaveri Building Supplies', location: shopLocation, open: true, stock: { ...initialStock } },
    orders: [order('SS-1048', 'finding', 0, [{ id: 'cement-opc', quantity: 12 }, { id: 'steel-fe', quantity: 6 }]),
      order('SS-1047', 'packed', 1, [{ id: 'sand-m', quantity: 16 }]),
      order('SS-1046', 'delivered', 0, [{ id: 'aac', quantity: 20 }])],
  };
};

const failure = message => { throw new Error(message); };
const event = status => ({ status, at: new Date().toISOString() });
const find = (state, id) => state.orders.find(order => order.id === id) ?? failure('That order is no longer available.');
const applicationStates = ['draft', 'submitted'];

function apply(state, action, data) {
  switch (action) {
    case 'cart': {
      if (!product(data.id)) failure('Material not found.');
      if (!Number.isSafeInteger(data.delta)) failure('Enter a whole basket quantity.');
      const previous = state.cart[data.id] ?? 0;
      const count = Math.min(stockLimit, Math.max(0, previous + data.delta));
      if (count > previous && count > (state.dealer.stock[data.id] ?? 0)) failure('Not enough stock to add more of this item.');
      if (count) state.cart[data.id] = count; else delete state.cart[data.id];
      return count;
    }
    case 'destination': {
      const site = destinations.find(item => item.id === data.id);
      if (!site) failure('Choose a demo delivery site.');
      state.destination = { ...site, address: data.address?.trim() || site.address };
      return;
    }
    case 'signIn': {
      if (!['customer', 'dealer'].includes(data.role) || !/^[6-9]\d{9}$/.test(data.phone) || data.otp !== config.demoOtp) failure(`Use a 10-digit demo mobile number and code ${config.demoOtp}.`);
      if (data.role === 'dealer') state.dealerSession = true;
      else state.customer = { name: 'Demo customer', contact: 'Demo contact only' };
      return;
    }
    case 'checkout': {
      if (!state.customer) failure('Sign in to place your demo order.');
      const current = quote(state);
      if (!current.eligible || !current.lines.length) failure(current.reason || 'Your basket is empty.');
      const id = `SS-${state.nextOrder++}`;
      state.orders.unshift({ id, status: 'finding', destination: { ...state.destination }, owner: 'customer', ...state.customer,
        lines: current.lines.map(({ id, quantity }) => ({ id, quantity })), materials: current.materials, fee: current.fee, dealerId: null, events: [event('finding')], declined: false });
      state.cart = {};
      return id;
    }
    case 'accept':
    case 'decline': {
      const order = find(state, data.id);
      if (order.status !== 'finding' || order.declined) failure('This offer is no longer available.');
      const current = quote(state, order.destination, Object.fromEntries(order.lines.map(line => [line.id, line.quantity])));
      if (action === 'decline') order.declined = true;
      else {
        if (!current.eligible) failure(current.reason);
        for (const line of current.lines) state.dealer.stock[line.id] -= line.quantity;
        order.dealerId = config.demoDealer;
        order.status = 'assigned';
        order.events.push(event(order.status));
      }
      return order.id;
    }
    case 'advance': {
      const order = find(state, data.id);
      const index = stages.findIndex(([status]) => status === order.status);
      if (order.dealerId !== config.demoDealer || index < 1 || !stages[index + 1] || stages[index + 1][0] !== data.status) failure('This status update is no longer available.');
      order.status = data.status;
      order.events.push(event(order.status));
      return;
    }
    case 'cancel': {
      const order = find(state, data.id);
      if (order.owner !== 'customer' || order.status !== 'finding') failure('This order can no longer be cancelled in the demo.');
      order.status = 'cancelled';
      order.events.push(event('cancelled'));
      return;
    }
    case 'toggleShop': state.dealer.open = !state.dealer.open; return;
    case 'setStock': {
      if (!product(data.id)) failure('Choose a predefined catalog variant.');
      if (!amount(data.count) || data.count > stockLimit) failure(`Enter a whole count between 0 and ${stockLimit}.`);
      state.dealer.stock[data.id] = data.count;
      return data.count;
    }
    case 'saveApplication': {
      if (!state.dealerSession) failure('Sign in as a dealer to save this application.');
      if (state.application?.status === 'submitted') failure('The demo application is already under review.');
      const { name, contact, address, pin, lat, lon, hours, capacity, terms, status } = data;
      if (!applicationStates.includes(status)) failure('Choose Save draft or Submit application.');
      if (status === 'submitted' && (!name?.trim() || !contact?.trim() || !address?.trim() || !/^\d{6}$/.test(pin) || !lat?.trim() || !lon?.trim() || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon)) || Math.abs(Number(lat)) > 90 || Math.abs(Number(lon)) > 180 || !hours?.trim() || !capacity?.trim() || !terms)) failure('Fill in the shop details, coordinates and terms before submitting.');
      state.application = { name, contact, address, pin, lat, lon, hours, capacity, terms, status }; return;
    }
    case 'reset': Object.assign(state, fixtures()); return;
    default: failure('This demo action is not supported.');
  }
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string';
const amount = value => Number.isSafeInteger(value) && value >= 0;
const point = value => record(value) && Number.isFinite(value.lat) && Math.abs(value.lat) <= 90
  && Number.isFinite(value.lon) && Math.abs(value.lon) <= 180;
const site = value => point(value) && ['id', 'name', 'pin', 'address'].every(key => text(value[key]));
const knownStatus = status => status === 'cancelled' || stages.some(([key]) => key === status);
const quantity = value => amount(value) && value > 0 && value <= stockLimit;

function validSnapshot(value) {
  return record(value) && site(value.destination) && record(value.cart)
    && Object.entries(value.cart).every(([id, count]) => product(id) && quantity(count))
    && (value.customer === null || (record(value.customer) && text(value.customer.name) && text(value.customer.contact)))
    && typeof value.dealerSession === 'boolean' && amount(value.nextOrder)
    && (value.application === null || (record(value.application) && applicationStates.includes(value.application.status)))
    && record(value.dealer) && text(value.dealer.name) && point(value.dealer.location)
    && text(value.dealer.location.name) && text(value.dealer.location.pin)
    && typeof value.dealer.open === 'boolean' && record(value.dealer.stock)
    && Object.entries(value.dealer.stock).every(([id, count]) => product(id) && amount(count) && count <= stockLimit)
    && Array.isArray(value.orders) && value.orders.every(order => record(order) && /^SS-\d+$/.test(order.id)
      && knownStatus(order.status) && site(order.destination) && amount(order.materials) && amount(order.fee)
      && Array.isArray(order.lines) && order.lines.every(line => record(line) && product(line.id) && quantity(line.quantity))
      && Array.isArray(order.events) && order.events.every(item => record(item) && knownStatus(item.status)
        && text(item.at) && Number.isFinite(Date.parse(item.at))));
}

export function createDemoService(storage, events) {
  let state = fixtures();
  let cachedRaw;
  function sync() {
    if (!storage) return;
    let raw;
    try { raw = storage.getItem(config.storageKey); } catch { storage = undefined; return; }
    if (raw === cachedRaw) return;
    cachedRaw = raw;
    try {
      const snapshot = JSON.parse(raw);
      if (record(snapshot?.dealer?.stock) && Object.values(snapshot.dealer.stock).some(count => typeof count === 'boolean')) {
        for (const [id, count] of Object.entries(snapshot.dealer.stock)) {
          if (typeof count === 'boolean' && product(id)) snapshot.dealer.stock[id] = count ? (initialStock[id] ?? 0) : 0;
        }
        snapshot.dealer.stock = { ...initialStock, ...snapshot.dealer.stock };
      }
      state = validSnapshot(snapshot) ? snapshot : fixtures();
    } catch { state = fixtures(); }
  }
  return {
    getSnapshot() { sync(); return structuredClone(state); },
    async dispatch(action, data = {}) {
      sync();
      const next = structuredClone(state);
      const result = apply(next, action, data);
      state = next;
      if (storage) {
        try {
          const raw = JSON.stringify(state);
          storage.setItem(config.storageKey, raw);
          cachedRaw = raw;
        } catch { storage = undefined; }
      }
      return result;
    },
    subscribe(listener) {
      const handle = event => { if (storage && (event.key === config.storageKey || event.key === null)) listener(); };
      events?.addEventListener('storage', handle);
      return () => events?.removeEventListener('storage', handle);
    },
  };
}
