import { config, money, stages } from './config.mjs';
import { catalog, categories, product, stockLimit, stockOptions, unitText } from './catalog.mjs';
import { quote } from './service.mjs';
import { attr, button, empty, esc, heading, icon, label, lines, status } from './ui.mjs';

const tabs = [ ['offers','inbox','Order offers','Offers'], ['fulfillment','truck','Fulfillment','Delivery'], ['inventory','box','Availability','Stock'], ['onboarding','shop','Register a shop','Register'] ];
const offers = state => state.orders.filter(order => order.status === 'finding' && !order.declined && offerQuote(state, order).eligible);
const assigned = state => state.orders.filter(order => order.dealerId === config.demoDealer);
const offerQuote = (state, order) => quote(state, order.destination, Object.fromEntries(order.lines.map(item => [item.id, item.quantity])));

export function dealerPage(state, page) {
  return `<div class="dealer-shell"><aside class="dealer-nav"><div class="dealer-identity">${icon('shop', 22)}<div><strong>${esc(state.dealer.name)}</strong><small>${esc(state.dealer.location.name)} · ${esc(state.dealer.location.pin)}</small></div></div><nav class="dealer-links" aria-label="Dealer navigation">${tabs.map(([id, glyph, title, short]) => `<a href="#/dealer/${id}" ${page === id ? 'aria-current="page"' : ''}>${icon(glyph, 20)}<span class="dealer-tab-wide">${esc(title)}</span><span class="dealer-tab-phone">${esc(short)}</span>${id === 'offers' ? `<b class="nav-count" aria-hidden="true">${offers(state).length}</b><span class="sr">, ${offers(state).length} available</span>` : ''}</a>`).join('')}</nav></aside><div class="dealer-main">${({ offers:offerPage, fulfillment, inventory, onboarding })[page](state)}</div></div>`;
}

function offerPage(state) {
  const incoming = offers(state);
  const active = assigned(state).filter(order => order.status !== 'delivered');
  return `<div class="dealer-banner"><div>${label('DEALER WORKSPACE')}<h1>Order desk</h1><p>${esc(state.dealer.name)} · ${config.radiusKm} km service radius</p></div><button class="shop-toggle" data-action="toggleShop" aria-pressed="${state.dealer.open}"><i class="${state.dealer.open ? 'on' : ''}"></i>${state.dealer.open ? 'Open for orders' : 'Orders paused'}</button></div>
  <div class="dealer-metrics"><div><span>New offers</span><strong>${incoming.length}</strong></div><div><span>Active</span><strong>${active.length}</strong></div><div><span>Delivered</span><strong>${assigned(state).filter(order => order.status === 'delivered').length}</strong></div></div><section class="offer-section"><div class="section-top"><div>${label('LIVE DEMO INBOX')}<h2>Incoming offers</h2></div><span class="tag quiet">${incoming.length} available</span></div>
  ${incoming.length ? incoming.map(order => `<article class="panel offer"><div class="section-top"><div><h3>${order.id}</h3><p class="muted">${icon('pin',16)} ${esc(order.destination.name)} · ${offerQuote(state, order).distance.toFixed(1)} km from shop</p></div><span class="tag good">New offer</span></div>${lines(order)}<div class="offer-bottom"><span><small>Collect for materials</small><strong>${money(order.materials)}</strong></span><div class="buttons">${button('Decline', 'decline', { type:'secondary', id:order.id })}${button('Accept order', 'accept', { id:order.id, glyph:'arrow' })}</div></div></article>`).join('') : empty('inbox', state.dealer.open ? 'No offers right now' : 'Your shop is paused', state.dealer.open ? 'A customer order within range will appear here.' : 'Open the shop to see eligible orders.')}</section>`;
}

function fulfillment(state) {
  const orders = assigned(state);
  return `${heading('DEALER / ORDERS', 'Fulfillment', 'Pack, dispatch and confirm delivery for the orders you accepted.')}${orders.length ? `<div class="offer-section">${orders.map(order => {
    const next = stages[stages.findIndex(([key]) => key === order.status) + 1]?.[0];
    return `<article class="panel offer"><div class="section-top"><h3>${order.id}</h3>${status(order)}</div><div class="assigned-site"><strong>${esc(order.name)}</strong><span>${esc(order.destination.address)}</span></div>${lines(order)}<div class="offer-bottom"><span><small>${order.status === 'delivered' ? 'Materials collected (demo)' : 'Collect at delivery'}</small><strong>${money(order.materials)}</strong></span>${next ? button({ packed:'Mark packed', out:'Mark out for delivery', delivered:'Confirm delivery & collection' }[next], 'advance', { id:order.id, glyph:'check', extra:`data-next="${next}"` }) : ''}</div></article>`;
  }).join('')}</div>` : empty('box', 'Nothing to fulfill yet', 'Accept an offer to see it here.')}`;
}

function inventory(state) {
  const items = catalog.filter(({id}) => Object.hasOwn(state.dealer.stock, id));
  return `${heading('DEALER / INVENTORY', 'Stock', 'Manage the available count of each material variant.')}
    <section class="panel inventory stock-panel" aria-labelledby="stock-title">
      <header class="section-top stock-toolbar"><h2 id="stock-title">Stock on hand</h2>${button('Add stock', 'stockEditor', { glyph:'plus' })}</header>
      ${items.length ? items.map(item => {
        const count = state.dealer.stock[item.id];
        return `<div class="stock-row"><span class="stock-item"><strong>${esc(item.romanName)}</strong><small>${esc(item.brand)}${item.name !== item.romanName ? ` · ${esc(item.name)}` : ''}<br>${esc(item.spec)}</small></span><div class="stock-actions"><span class="tag ${count ? 'good' : 'quiet'}">${count.toLocaleString(config.locale)} ${esc(unitText(item.unit,count))}</span>${button('Edit', 'stockEditor', { type:'secondary', id:item.id, extra:`aria-label="Edit stock for ${attr(`${item.romanName}${item.name !== item.romanName ? `, ${item.name}` : ''}, ${item.brand}, ${item.spec}`)}"` })}</div></div>`;
      }).join('') : '<p class="muted">No stock added yet.</p>'}
    </section>`;
}

