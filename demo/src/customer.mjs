import { config, destinations, money, stages } from './config.mjs';
import { catalog, categories, categoryFor, matchesCatalog } from './catalog.mjs';
import { quote } from './service.mjs';
import { attr, button, empty, esc, heading, icon, label, lines, status, when } from './ui.mjs';

function addMore(item, count, available) {
  return `<button type="button" data-action="add" data-id="${item.id}" aria-label="Add one ${attr(`${item.romanName}${item.name !== item.romanName ? `, ${item.name}` : ''}, ${item.brand}, ${item.spec}`)}" ${count >= available ? 'disabled' : ''}>${icon('plus', 16)}</button>`;
}

function productCards(state, filters) {
  const items = catalog.filter(item => (Object.hasOwn(state.dealer.stock, item.id) || state.cart[item.id]) &&
    (filters.category === 'all' || filters.category === item.category) && matchesCatalog(item, filters.search));
  if (!items.length) return empty('search', 'No matching materials', 'Try a different search or category.', button('Clear filters', 'clearFilters', { type:'secondary' }));
  return `<div class="products">${items.map(item => {
    const available = state.dealer.stock[item.id] ?? 0;
    const count = state.cart[item.id] ?? 0;
    const category = categoryFor(item.category);
    const action = count ? `<div class="stepper" aria-label="Basket quantity"><button type="button" data-action="subtract" data-id="${item.id}" aria-label="Remove one ${attr(`${item.romanName}${item.name !== item.romanName ? `, ${item.name}` : ''}, ${item.brand}, ${item.spec}`)}">${icon('minus',16)}</button><b>${count}</b>${addMore(item,count,available)}</div>`
      : available ? button('Add', 'add', { id:item.id, type:'mini', glyph:'plus', extra:`aria-label="Add ${attr(`${item.romanName}${item.name !== item.romanName ? `, ${item.name}` : ''}, ${item.brand}, ${item.spec}`)}"` }) : '<span class="tag quiet">Out of stock</span>';
    return `<article class="product"><div class="product-art ${item.tone}"><span>${esc(category.roman)}</span><img src="./assets/${item.art}.svg" alt="" width="240" height="115"></div><div class="product-copy">${label(item.brand)}<h3>${esc(item.romanName)}${item.name !== item.romanName ? `<small>${esc(item.name)}</small>` : ''}</h3><p>${esc(item.spec)}</p><div class="product-buy"><span><strong>${money(item.price)}</strong><small> / ${esc(item.unit)}</small></span>${action}</div></div></article>`;
  }).join('')}</div>`;
}

export const catalogResults = productCards;

export function storefront(state, filters) {
  const current = quote(state);
  return `<div class="service-strip ${current.eligible ? '' : 'service-limited'}"><div>${icon('truck')}<span><strong>${current.eligible ? `${config.estimate} delivery` : 'Delivery availability'}</strong><small>${esc(current.eligible ? 'Estimated for this demo site' : current.reason)}</small></span></div><div>${icon('pin')}<span><strong>${config.radiusKm} km local coverage</strong><small>Measured from the dealer’s dispatch pin</small></span></div><div>${icon('box')}<span><strong>Pay for materials at delivery</strong><small>Only the delivery fee is due at checkout</small></span></div></div>
  <section id="materials" class="market" aria-labelledby="material-title"><div class="section-top"><div>${label('THE CATALOG')}<h1 id="material-title">Shop materials</h1></div><label class="search">${icon('search', 18)}<input type="search" id="material-search" placeholder="Search: Sariya, Morang, UltraTech" value="${attr(filters.search)}" aria-label="Search materials or brands"></label></div><div class="filters" aria-label="Material categories">${categories.map(category => `<button data-action="category" data-id="${category.id}" aria-pressed="${filters.category === category.id}">${icon(category.icon, 18)} <span class="category-title">${esc(category.roman)}</span></button>`).join('')}</div><div id="catalog-results">${productCards(state, filters)}</div></section>`;
}

