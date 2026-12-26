export { catalog, categories, product } from './catalog.mjs';

export const config = Object.freeze({
  brand: 'SiteSupply', currency: 'INR', locale: 'en-IN',
  radiusKm: 15, estimate: '3–4 hours', deliveryFee: 34900, demoOtp: '123456',
  demoDealer: 'dealer-kaveri', storageKey: 'sitesupply-demo-v1',
});

export const shopLocation = { name: 'Banashankari', pin: '560085', lat: 12.925, lon: 77.551 };
export const destinations = [
  { id: 'jp', name: 'JP Nagar', pin: '560078', lat: 12.904, lon: 77.596, address: 'Site B-12, JP Nagar, Bengaluru 560078' },
  { id: 'jaya', name: 'Jayanagar', pin: '560041', lat: 12.925, lon: 77.593, address: 'Site C-08, Jayanagar, Bengaluru 560041' },
  { id: 'white', name: 'Whitefield', pin: '560066', lat: 12.969, lon: 77.750, address: 'Site D-24, Whitefield, Bengaluru 560066' },
];

export const stages = [
  ['finding', 'Order placed', 'Looking for a dealer that can supply your order.'],
  ['assigned', 'Confirmed', 'A dealer has accepted your order.'],
  ['packed', 'Packed', 'Your materials are ready to load.'],
  ['out', 'Out for delivery', 'Your materials are on the way to the site.'],
  ['delivered', 'Delivered', 'Your order has reached the site.'],
];
export const money = amount => new Intl.NumberFormat(config.locale, { style: 'currency', currency: config.currency, maximumFractionDigits: amount % 100 ? 2 : 0 }).format(amount / 100);
export const stageLabel = status => stages.find(([id]) => id === status)?.[1] ?? 'Cancelled';