const option = (value, title, selected) => `<option value="${attr(value)}" ${value === selected ? 'selected' : ''}>${esc(title)}</option>`;
const setOptions = (select, choices, placeholder, selected = '') => {
  select.innerHTML = option('',placeholder,selected) + choices.map(([value, title]) => option(value,title,selected)).join('');
  select.disabled = !choices.length;
};

export function stockDialog(id) {
  const material = categories.filter(item => item.id !== 'all').map(item => option(item.id, item.roman === item.name ? item.roman : `${item.roman} (${item.name})`, '')).join('');
  return `${label('DEALER / STOCK')}<h2 id="dialog-title">${id ? 'Edit stock' : 'Add stock'}</h2>
    <form id="stock-form">
      <label class="field">Material<select name="category" required autofocus>${option('','Select material','')}${material}</select></label>
      <div class="form-grid">
        <label class="field">Brand / supplier<select name="brand" required disabled></select></label>
        <label class="field">Type / grade<select name="type" required disabled></select></label>
      </div>
      <label class="field">Size / pack<select name="sku" required disabled></select></label>
      <label class="field"><span id="count-title">Available count</span><input type="number" name="count" required inputmode="numeric" min="0" max="${stockLimit}" step="1" disabled></label>
      <button class="btn primary" type="submit" disabled>Save stock ${icon('check',17)}</button>
    </form>`;
}

export function updateStockPicker(form, state, changed = '', initialId) {
  const get = key => form.elements.namedItem(key);
  const item = product(initialId);
  const category = get('category'), brand = get('brand'), type = get('type'), variant = get('sku'), count = get('count');
  if (item) category.value = item.category;
  if (item || changed === '' || changed === 'category') {
    setOptions(brand, stockOptions({ category:category.value }).brands.map(text => [text,text]), 'Select brand / supplier', item?.brand);
  }
  if (item || changed !== 'sku') {
    const picks = stockOptions({ category:category.value, brand:brand.value });
    if (item || changed !== 'type') setOptions(type, picks.types.map(text => [text,text]), 'Select type / grade', item?.type);
    setOptions(variant, stockOptions({ category:category.value, brand:brand.value, type:type.value }).variants.map(row => [row.id,row.spec]), 'Select size / pack', item?.id);
  }
  const picked = product(variant.value);
  count.value = picked && Object.hasOwn(state.dealer.stock,picked.id) ? state.dealer.stock[picked.id] : '';
  count.disabled = !picked;
  form.querySelector('#count-title').textContent = picked ? `Available count (${unitText(picked.unit,0)})` : 'Available count';
  form.querySelector('button[type="submit"]').disabled = !picked;
}

function onboarding(state) {
  const application = state.application ?? {};
  if (!state.dealerSession) return `${heading('DEALER / ONBOARDING', 'Register your shop', 'Add your shop’s details and dispatch location for verification.')}${empty('shop', 'Start with mobile sign-in', 'Use a fictional number and demo OTP. No SMS will be sent.', button('Sign in as a dealer', 'dealerLogin', { glyph:'arrow' }))}`;
  if (application.status === 'submitted') return `${heading('DEALER / ONBOARDING', 'Shop application', 'Track your registration before you start receiving orders.')}<div class="panel application-status"><span class="tag good">Submitted for review</span><h2>${esc(application.name)}</h2><p>${esc(application.address)} · ${esc(application.pin)}</p><p class="muted">Your new shop is not active yet. The sample shop in Order Desk is separate and stays available for the demo.</p></div>`;
  const input = (key, title, placeholder = '', extra = '') => `<label class="field">${esc(title)}<input name="${key}" value="${attr(application[key])}" placeholder="${attr(placeholder)}" maxlength="120" ${extra}></label>`;
  return `${heading('DEALER / ONBOARDING', 'Register your shop', `Your verified dispatch location is the center of your ${config.radiusKm} km service area.`)}<form id="application-form" class="panel form-panel"><div class="section-top"><h2>Business details</h2>${application.status ? '<span class="tag quiet">Draft saved</span>' : ''}</div><p class="muted">Use fictional details for this demo.</p><div class="form-grid">${input('name', 'Shop name', 'Example Building Supplies', 'required')}${input('contact', 'Contact name', 'Demo owner', 'required')}</div><h3>Dispatch location</h3>${input('address', 'Dispatch address', 'Plot 12, Banashankari', 'required')}<div class="form-grid">${input('pin', 'PIN code', '560085', 'required inputmode="numeric" pattern="[0-9]{6}"')}${input('hours', 'Delivery hours', '9:00 am to 6:00 pm', 'required')}${input('lat', 'Map pin latitude', '12.925', 'required type="number" step="any" min="-90" max="90"')}${input('lon', 'Map pin longitude', '77.551', 'required type="number" step="any" min="-180" max="180"')}</div>${input('capacity','Delivery capacity', 'Mini truck, up to 1 tonne', 'required')}<label class="check-line"><input type="checkbox" name="terms" required ${application.terms ? 'checked' : ''}>I agree to the demo marketplace terms and verification of my dispatch location.</label><div class="buttons"><button class="btn secondary" name="intent" value="draft" formnovalidate>Save draft</button><button class="btn primary" name="intent" value="submitted">Submit application ${icon('arrow', 17)}</button></div></form>`;
}
