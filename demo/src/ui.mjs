import { config, money, product, stageLabel } from './config.mjs';

const paths = {
  pin:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  cart:'<path d="M3 4h2l2.5 11h10L21 7H6"/><circle cx="9" cy="19" r="1"/><circle cx="17" cy="19" r="1"/>',
  truck:'<path d="M2 5h12v12H2zM14 9h4l4 4v4h-8"/><circle cx="6" cy="18" r="2" fill="currentColor"/><circle cx="18" cy="18" r="2" fill="currentColor"/>',
  arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>', flip:'<path d="M4 7h15l-4-4m5 14H5l4 4"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  bag:'<path d="M6 3h12l-1 3 3 14H4L7 6ZM7 6h10M8 13h8m-7 3h6"/>',
  steel:'<path d="M3 18 18 3m-12 18L21 6M3 12l9-9m0 18 9-9M6 15l3 3m1-7 3 3m1-7 3 3"/>',
  sand:'<path d="M2 19 8 9l4 6 3-10 7 14Z"/><path d="M7 16h.01m9-4h.01m2 4h.01"/>',
  blocks:'<path d="M3 5h18v14H3zM3 12h18M9 5v7m6 0v7"/>',
  search:'<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
  check:'<path d="m4 12 5 5L20 6"/>', close:'<path d="m6 6 12 12M18 6 6 18"/>',
  inbox:'<path d="M3 13 6 5h12l3 8v6H3zM3 13h5l2 3h4l2-3h5"/>',
  box:'<path d="m12 3 9 5v8l-9 5-9-5V8Zm-9 5 9 5 9-5m-9 5v8M7 5.7l9 5"/>',
  shop:'<path d="M4 10v10h16V10M3 10l2-6h14l2 6m-18 0c1 3 5 3 6 0 1 3 5 3 6 0 1 3 5 3 6 0M10 20v-5h4v5"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  user:'<circle cx="12" cy="7" r="3.5"/><path d="M4 21v-2c0-3 3-5 8-5s8 2 8 5v2"/>',
  chevron:'<path d="m9 6 6 6-6 6"/>', plus:'<path d="M12 5v14M5 12h14"/>', minus:'<path d="M5 12h14"/>',
};
export const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? ''}</svg>`;
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
export const attr = value => esc(value);
export const disabled = value => value ? 'disabled' : '';
export const label = value => `<span class="eyebrow">${esc(value)}</span>`;
export const mark = () => `<img width="38" height="38" src="./assets/mark.svg" alt=""><span>${esc(config.brand)}</span>`;
export const button = (text, action, { type = 'primary', glyph, id, extra = '', off } = {}) => `<button type="button" class="btn ${type}" data-action="${action}" ${id ? `data-id="${attr(id)}"` : ''} ${disabled(off)} ${extra}>${esc(text)}${glyph ? icon(glyph, 17) : ''}</button>`;
export const status = order => `<span class="tag status-${order.status}">${esc(stageLabel(order.status))}</span>`;
export const empty = (glyph, title, detail, next = '') => `<div class="empty">${icon(glyph, 28)}<h3>${esc(title)}</h3><p>${esc(detail)}</p>${next}</div>`;
export const heading = (kicker, title, text = '') => `<div class="page-title">${label(kicker)}<h1>${esc(title)}</h1>${text ? `<p>${esc(text)}</p>` : ''}</div>`;
export const lines = order => `<ul class="line-items">${order.lines.map(({ id, quantity }) => {
  const item = product(id);
  return `<li><span>${quantity} × ${esc(item?.romanName ?? 'Material')}<small>${esc(item?.brand)}${item?.name !== item?.romanName ? ` · ${esc(item.name)}` : ''} · ${esc(item?.spec)}</small></span><span>${money((item?.price ?? 0) * quantity)}</span></li>`;
}).join('')}</ul>`;
export const unitCount = cart => Object.values(cart).reduce((sum, value) => sum + value, 0);
export const when = date => new Intl.DateTimeFormat('en-IN', { dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Kolkata' }).format(new Date(date));
