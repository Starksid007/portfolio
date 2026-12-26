import { config, destinations } from './config.mjs';
import { createDemoService } from './service.mjs';
import { cartDialog, catalogResults, locationDialog, orders, storefront } from './customer.mjs';
import { dealerPage, stockDialog, updateStockPicker } from './dealer.mjs';
import { stockOptions } from './catalog.mjs';
import { attr, button, esc, icon, label, mark, unitCount } from './ui.mjs';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const feedback = document.querySelector('#feedback');
let storage;
try { storage = window.localStorage; } catch { /* Memory-only mode. */ }
const service = createDemoService(storage, window);
const filters = { category:'all', search:'' };
let selected, openDialog, otpSent = false, phone = '', loginReturn, messageTimer, dialogTrigger;

function route() {
  const [, portal, view] = location.hash.split('/');
  if (portal === 'dealer') return { dealer:true, view:['offers','fulfillment','inventory','onboarding'].includes(view) ? view : 'offers' };
  return { dealer:false, view:portal === 'orders' ? 'orders' : 'shop' };
}

function customerMobileNav(state, view) {
  const count = unitCount(state.cart);
  const link = (id, text, glyph) => `<a href="#/${id}" ${view === id ? 'aria-current="page"' : ''}>${icon(glyph,21)}<span>${text}</span></a>`;
  return `<nav class="phone-nav customer-phone-nav" aria-label="Customer navigation">
    ${link('shop', 'Shop', 'grid')}
    ${link('orders', 'Orders', 'box')}
    <button type="button" data-action="cart" aria-label="Basket, ${count} units">${icon('cart',21)}${count ? `<b class="nav-count" aria-hidden="true">${count}</b>` : ''}<span>Basket</span></button>
    <button type="button" data-action="customerLogin" aria-label="${state.customer ? 'Demo account' : 'Sign in'}">${icon('user',21)}<span>${state.customer ? 'Account' : 'Sign in'}</span></button>
  </nav>`;
}

function render() {
  const filterScroll = app.querySelector('.filters')?.scrollLeft;
  const state = service.getSnapshot();
  const { dealer, view } = route();
  document.title = `${dealer ? 'Dealer portal' : 'Customer shop'} | ${config.brand}`;
  app.innerHTML = `<header class="header ${dealer ? 'dealer-header' : 'customer-header'}"><div class="top wrap"><a class="brand" href="${dealer ? '#/dealer' : '#/shop'}">${mark()}</a>${dealer ? '<span class="portal-label">Dealer portal</span>' : `<button class="site-button" data-action="location" aria-label="Change delivery location, ${attr(state.destination.name)}">${icon('pin',18)}<span><small>Deliver to</small><strong>${esc(state.destination.name)} · ${esc(state.destination.pin)}</strong></span></button>`}<div class="header-right"><a class="utility switch-portal" href="${dealer ? '#/shop' : '#/dealer'}">${icon('flip',17)}<span>${dealer ? 'Customer shop' : 'Dealer portal'}</span></a>${dealer ? '' : `<a class="utility order-link" href="#/orders" ${view === 'orders' ? 'aria-current="page"' : ''}>${icon('box',17)}<span>My orders</span></a><button class="utility account" data-action="customerLogin" aria-label="${state.customer ? 'Demo account' : 'Sign in'}">${icon('user',17)}<span>${state.customer ? 'Account' : 'Sign in'}</span></button><button class="cart-button" data-action="cart" aria-label="Basket, ${unitCount(state.cart)} units">${icon('cart',18)}<span>Basket</span><b>${unitCount(state.cart)}</b></button>`}</div></div></header><main id="main" class="wrap ${dealer ? 'dealer-wrap' : ''}" tabindex="-1">${dealer ? dealerPage(state, view) : view === 'orders' ? orders(state, selected) : storefront(state, filters)}</main><footer class="footer wrap"><div><strong>${esc(config.brand)}</strong> <span>Interactive demo · No real payments or SMS</span></div>${button('Reset demo', 'resetPrompt', { type:'text' })}</footer>${dealer ? '' : customerMobileNav(state, view)}`;
  const filterBar = app.querySelector('.filters');
  if (filterBar && filterScroll) filterBar.scrollLeft = filterScroll;
}

