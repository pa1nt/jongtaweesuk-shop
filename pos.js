// pos.js — in-store sales tab (admin). Prices and calculations live in pos-data.js.
import {
  getMember, findMemberByPhone, newBillId, savePosBill, updatePosBill, setBillActive, getBillsByDateRange, BAHT_PER_POINT
} from './firebase.js';
import {
  CATEGORIES, TITANIUM_FEE, escapeHtml as esc, parsePrice, makePriceItem, makeServiceItem,
  linePrice, lineTotal, addItem, toggleTitanium, calcTotals, isBillActive, itemLabel
} from './pos-data.js';
import { fullName, formatPhone, matchPhone, avatarHtml } from './members.js';

const CONFIRM_TIMEOUT_MS = 10000;
const MAX_MATCHES = 8;
const PHONE_RE = /^0\d{9}$/;
const money = n => '฿' + Number(n || 0).toLocaleString();
const pad2 = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; // tablet's local day
const fmtTime = ts => ts?.toDate ? ts.toDate().toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

const TEMPLATE = `
<div class="pos-views">
  <button class="pos-view-btn active" data-view="sell">ขาย</button>
  <button class="pos-view-btn" data-view="bills">บิล</button>
</div>

<div class="pos-sell" data-pane="sell">
  <div class="pos-picker">
    <div class="pos-cats"></div>
    <div class="pos-options"></div>
  </div>
  <div class="pos-bill">
    <div class="pos-bill-body">
      <div class="pos-editing hidden"><span></span><button data-act="cancel-edit">เลิกแก้ไข</button></div>
      <div class="pos-notice hidden" role="alert"></div>
      <div class="pos-phone">
        <label class="pos-label" for="posPhone">เบอร์ลูกค้า (เว้นว่าง = ลูกค้าทั่วไป)</label>
        <input class="pos-input" id="posPhone" type="tel" inputmode="numeric" maxlength="10" placeholder="ใส่เบอร์ หรือ 4 ตัวท้าย" autocomplete="off" />
      </div>
      <div class="pos-customer"></div>
      <div class="pos-lines"></div>
      <label class="pos-label" for="posDiscount">ส่วนลดทั้งบิล</label>
      <div class="pos-discount">
        <button data-disc="baht">฿ บาท</button>
        <button data-disc="percent">%</button>
        <input class="pos-input" id="posDiscount" type="text" inputmode="numeric" maxlength="6" placeholder="0" autocomplete="off" />
      </div>
      <label class="pos-label" for="posNote">หมายเหตุ</label>
      <input class="pos-input" id="posNote" type="text" maxlength="200" autocomplete="off" />
      <div class="pos-sums"></div>
      <button class="pos-clear" data-act="clear">ล้างบิล</button>
    </div>
    <div class="pos-footer">
      <div><div class="pos-total"></div><div class="pos-points"></div></div>
      <button class="pos-save" data-act="save"></button>
    </div>
  </div>
</div>

<div class="pos-history hidden" data-pane="bills">
  <div class="pos-daybar">
    <button data-day="-1" aria-label="วันก่อนหน้า">‹</button>
    <input class="pos-input" id="posDate" type="date" aria-label="วันที่" />
    <button data-day="1" aria-label="วันถัดไป">›</button>
    <button data-day="0">วันนี้</button>
  </div>
  <input class="pos-input" id="posBillSearch" type="tel" inputmode="numeric" maxlength="10" placeholder="ค้นหาเบอร์ในวันนี้" autocomplete="off" />
  <div class="pos-daysum"></div>
  <div class="pos-billlist"></div>
</div>

<div class="modal-overlay hidden pos-confirm" role="dialog" aria-modal="true">
  <div class="modal-box">
    <div class="pos-confirm-text"></div>
    <div class="pos-confirm-actions">
      <button data-confirm="no">ไม่ใช่</button>
      <button data-confirm="yes">ยืนยัน</button>
    </div>
  </div>
</div>`;

