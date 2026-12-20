// Shared SwapX API, Auth, Formatting & UI Helpers

const TOKEN_KEY = 'swapx_token';

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

function applySavedTheme() {
  const saved = localStorage.getItem('swapx_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('swapx_theme', next);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInr(amount) {
  const num = Number(amount || 0);
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function showToast(message, type = 'info') {
  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

async function api(path, method = 'GET', body = null, isFormData = false) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && !isFormData) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method,
    headers,
    body: body ? (isFormData ? body : JSON.stringify(body)) : undefined
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/login') && !path.startsWith('/api/signup')) {
      setToken(null);
      if (!window.location.pathname.endsWith('login.html')) {
        window.location.href = 'login.html';
      }
    }
    const err = new Error(data.error || data.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    err.data = data;
    throw err;
  }
  return data;
}

async function downloadAuthenticatedFile(url, filename = 'notes.pdf') {
  const token = getToken();
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Download failed');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

function skeletonCardsHtml(count = 6) {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="skeleton-card">
        <div class="skeleton skeleton-thumb"></div>
        <div class="skeleton skeleton-line med"></div>
        <div class="skeleton skeleton-line short"></div>
      </div>`
    )
    .join('');
}

function skeletonListHtml(count = 4) {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="list-item">
        <div style="flex:1">
          <div class="skeleton skeleton-line med" style="margin:0 0 8px"></div>
          <div class="skeleton skeleton-line short" style="margin:0"></div>
        </div>
      </div>`
    )
    .join('');
}

function statusBadge(status) {
  const s = String(status || '').toUpperCase();
  if (['COMPLETED', 'VERIFIED', 'PAYMENT_COMPLETED', 'CONFIRMED', 'ACTIVE', 'RESOLVED_RELEASE'].includes(s)) {
    return `<span class="badge badge-success">${escapeHtml(s)}</span>`;
  }
  if (['PENDING', 'PAYMENT_PENDING', 'VERIFICATION_PENDING', 'PAYMENT_VERIFICATION_PENDING', 'HANDOVER_PENDING', 'HANDOVER_CONFIRMED', 'ACCEPTED', 'UNDER_REVIEW'].includes(s)) {
    return `<span class="badge badge-warning">${escapeHtml(s)}</span>`;
  }
  if (['CANCELLED', 'REJECTED', 'FAILED', 'DISPUTED', 'OPEN', 'SUSPENDED'].includes(s)) {
    return `<span class="badge badge-danger">${escapeHtml(s)}</span>`;
  }
  if (['REFUNDED', 'RESOLVED_REFUND', 'RESERVED', 'SOLD'].includes(s)) {
    return `<span class="badge badge-info">${escapeHtml(s)}</span>`;
  }
  return `<span class="badge badge-neutral">${escapeHtml(s || 'UNKNOWN')}</span>`;
}

applySavedTheme();

window.SwapX = {
  getToken,
  setToken,
  toggleTheme,
  escapeHtml,
  formatInr,
  formatDate,
  showToast,
  api,
  downloadAuthenticatedFile,
  skeletonCardsHtml,
  skeletonListHtml,
  statusBadge
};
