// Use Roman Hindi for display; keep Devanagari terms as search aliases.
export const categories = [
  { id:'all', name:'All materials', hindi:'सभी सामग्री', roman:'All materials', icon:'grid' },
  { id:'cement', name:'Cement', hindi:'सीमेंट', roman:'Cement', icon:'bag' },
  { id:'steel', name:'Steel rebar', hindi:'सरिया', roman:'Sariya', aliases:'saria sariye TMT rebar rod', icon:'steel' },
  { id:'morang', name:'Morang', hindi:'मौरंग', roman:'Morang', aliases:'maurang morrum moram मोरंग coarse river sand', icon:'sand' },
  { id:'sand', name:'Sand & aggregates', hindi:'बालू और गिट्टी', roman:'Balu & Gitti', aliases:'baalu bajri ret rait रेत', icon:'sand' },
  { id:'bricks', name:'Brick', hindi:'ईंट', roman:'Eet', aliases:'eent int brick bricks', icon:'blocks' },
  { id:'blocks', name:'Blocks', hindi:'ब्लॉक', roman:'Blocks', icon:'blocks' },
];

const cement = (id, brand, type, hindi, price) => ({ id, category:'cement', brand, type, name:`${type} Cement`, romanName:`${type} Cement`, hindi, spec:'50 kg bag', unit:'bag', price, art:'cement', tone:'wheat' });
const steel = (id, brand, type, diameter, price) => ({ id, category:'steel', brand, type, name:`${type} TMT Bar`, romanName:'TMT Sariya', hindi:'टीएमटी सरिया', spec:`${diameter} mm × 12 m`, unit:'bar', price, art:'steel', tone:'slate' });
const local = 'Local supplier';
export const catalog = [
  cement('cement-opc','UltraTech','OPC 53 Grade','ओपीसी 53 ग्रेड सीमेंट',40500),
  steel('steel-fe','Tata Tiscon','550SD',12,84900),
  { id:'morang-river', category:'morang', brand:local, type:'Coarse river sand', name:'Coarse river sand', romanName:'Morang', hindi:'मौरंग (मोटी नदी की बालू)', spec:'1 m³ lot', unit:'lot', price:260000, art:'sand', tone:'soil' },
  { id:'brick-red', category:'bricks', brand:'Local brick kiln', type:'Burnt clay brick', name:'Red clay brick', romanName:'Eet', hindi:'लाल ईंट', spec:'190 × 90 × 90 mm', unit:'brick', price:1000, art:'blocks', tone:'soil' },
  { id:'sand-m', category:'sand', brand:local, type:'Concrete M-sand', name:'M-Sand for Concrete', romanName:'Balu (M-Sand)', hindi:'कंक्रीट की एम-सैंड', spec:'40 kg bag', unit:'bag', price:8200, art:'sand', tone:'soil' },
  { id:'aac', category:'blocks', brand:'Magicrete', type:'AAC block', name:'AAC Wall Block', romanName:'AAC Block', hindi:'एएसी ब्लॉक', spec:'600 × 200 × 150 mm', unit:'block', price:7900, art:'blocks', tone:'stone' },
  cement('cement-ppc','ACC','PPC','पीपीसी सीमेंट',38500),
  cement('cement-ultra-ppc','UltraTech','PPC','पीपीसी सीमेंट',39000),
  steel('steel-tata-8','Tata Tiscon','550SD',8,38900),
  steel('steel-tata-10','Tata Tiscon','550SD',10,59000),
  steel('steel-tata-16','Tata Tiscon','550SD',16,149900),
  steel('steel-jsw-8','JSW Neosteel','550D',8,37900),
  steel('steel-jsw-10','JSW Neosteel','550D',10,57500),
  steel('steel-jsw-12','JSW Neosteel','550D',12,83000),
  steel('steel-jsw-16','JSW Neosteel','550D',16,147500),
  { id:'sand-plaster', category:'sand', brand:local, type:'Plaster M-sand', name:'M-Sand for Plaster', romanName:'Balu (M-Sand)', hindi:'प्लास्टर की एम-सैंड', spec:'40 kg bag', unit:'bag', price:9500, art:'sand', tone:'soil' },
  { id:'aggregate', category:'sand', brand:local, type:'Crushed stone aggregate', name:'Crushed Stone Aggregate', romanName:'Gitti', hindi:'पत्थर की गिट्टी', spec:'20 mm · 40 kg bag', unit:'bag', price:9500, art:'sand', tone:'slate' },
  { id:'aggregate-10', category:'sand', brand:local, type:'Crushed stone aggregate', name:'Crushed Stone Aggregate', romanName:'Gitti', hindi:'पत्थर की गिट्टी', spec:'10 mm · 40 kg bag', unit:'bag', price:9900, art:'sand', tone:'slate' },
  { id:'aac-100', category:'blocks', brand:'Magicrete', type:'AAC block', name:'AAC Wall Block', romanName:'AAC Block', hindi:'एएसी ब्लॉक', spec:'600 × 200 × 100 mm', unit:'block', price:5900, art:'blocks', tone:'stone' },
];

export const initialStock = Object.freeze({ 'cement-opc':60, 'steel-fe':24, 'morang-river':3, 'brick-red':800, 'sand-m':40, aac:90, 'cement-ppc':35, aggregate:24 });
export const stockLimit = 999999;
export const product = id => catalog.find(item => item.id === id);
export const categoryFor = id => categories.find(category => category.id === id);
export const unitText = (unit, count) => `${unit}${count === 1 ? '' : 's'}`;

export function matchesCatalog(item, search) {
  const category = categoryFor(item.category);
  const text = `${category?.name} ${item.name} ${item.romanName} ${item.hindi} ${item.brand} ${item.type} ${item.spec} ${category?.hindi} ${category?.roman} ${category?.aliases ?? ''}`.normalize('NFC').toLowerCase();
  return search.normalize('NFC').trim().toLowerCase().split(/\s+/).every(term => text.includes(term));
}

export function stockOptions({ category, brand, type } = {}) {
  const distinct = (rows, key) => [...new Set(rows.map(row => row[key]))];
  const material = catalog.filter(item => item.category === category);
  const branded = material.filter(item => item.brand === brand);
  return { brands:distinct(material,'brand'), types:distinct(branded,'type'), variants:branded.filter(item => item.type === type) };
}
