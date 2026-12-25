// line.js — LINE login in the browser, using LINE's LIFF SDK.
import { LIFF_ID } from './firebase-config.js';

const SDK = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
let ready;

function loadLiff() {
  ready ??= (async () => {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = SDK; s.onload = res; s.onerror = () => rej(new Error('LIFF SDK failed to load'));
      document.head.appendChild(s);
    });
    await window.liff.init({ liffId: LIFF_ID });
    return window.liff;
  })().catch(e => { ready = undefined; throw e; });
  return ready;
}

/** True when the page was opened inside LINE, or LINE has just sent the customer back after login. */
export function shouldResumeLine() {
  const q = new URLSearchParams(location.search);
  if (q.has('error')) return false; // the customer pressed cancel
  return (q.has('code') && q.has('state')) || q.has('liff.state') || / Line\//.test(navigator.userAgent);
}

/** Returns a LINE ID token, or null when the browser is leaving for LINE's login page. */
export async function getLineIdToken() {
  const liff = await loadLiff();
  if (location.search) history.replaceState(null, '', location.pathname); // drop the one-time login code
  if (liff.isLoggedIn()) {
    const token = liff.getIDToken();
    const exp = liff.getDecodedIDToken()?.exp || 0;
    if (token && exp * 1000 > Date.now() + 30000) return token;
    // LIFF keeps the login for longer than its ID token is valid
    if (liff.isInClient()) throw new Error('LINE ID token expired');
    liff.logout();
  }
  liff.login({ redirectUri: location.origin + '/' });
  return null;
}

export async function lineLogout() {
  const liff = await loadLiff();
  if (liff.isLoggedIn()) liff.logout();
}
