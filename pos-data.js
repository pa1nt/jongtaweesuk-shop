// pos-data.js — POS price list and bill calculations.
// No Firebase import here: change prices in this file only.

const range = (from, to, step) => {
  const out = [];
  for (let p = from; p <= to; p += step) out.push(p);
  return out;
};

export const TITANIUM_FEE = 100; // per piece, only on piercings that include jewelry

// type: 'prices' = one button per price, 'manual' = number pad, 'services' = named buttons
export const CATEGORIES = [
  { id: 'earring',  name: 'ต่างหู',      type: 'prices', prices: range(20, 200, 20) },
  { id: 'necklace', name: 'สร้อยคอ',     type: 'manual' },
  { id: 'ring',     name: 'แหวน',        type: 'prices', prices: range(100, 1000, 50) },
  { id: 'bracelet', name: 'สร้อยข้อมือ', type: 'prices', prices: range(100, 1000, 50) },
  {
    id: 'piercing', name: 'เจาะ', type: 'services',
    groups: [
      { name: 'หู', services: [
        { id: 'lobe',      name: 'เจาะติ่งหู', hint: 'Lobe · ต่อจุด', price: 20 },
        { id: 'cartilage', name: 'เจาะกระดูกอ่อน', hint: 'Helix, Tragus, Conch, Flat · ต่อจุด', price: 150, includesJewelry: true },
        { id: 'hard',      name: 'เจาะกระดูกอ่อนจุดยาก', hint: 'Daith, Rook, Industrial · ต่อจุด', price: 250, includesJewelry: true },
        { id: 'gun1',      name: 'ตลับเจาะ (ข้างเดียว)', hint: 'เครื่อง · ต่อข้าง', price: 80 },
        { id: 'gun2',      name: 'ตลับเจาะ (คู่)', hint: 'เครื่อง · ต่อคู่', price: 150 }
      ] },
      { name: 'จมูก', services: [
        { id: 'nostril', name: 'เจาะปีกจมูก', hint: 'ต่อจุด', price: 150 },
        { id: 'septum',  name: 'เจาะสนตะพาย', hint: 'Septum', price: 250 }
      ] },
      { name: 'คิ้ว / ปาก / ลิ้น', services: [
        { id: 'eyebrow', name: 'เจาะคิ้ว', hint: 'ต่อจุด', price: 150 },
        { id: 'lip',     name: 'เจาะปาก', hint: 'ต่อจุด', price: 200 },
        { id: 'tongue',  name: 'เจาะลิ้น', hint: '', price: 250 }
      ] }
    ]
  },
  {
    id: 'addon', name: 'บริการเสริม', type: 'prices', prices: range(10, 40, 5),
    itemName: 'ชุดดูแลแผลหลังเจาะ', hint: 'ก้านสำลี + น้ำเกลือ + แผ่นกันน้ำ'
  }
];

export const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Whole-baht price above 0, or null when the text is not one. */
export function parsePrice(text) {
  const s = String(text).trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  return Number(s) || null;
}

export function makePriceItem(categoryId, price) {
  const c = CATEGORIES.find(x => x.id === categoryId);
  return {
    key: `${categoryId}:${price}`, category: categoryId, name: c.itemName || c.name,
    unitPrice: price, qty: 1, includesJewelry: false, titanium: false, titaniumFee: 0
  };
}

export function makeServiceItem(serviceId) {
  const s = CATEGORIES.find(c => c.id === 'piercing').groups.flatMap(g => g.services).find(x => x.id === serviceId);
  return {
    key: `piercing:${s.id}`, category: 'piercing', name: s.name,
    unitPrice: s.price, qty: 1, includesJewelry: !!s.includesJewelry, titanium: false, titaniumFee: 0
  };
}

export const linePrice = it => it.unitPrice + (it.titanium ? it.titaniumFee : 0);
export const lineTotal = it => linePrice(it) * it.qty;

/** Same product at the same price and material shares one line. */
export const sameLine = (a, b) => a.key === b.key && a.titanium === b.titanium && linePrice(a) === linePrice(b);

export function addItem(items, item) {
  const hit = items.find(x => sameLine(x, item));
  if (hit) { hit.qty += item.qty; return hit; }
  items.push(item);
  return item;
}

export function toggleTitanium(items, index) {
  const it = items[index];
  if (!it?.includesJewelry) return;
  it.titanium = !it.titanium;
  it.titaniumFee = it.titanium ? TITANIUM_FEE : 0;
  const twin = items.find((x, i) => i !== index && sameLine(x, it));
  if (twin) { twin.qty += it.qty; items.splice(index, 1); }
}

/** discount = { type: 'baht' | 'percent', value } */
export function calcTotals(items, discount, bahtPerPoint) {
  const subtotal = items.reduce((s, it) => s + lineTotal(it), 0);
  const value = Math.max(0, Number(discount?.value) || 0);
  const raw = discount?.type === 'percent' ? subtotal * value / 100 : value;
  const discountAmount = Math.min(subtotal, Math.round(raw));
  const totalAmount = subtotal - discountAmount;
  return { subtotal, discountAmount, totalAmount, pointsEarned: Math.floor(totalAmount / bahtPerPoint) };
}

export const isBillActive = b => b.isActive !== false; // bills from before the POS have no isActive

export const itemLabel = it => it.name + (it.titanium ? ' (ไทเทเนียม)' : '');

export function billSummary(bill) {
  return (bill.items || []).map(it => `${itemLabel(it)} ${linePrice(it)}฿ ×${it.qty}`).join(', ');
}