function loginDialog(role, state) {
  if (role === 'customer' && state.customer) return `${label('DEMO ACCOUNT')}<h2 id="dialog-title">You’re signed in</h2><p class="muted">${esc(state.customer.name)}</p>${button(loginReturn === 'cart' ? 'Return to basket' : 'Done', loginReturn === 'cart' ? 'cart' : 'close', { type:'secondary' })}`;
  return `${label(role === 'dealer' ? 'DEALER SIGN-IN' : 'CUSTOMER SIGN-IN')}<h2 id="dialog-title">${otpSent ? 'Enter the demo code' : 'Sign in with mobile'}</h2><p class="muted">${otpSent ? `Use ${config.demoOtp}. No SMS was sent.` : 'Use a fictional number. This form does not send SMS.'}</p><form id="login-form" data-role="${role}"><label class="field">${otpSent ? 'Verification code' : 'Mobile number (+91)'}<input name="${otpSent ? 'otp' : 'phone'}" ${otpSent ? 'maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code"' : `maxlength="10" pattern="[6-9][0-9]{9}" value="${attr(phone)}" placeholder="9000000000"`} inputmode="numeric" required autofocus></label><button type="submit" class="btn primary">${otpSent ? 'Verify & continue' : 'Get demo code'} ${icon('arrow',17)}</button></form>`;
}

function show(name, focus = true, id) {
  const state = service.getSnapshot();
  if (!dialog.open) dialogTrigger = document.activeElement?.matches('[data-action]') ? { action:document.activeElement.dataset.action, id:document.activeElement.dataset.id } : null;
  openDialog = name;
  const content = name === 'location' ? locationDialog(state) : name === 'cart' ? cartDialog(state)
    : name === 'stockEditor' ? stockDialog(id)
    : name === 'resetPrompt' ? `${label('DEMO DATA')}<h2 id="dialog-title">Reset this demo?</h2><p class="muted">This signs you out and clears orders, drafts and basket changes saved in this browser.</p><div class="buttons">${button('Keep data', 'close', { type:'secondary' })}${button('Reset demo', 'reset')}</div>`
    : loginDialog(name === 'dealerLogin' ? 'dealer' : 'customer', state);
  dialog.innerHTML = `<button class="x-button" type="button" data-action="close" aria-label="Close dialog">${icon('close')}</button>${content}<div class="dialog-feedback" role="alert"></div>`;
  if (name === 'stockEditor') updateStockPicker(dialog.querySelector('#stock-form'), state, '', id);
  if (!dialog.open) dialog.showModal();
  if (focus) (dialog.querySelector('[autofocus], input:checked') ?? dialog.querySelector('.x-button')).focus();
}
function dismiss({ restoreFocus = true } = {}) {
  if (!restoreFocus) dialogTrigger = null;
  if (dialog.open) dialog.close();
  openDialog = null;
}
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  openDialog = null;
  if (dialogTrigger) restoreAction(dialogTrigger.action, dialogTrigger.id);
  dialogTrigger = null;
});
function notify(message) {
  if (dialog.open) { dialog.querySelector('.dialog-feedback').textContent = message; return; }
  clearTimeout(messageTimer);
  feedback.textContent = message;
  messageTimer = setTimeout(() => { feedback.textContent = ''; }, 4500);
}
function updateCatalog() {
  document.querySelector('#catalog-results').innerHTML = catalogResults(service.getSnapshot(), filters);
}
function restoreAction(action, id, root = app) {
  const find = name => [...root.querySelectorAll(`[data-action="${name}"]`)].find(node => node.dataset.id === id && !node.disabled && node.getClientRects().length);
  (find(action) ?? (action === 'subtract' ? find('add') : action === 'add' ? find('subtract') : null))?.focus({ preventScroll:true });
}

