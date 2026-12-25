// members.js — helpers for showing and finding members. No Firebase import.
import { escapeHtml as esc } from './pos-data.js';

export const fullName = m => `${m.firstName || ''} ${m.lastName || ''}`.trim();
export const formatPhone = p => String(p || '').replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');

/** Any part of the phone number, so the last 4 digits work too. */
export const matchPhone = (members, digits) => members.filter(m => (m.phoneNumber || '').includes(digits));

/** Phone, real name or LINE name. */
export function matchMembers(members, text) {
  const q = text.trim().toLowerCase();
  const digits = /^[\d\s-]+$/.test(q) ? q.replace(/\D/g, '') : '';
  return members.filter(m => (digits && (m.phoneNumber || '').includes(digits))
    || `${fullName(m)} ${m.lineName || ''}`.toLowerCase().includes(q));
}

/** LINE picture on top of the first letter; the letter shows if the picture is missing or fails. */
export function avatarHtml(m) {
  const pic = /^https:\/\//.test(m.linePicture || '') ? `<img src="${esc(m.linePicture)}" alt="" onerror="this.remove()">` : '';
  return `<span class="avatar">${esc([...(fullName(m) || '?')][0])}${pic}</span>`;
}