export function initPos({ root, toast, onBillsChanged, getMembers, getPoints }) {
  root.innerHTML = TEMPLATE;
  const $ = sel => root.querySelector(sel);

  const emptyDraft = () => ({
    id: newBillId(), editing: false, items: [], discount: { type: 'baht', value: 0 }, memberIds: new Set()
  });
  let draft = emptyDraft();
  let category = CATEGORIES[0].id;
  let manualPrice = '';
  let saving = false;
  let customer = { status: 'none' }; // none | partial | loading | member (+ member) | nonmember | error
  let bills = [];
  let openBillId = null;
  let day = new Date();
  let billsRequest = 0;

  /* ── Confirm dialog ── */
  let confirmDone = null;
  function ask(text, infoOnly = false) {
    confirmDone?.(false);
    $('.pos-confirm-text').textContent = text;
    $('[data-confirm="no"]').classList.toggle('hidden', infoOnly);
    $('[data-confirm="yes"]').textContent = infoOnly ? 'รับทราบ' : 'ยืนยัน';
    $('.pos-confirm-actions').classList.toggle('single', infoOnly);
    $('.pos-confirm').classList.remove('hidden');
    return new Promise(res => { confirmDone = res; });
  }
  function answer(ok) {
    $('.pos-confirm').classList.add('hidden');
    confirmDone?.(ok);
    confirmDone = null;
  }

  function notice(text = '') {
    $('.pos-notice').textContent = text;
    $('.pos-notice').classList.toggle('hidden', !text);
  }

  /* ── Picker ── */
  function renderPicker() {
    $('.pos-cats').innerHTML = CATEGORIES.map(c =>
      `<button data-cat="${c.id}" class="${c.id === category ? 'active' : ''}">${c.name}</button>`).join('');
    renderOptions();
  }
  function countOf(key) {
    const n = draft.items.filter(it => it.key === key).reduce((s, it) => s + it.qty, 0);
    return n ? `<span class="pos-count">${n}</span>` : '';
  }
  function renderOptions() {
    const c = CATEGORIES.find(x => x.id === category);
    const box = $('.pos-options');
    if (c.type === 'manual') {
      box.innerHTML = `
        <div class="pos-pad">
          <div class="pos-pad-label">ใส่ราคา${c.name}</div>
          <div class="pos-pad-value">${money(manualPrice)}</div>
          <div class="pos-pad-keys">
            ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-key="${n}">${n}</button>`).join('')}
            <button data-key="clear">ล้าง</button><button data-key="0">0</button><button data-key="back" aria-label="ลบ">⌫</button>
          </div>
          <button class="pos-pad-add" data-key="add" ${parsePrice(manualPrice) ? '' : 'disabled'}>เพิ่มลงบิล</button>
        </div>`;
    } else if (c.type === 'services') {
      box.innerHTML = c.groups.map(g => `
        <div class="pos-group">${g.name}</div>
        <div class="pos-services">${g.services.map(s => `
          <button data-service="${s.id}">
            <span class="pos-s-name">${s.name}</span>
            <span class="pos-s-hint">${s.hint}${s.includesJewelry ? ' · <b>รวมจิว</b>' : ''}</span>
            <span class="pos-s-price">${money(s.price)}</span>${countOf('piercing:' + s.id)}
          </button>`).join('')}</div>`).join('');
    } else {
      box.innerHTML = `
        ${c.itemName ? `<div class="pos-group">${c.itemName} <span>${c.hint}</span></div>` : ''}
        <div class="pos-prices">${c.prices.map(p =>
          `<button data-price="${p}">${p}${countOf(`${c.id}:${p}`)}</button>`).join('')}</div>`;
    }
  }
  function pressKey(k) {
    if (k === 'clear') manualPrice = '';
    else if (k === 'back') manualPrice = manualPrice.slice(0, -1);
    else if (k === 'add') {
      const price = parsePrice(manualPrice);
      if (!price) return;
      manualPrice = '';
      add(makePriceItem(category, price));
    } else if (manualPrice.length < 6) manualPrice = (manualPrice + k).replace(/^0+/, '');
    renderOptions();
  }
  function add(item) {
    addItem(draft.items, item);
    changed();
  }

  /* ── Bill panel ── */
  function changed() { renderBill(); renderOptions(); }
  const totals = () => calcTotals(draft.items, draft.discount, BAHT_PER_POINT);

  function renderBill() {
    const t = totals();
    $('.pos-editing').classList.toggle('hidden', !draft.editing);
    $('.pos-editing span').textContent = draft.editing ? `กำลังแก้ไขบิล ${draft.label}` : '';
    $('.pos-lines').innerHTML = draft.items.length ? draft.items.map((it, i) => `
      <div class="pos-line">
        <div class="pos-line-top">
          <div><div class="pos-line-name">${esc(itemLabel(it))}</div><div class="pos-line-unit">${money(linePrice(it))} ต่อหน่วย</div></div>
          <div class="pos-line-total">${money(lineTotal(it))}</div>
        </div>
        <div class="pos-line-actions">
          <button data-line="minus" data-i="${i}" aria-label="ลดจำนวน" ${it.qty <= 1 ? 'disabled' : ''}>−</button>
          <span class="pos-qty">${it.qty}</span>
          <button data-line="plus" data-i="${i}" aria-label="เพิ่มจำนวน">+</button>
          ${it.includesJewelry ? `<button class="pos-ti ${it.titanium ? 'active' : ''}" data-line="titanium" data-i="${i}" aria-pressed="${it.titanium}">ไทเทเนียม +${it.titaniumFee || TITANIUM_FEE}</button>` : ''}
          <button class="pos-remove" data-line="remove" data-i="${i}">ลบ</button>
        </div>
      </div>`).join('') : '<div class="pos-empty">แตะราคาเพื่อเพิ่มรายการ</div>';
    root.querySelectorAll('[data-disc]').forEach(b => b.classList.toggle('active', b.dataset.disc === draft.discount.type));
    $('.pos-sums').innerHTML = `
      <div><span>รวม</span><span>${money(t.subtotal)}</span></div>
      <div><span>ส่วนลด${draft.discount.type === 'percent' && draft.discount.value ? ` ${draft.discount.value}%` : ''}</span><span>−${money(t.discountAmount)}</span></div>`;
    $('.pos-total').textContent = money(t.totalAmount);
    $('.pos-points').textContent = customer.status === 'member' ? `+${t.pointsEarned} แต้ม` : `${draft.items.reduce((s, it) => s + it.qty, 0)} ชิ้น`;
    const save = $('.pos-save');
    save.disabled = saving || !draft.items.length;
    save.textContent = saving ? 'กำลังบันทึก…' : draft.editing ? 'บันทึกการแก้ไข' : 'บันทึกบิล';
    $('.pos-bill').classList.toggle('busy', saving);
    $('.pos-picker').classList.toggle('busy', saving);
  }

  function renderCustomer() {
    const c = customer;
    const box = $('.pos-customer');
    const phone = $('#posPhone').value;
    box.dataset.status = c.status;
    $('.pos-phone').classList.toggle('hidden', c.status === 'member');
    if (c.status === 'member') {
      box.innerHTML = `<div class="pos-member">${memberHtml(c.member)}<button data-act="clear-customer" aria-label="เปลี่ยนลูกค้า">✕</button></div>`;
    } else if (c.status === 'partial' && phone.length >= 3) {
      const found = matchPhone(getMembers(), phone);
      box.innerHTML = found.slice(0, MAX_MATCHES).map(m => `<button class="pos-match" data-member="${esc(m.id)}">${memberHtml(m)}</button>`).join('')
        + (found.length > MAX_MATCHES ? `<div>พบอีก ${found.length - MAX_MATCHES} คน พิมพ์เบอร์เพิ่ม</div>`
          : found.length ? '' : 'ไม่พบสมาชิก — กรอกครบ 10 หลักเพื่อบันทึกเบอร์');
    } else {
      box.textContent = {
        none: 'ลูกค้าทั่วไป (Walk-in)',
        partial: 'พิมพ์อย่างน้อย 3 ตัวเพื่อค้นหา',
        loading: 'กำลังค้นหาสมาชิก…',
        nonmember: 'ยังไม่เป็นสมาชิก — บันทึกเบอร์ได้ แต่ไม่ได้แต้ม',
        error: 'ค้นหาสมาชิกไม่ได้ — ระบบจะลองอีกครั้งตอนบันทึก'
      }[c.status];
    }
    renderBill();
  }
  function memberHtml(m) {
    return `${avatarHtml(m)}<span class="pos-m-text"><b>${esc(fullName(m))}</b><span>${esc(formatPhone(m.phoneNumber))}${m.lineName ? ` · LINE: ${esc(m.lineName)}` : ''}</span></span><span class="pos-m-points">${getPoints(m.id)} แต้ม</span>`;
  }
  function selectMember(member) {
    customer = { status: 'member', member };
    $('#posPhone').value = member.phoneNumber;
    renderCustomer();
  }
  /** The live list first, then Firestore, in case the list has not caught up. */
  const findByPhone = async phone => getMembers().find(m => m.phoneNumber === phone) || findMemberByPhone(phone);

  async function lookup() {
    const phone = $('#posPhone').value;
    const known = getMembers().find(m => m.phoneNumber === phone);
    if (known) { selectMember(known); return; }
    const mine = customer = { status: !phone ? 'none' : PHONE_RE.test(phone) ? 'loading' : 'partial' };
    renderCustomer();
    if (mine.status !== 'loading') return;
    try {
      const member = await findByPhone(phone);
      if (mine !== customer) return;
      if (member) { selectMember(member); return; }
      mine.status = 'nonmember';
    } catch (e) {
      console.error(e);
      mine.status = 'error';
    }
    if (mine === customer) renderCustomer();
  }

  function loadDraft(next, { phone = '', note = '', customer: who } = {}) {
    draft = next;
    manualPrice = '';
    $('#posPhone').value = phone;
    $('#posDiscount').value = draft.discount.value || '';
    $('#posNote').value = note;
    notice();
    customer = who || { status: 'none' };
    renderCustomer();
    renderOptions();
  }

  /* ── Save ── */
  const snapshot = () => JSON.stringify([draft.id, draft.items, draft.discount, $('#posPhone').value, customer.member?.id, $('#posNote').value]);
  const warnNegative = ledgers => {
    const low = ledgers.find(l => l.totalPoints < 0);
    if (low) ask(`แต้มของสมาชิกติดลบ (${low.totalPoints}) เพราะแลกแต้มไปแล้ว`, true);
  };

  async function save() {
    if (saving || !draft.items.length) return;
    const phone = $('#posPhone').value;
    if (customer.status === 'partial') {
      notice('ยังไม่ได้เลือกลูกค้า: แตะชื่อสมาชิก กรอกเบอร์ให้ครบ 10 หลัก หรือลบเบอร์ออก');
      $('#posPhone').focus();
      return;
    }
    saving = true;
    notice();
    renderBill();
    const mine = draft;
    const sent = snapshot();
    const work = write(mine, phone);
    const timeout = new Promise(res => setTimeout(res, CONFIRM_TIMEOUT_MS, 'timeout'));
    const outcome = work.then(ledgers => finish(mine, sent, ledgers), e => {
      console.error(e);
      if (draft === mine) notice('บันทึกไม่สำเร็จ รายการยังอยู่ครบ กรุณาลองอีกครั้ง');
    });
    if (await Promise.race([outcome, timeout]) === 'timeout' && draft === mine) {
      notice('ยังไม่ได้รับการยืนยันจากระบบ ตรวจอินเทอร์เน็ตและอย่าปิดหน้านี้ กดบันทึกซ้ำได้ บิลจะไม่ซ้ำ');
    }
    saving = false;
    renderBill();
  }

  async function write(d, phone) {
    // Copy everything before the first await: the cart may change while we wait.
    const items = d.items.map(it => ({ ...it, lineTotal: lineTotal(it) }));
    const { subtotal, discountAmount, totalAmount, pointsEarned } = calcTotals(d.items, d.discount, BAHT_PER_POINT);
    const discount = { ...d.discount, amount: discountAmount };
    const note = $('#posNote').value.trim();
    const who = customer;
    const member = who.status === 'member' ? who.member
      : who.status === 'loading' || who.status === 'error' ? await findByPhone(phone) : null;
    const bill = {
      memberId: member?.id || null,
      phoneNumber: member?.phoneNumber || phone || null,
      customerType: member ? 'member' : phone ? 'nonmember' : 'walkin',
      customerName: member ? fullName(member) : '',
      items, subtotal, discount, totalAmount, pointsEarned, note
    };
    if (member) d.memberIds.add(member.id);
    return (d.editing ? updatePosBill : savePosBill)(d.id, bill, [...d.memberIds]);
  }

  function finish(d, sent, ledgers) {
    onBillsChanged();
    if (draft !== d) return; // already moved on to another bill
    if (snapshot() !== sent) {
      notice('บิลก่อนแก้ไขบันทึกแล้ว กดบันทึกอีกครั้งเพื่ออัปเดตรายการล่าสุด');
      return;
    }
    toast(`บันทึกบิล ${$('.pos-total').textContent} สำเร็จ`, 'success');
    const wasEditing = d.editing;
    loadDraft(emptyDraft());
    warnNegative(ledgers);
    if (wasEditing) showView('bills');
  }

  /* ── Bills view ── */
  async function loadBills() {
    const mine = ++billsRequest;
    $('#posDate').value = dayKey(day);
    $('.pos-daysum').textContent = '';
    $('.pos-billlist').innerHTML = '<div class="pos-empty">กำลังโหลด…</div>';
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    try {
      const result = await getBillsByDateRange(start, end);
      if (mine !== billsRequest) return;
      bills = result;
      renderBills();
    } catch (e) {
      console.error(e);
      if (mine === billsRequest) $('.pos-billlist').innerHTML = '<div class="pos-empty">โหลดบิลไม่สำเร็จ <button data-day="reload">ลองอีกครั้ง</button></div>';
    }
  }
  function renderBills() {
    const active = bills.filter(isBillActive);
    $('.pos-daysum').innerHTML = `<div><b>${active.length}</b> บิล</div><div>ยอดขาย <b>${money(active.reduce((s, b) => s + (b.totalAmount || 0), 0))}</b></div>`;
    const q = $('#posBillSearch').value;
    const shown = bills.filter(b => !q || (b.phoneNumber || '').includes(q));
    $('.pos-billlist').innerHTML = shown.map(b => {
      const on = isBillActive(b);
      const who = b.customerName || b.phoneNumber || 'ลูกค้าทั่วไป';
      const open = b.id === openBillId;
      return `
      <div class="pos-card ${on ? '' : 'cancelled'}">
        <button class="pos-card-head" data-open="${esc(b.id)}" aria-expanded="${open}">
          <span><b>${esc(who)}</b><small>${fmtTime(b.createdAt)}${on ? '' : ' · ยกเลิกแล้ว'}</small></span>
          <span class="pos-card-total">${money(b.totalAmount)}</span>
        </button>
        ${open ? `<div class="pos-card-body">
          ${(b.items || []).map(it => `<div class="pos-row"><span>${esc(itemLabel(it))} ${money(linePrice(it))} × ${it.qty}</span><span>${money(lineTotal(it))}</span></div>`).join('') || '<div class="pos-row">บิลแบบเดิม ไม่มีรายการสินค้า</div>'}
          ${b.discount?.amount ? `<div class="pos-row"><span>ส่วนลด${b.discount.type === 'percent' ? ` ${b.discount.value}%` : ''}</span><span>−${money(b.discount.amount)}</span></div>` : ''}
          ${b.phoneNumber ? `<div class="pos-row"><span>เบอร์</span><span>${esc(b.phoneNumber)}</span></div>` : ''}
          ${b.note ? `<div class="pos-row"><span>หมายเหตุ</span><span>${esc(b.note)}</span></div>` : ''}
          <div class="pos-row"><span>สร้างเมื่อ</span><span>${fmtTime(b.createdAt)}</span></div>
          <div class="pos-row"><span>แก้ไขล่าสุด</span><span>${fmtTime(b.updatedAt || b.createdAt)}</span></div>
          <div class="pos-row"><span>สถานะ</span><span>${on ? 'ใช้งาน' : 'ยกเลิก'}</span></div>
          <div class="pos-card-actions">${on
            ? `<button data-bill="edit" data-id="${esc(b.id)}">แก้ไข</button><button class="danger" data-bill="cancel" data-id="${esc(b.id)}">ยกเลิกบิล</button>`
            : `<button data-bill="restore" data-id="${esc(b.id)}">กู้คืน</button>`}</div>
        </div>` : ''}
      </div>`;
    }).join('') || '<div class="pos-empty">ไม่มีบิล</div>';
  }

  async function setActive(bill, isActive, btn) {
    const text = isActive ? `กู้คืนบิล ${money(bill.totalAmount)}?` : `ยกเลิกบิล ${money(bill.totalAmount)}?\nยอดขายและแต้มจะถูกหักออก (กู้คืนได้)`;
    if (!await ask(text)) return;
    btn.disabled = true;
    try {
      const ledgers = await setBillActive(bill.id, bill.memberId, isActive);
      if (!isActive && draft.editing && draft.id === bill.id) loadDraft(emptyDraft());
      toast(isActive ? 'กู้คืนบิลแล้ว' : 'ยกเลิกบิลแล้ว', 'success');
      warnNegative(ledgers);
    } catch (e) {
      console.error(e);
      toast('ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง', 'error');
    }
    onBillsChanged();
    loadBills();
  }

  async function editBill(bill) {
    if (saving) { toast('กำลังบันทึกบิลอยู่ กรุณารอสักครู่', 'error'); return; }
    showView('sell');
    if (draft.items.length && draft.id !== bill.id && !await ask('มีรายการที่ยังไม่บันทึก ล้างแล้วเปิดบิลนี้?')) return;
    // Bills from before the POS have only an amount: carry it over as one line.
    const items = bill.items?.map(({ lineTotal: _, ...it }) => ({ ...it, titaniumFee: it.titaniumFee || 0 })) || [{
      key: 'legacy', category: 'other', name: 'ยอดขาย (บันทึกแบบเดิม)', unitPrice: bill.totalAmount || 0,
      qty: 1, includesJewelry: false, titanium: false, titaniumFee: 0
    }];
    let who = { status: bill.phoneNumber ? 'nonmember' : 'none' }; // not looked up: bills from before joining earn no points
    if (bill.memberId) {
      const member = getMembers().find(m => m.id === bill.memberId) || await getMember(bill.memberId).catch(console.error);
      if (!member) { toast('โหลดข้อมูลสมาชิกไม่สำเร็จ กรุณาลองอีกครั้ง', 'error'); return; }
      who = { status: 'member', member };
    }
    loadDraft({
      id: bill.id, editing: true, items, label: `${fmtTime(bill.createdAt)} · ${money(bill.totalAmount)}`,
      discount: { type: bill.discount?.type || 'baht', value: bill.discount?.value || 0 },
      memberIds: new Set(bill.memberId ? [bill.memberId] : [])
    }, { customer: who, phone: who.member?.phoneNumber || bill.phoneNumber || '', note: bill.note || '' });
  }

  /* ── Views and events ── */
  function showView(view) {
    root.querySelectorAll('.pos-view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    root.querySelectorAll('[data-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== view));
    if (view === 'bills') loadBills();
  }
  function measureHeader() {
    const h = document.querySelector('.admin-header')?.offsetHeight;
    if (h) root.style.setProperty('--pos-top', h + 'px');
  }

  root.addEventListener('click', async e => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    const d = btn.dataset;
    if (d.confirm) answer(d.confirm === 'yes');
    else if (d.view) showView(d.view);
    else if (d.cat) { category = d.cat; manualPrice = ''; renderPicker(); }
    else if (d.price) add(makePriceItem(category, Number(d.price)));
    else if (d.service) add(makeServiceItem(d.service));
    else if (d.key) pressKey(d.key);
    else if (d.disc) { draft.discount.type = d.disc; renderBill(); }
    else if (d.line) {
      const i = Number(d.i), it = draft.items[i];
      if (d.line === 'plus') it.qty++;
      else if (d.line === 'minus') it.qty = Math.max(1, it.qty - 1);
      else if (d.line === 'titanium') toggleTitanium(draft.items, i);
      else draft.items.splice(i, 1);
      changed();
    }
    else if (d.member) selectMember(getMembers().find(m => m.id === d.member));
    else if (d.act === 'clear-customer') { $('#posPhone').value = ''; lookup(); $('#posPhone').focus(); }
    else if (d.act === 'save') save();
    else if (d.act === 'clear') { if (await ask(draft.editing ? 'เลิกแก้ไขบิลนี้? บิลเดิมจะไม่เปลี่ยน' : 'ล้างรายการทั้งหมด?')) loadDraft(emptyDraft()); }
    else if (d.act === 'cancel-edit') { if (await ask('เลิกแก้ไขบิลนี้? บิลเดิมจะไม่เปลี่ยน')) loadDraft(emptyDraft()); }
    else if (d.day) {
      if (d.day === '0') day = new Date();
      else if (d.day !== 'reload') day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + Number(d.day));
      loadBills();
    }
    else if (d.open) { openBillId = openBillId === d.open ? null : d.open; renderBills(); }
    else if (d.bill) {
      const bill = bills.find(b => b.id === d.id);
      if (d.bill === 'edit') editBill(bill);
      else setActive(bill, d.bill === 'restore', btn);
    }
  });
  const digitsOnly = el => { el.value = el.value.replace(/\D/g, ''); };
  $('#posPhone').addEventListener('input', e => { digitsOnly(e.target); lookup(); });
  $('#posDiscount').addEventListener('input', e => { digitsOnly(e.target); draft.discount.value = Number(e.target.value) || 0; renderBill(); });
  $('#posBillSearch').addEventListener('input', e => { digitsOnly(e.target); renderBills(); });
  $('#posDate').addEventListener('change', e => {
    if (!e.target.value) return;
    const [y, m, dd] = e.target.value.split('-').map(Number);
    day = new Date(y, m - 1, dd);
    loadBills();
  });
  new ResizeObserver(measureHeader).observe(document.querySelector('.admin-header'));

  renderPicker();
  renderCustomer();
  return {
    editBill,
    onMembersChanged() {
      if (customer.status === 'member') {
        const fresh = getMembers().find(m => m.id === customer.member.id);
        if (fresh) customer.member = fresh;
      }
      if (customer.status === 'member' || customer.status === 'partial') renderCustomer();
    },
    onShow() { if (!$('[data-pane="bills"]').classList.contains('hidden')) loadBills(); }
  };
}