window.addEventListener('hashchange', () => { dismiss({ restoreFocus:false }); render(); window.scrollTo(0,0); document.querySelector('#main').focus({ preventScroll:true }); });
document.querySelector('#skip').addEventListener('click', event => { event.preventDefault(); document.querySelector('#main').focus(); });
service.subscribe(() => {
  if (document.activeElement?.closest('#application-form') && route().view === 'onboarding') return;
  const search = document.activeElement?.id === 'material-search';
  render();
  if (search) document.querySelector('#material-search')?.focus({ preventScroll:true });
  if (openDialog === 'cart') show('cart', false);
});

document.addEventListener('input', event => {
  if (event.target.id === 'material-search') { filters.search = event.target.value; updateCatalog(); }
});
document.addEventListener('change', event => {
  if (event.target.matches('#stock-form select')) updateStockPicker(event.target.form, service.getSnapshot(), event.target.name);
  if (event.target.matches('#location-form input[name="site"]')) dialog.querySelector('#site-address').value = destinations.find(site => site.id === event.target.value).address;
});

document.addEventListener('click', async event => {
  const node = event.target.closest('[data-action]');
  if (!node) return;
  event.preventDefault();
  const { action, id, next } = node.dataset;
  try {
    if (action === 'close') return dismiss();
    if (action === 'stockEditor') return show(action, true, id);
    if (['location','cart','resetPrompt'].includes(action)) return show(action);
    if (action.endsWith('Login')) { loginReturn = openDialog; otpSent = false; phone = ''; return show(action); }
    if (action === 'category') { filters.category = id; document.querySelectorAll('.filters button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.id === id))); return updateCatalog(); }
    if (action === 'clearFilters') { filters.category = 'all'; filters.search = ''; render(); document.querySelector('#material-search').focus(); return; }
    if (action === 'viewOrder') { selected = id; render(); return restoreAction(action, id); }
    if (['add','subtract'].includes(action)) {
      await service.dispatch('cart', { id, delta:action === 'add' ? 1 : -1 });
      render();
      if (openDialog === 'cart') { show('cart', false); restoreAction(action, id, dialog); if (!dialog.contains(document.activeElement)) dialog.querySelector('.x-button').focus(); }
      else restoreAction(action, id);
      return;
    }
    if (action === 'checkout') {
      selected = await service.dispatch('checkout');
      dismiss({ restoreFocus:false });
      if (location.hash === '#/orders') {
        render();
        document.querySelector('#main').focus({ preventScroll:true });
      } else location.hash = '/orders';
      notify(`${selected} placed. No payment was taken.`);
      return;
    }
    if (['advance','accept','decline','toggleShop','cancel','reset'].includes(action)) {
      await service.dispatch(action, { id, status:next });
      if (action === 'reset') { dismiss(); selected = null; filters.category = 'all'; filters.search = ''; }
      render(); restoreAction(action, id);
      const messages = { accept:`${id} accepted. Find it in Fulfillment.`, decline:`${id} declined.`, advance:`${id} updated.`, cancel:`${id} cancelled.`, reset:'Demo reset.' };
      if (messages[action]) notify(messages[action]);
    }
  } catch (error) { notify(error.message); }
});

document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['login-form','location-form','application-form','stock-form'].includes(form.id)) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  try {
    if (form.id === 'location-form') { await service.dispatch('destination', { id:data.site, address:data.address }); dismiss(); render(); notify('Delivery location updated.'); }
    if (form.id === 'login-form') {
      if (!otpSent) { otpSent = true; phone = data.phone; show(openDialog); return; }
      await service.dispatch('signIn', { role:form.dataset.role, phone, otp:data.otp });
      const backToCart = loginReturn === 'cart';
      dismiss(); render(); if (backToCart) show('cart'); else notify('Signed in for this demo.');
    }
    if (form.id === 'stock-form') {
      if (!data.count?.trim() || !stockOptions(data).variants.some(item => item.id === data.sku)) throw new Error('Choose a catalog variant and enter its count.');
      await service.dispatch('setStock', { id:data.sku, count:Number(data.count) });
      dismiss(); render(); notify('Stock count saved.');
    }
    if (form.id === 'application-form') {
      await service.dispatch('saveApplication', { ...data, status:event.submitter?.value ?? 'submitted' });
      render(); document.querySelector('#main').focus(); notify('Shop application saved.');
    }
  } catch (error) { notify(error.message); }
});

render();