export function orders(state, selected) {
  const available = state.orders.filter(order => order.owner === 'customer');
  const active = available.find(order => order.id === selected) ?? available[0];
  if (!active) return `${heading('CUSTOMER / TRACKING', 'My orders', 'Follow deliveries as the dealer updates their status.')}${empty('truck', 'No orders yet', 'Place a demo order to see its delivery timeline here.', '<a class="btn primary" href="#/shop">Browse materials</a>')}`;
  const position = stages.findIndex(([key]) => key === active.status);
  return `${heading('CUSTOMER / TRACKING', 'My orders', 'Follow deliveries as the dealer updates their status.')}<div class="track-layout"><nav class="order-selector" aria-label="Your orders">${available.map(order => `<button data-action="viewOrder" data-id="${order.id}" aria-pressed="${active.id === order.id}"><strong>${order.id}</strong><small>${esc(order.destination.name)} · ${money(order.materials)}</small>${status(order)}</button>`).join('')}</nav><section class="panel track"><div class="section-top"><div>${label('DELIVERY TIMELINE')}<h2>${active.id}</h2></div>${status(active)}</div><p class="muted">${icon('pin', 16)} ${esc(active.destination.address)}</p>
  ${active.status === 'cancelled' ? '<p class="notice">Order cancelled. The demo delivery fee would be refunded.</p>' : `<ol class="timeline">${stages.map(([key, title, detail], index) => {const evt = active.events.find(event => event.status === key); return `<li class="${index <= position ? 'done' : ''}" ${index === position ? 'aria-current="step"' : ''}><i>${index <= position ? icon('check', 13) : ''}</i><div><strong>${esc(title)}</strong><p>${esc(detail)}</p>${evt ? `<time datetime="${attr(evt.at)}">${when(evt.at)}</time>` : ''}</div></li>`;}).join('')}</ol>`}
  <div class="receipt">${lines(active)}<div><span>Delivery fee ${active.status === 'cancelled' ? 'refunded (demo)' : 'paid (demo)'}</span><strong>${money(active.fee)}</strong></div><div><span>${active.status === 'cancelled' ? 'Materials total' : 'Materials due at delivery'}</span><strong>${money(active.materials)}</strong></div></div>${active.status === 'finding' ? button('Cancel demo order', 'cancel', { type:'secondary', id:active.id }) : ''}</section></div>`;
}

export function locationDialog(state) {
  return `${label('DELIVERY SITE')}<h2 id="dialog-title">Choose a demo location</h2><p class="muted">Try a nearby site or Whitefield to see the ${config.radiusKm} km coverage check. No device location is requested.</p><form id="location-form"><fieldset><legend class="sr">Demo sites</legend>${destinations.map(site => {const slot = quote(state, site); return `<label class="choice"><input type="radio" name="site" value="${site.id}" ${site.id === state.destination.id ? 'checked' : ''}><span><strong>${esc(site.name)}</strong><small>${esc(site.pin)} · ${slot.distance.toFixed(1)} km from dealer</small></span><span class="tag ${slot.withinRange ? 'good' : 'quiet'}">${slot.withinRange ? 'In range' : 'Out of range'}</span></label>`;}).join('')}</fieldset><label class="field">Site address or landmark<input id="site-address" maxlength="130" name="address" value="${attr(state.destination.address)}" placeholder="Use a fictional address"></label><button class="btn primary" type="submit">Use this location ${icon('arrow', 17)}</button></form>`;
}

export function cartDialog(state) {
  const current = quote(state);
  return `${label('CHECKOUT')}<h2 id="dialog-title">Your basket</h2>${!current.lines.length ? empty('cart', 'Your basket is empty', 'Add some materials to start a demo order.', button('Continue shopping', 'close', { type:'secondary' })) : `<div class="cart-site"><span>${icon('pin', 17)} ${esc(state.destination.name)} · ${esc(state.destination.pin)}</span>${button('Change', 'location', { type:'text' })}</div><ul class="line-items cart-lines">${current.lines.map(item => `<li><span><strong>${esc(item.romanName)}</strong><small>${esc(item.brand)}${item.name !== item.romanName ? ` · ${esc(item.name)}` : ''} · ${esc(item.spec)}</small><small>${money(item.price)} / ${esc(item.unit)}</small></span><div class="stepper"><button data-action="subtract" data-id="${item.id}" aria-label="Remove one ${attr(`${item.romanName}${item.name !== item.romanName ? `, ${item.name}` : ''}, ${item.brand}, ${item.spec}`)}">${icon('minus', 16)}</button><b>${item.quantity}</b>${addMore(item,item.quantity,state.dealer.stock[item.id] ?? 0)}</div></li>`).join('')}</ul><div class="receipt"><div><span>Pay now · delivery fee</span><strong>${money(current.fee)}</strong></div><div><span>Pay at delivery · materials</span><strong>${money(current.materials)}</strong></div></div>${current.eligible ? `<p class="muted">Estimated delivery: ${config.estimate}. No money will be charged in this demo.</p>` : `<p class="notice">${esc(current.reason)}</p>`}${button(state.customer ? `Simulate paying ${money(current.fee)}` : 'Sign in to check out', state.customer ? 'checkout' : 'customerLogin', { glyph:'arrow', off:!current.eligible })}`}`;
}
