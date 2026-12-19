(function () {
  const { api, escapeHtml, formatDate, formatInr, showToast, skeletonListHtml, statusBadge } = window.SwapX;

  let currentTab = 'students';

  async function initAdmin() {
    if (!window.SwapX.getToken()) {
      window.location.href = 'login.html?role=admin';
      return;
    }
    try {
      const me = await api('/api/me');
      if (!me.user || !me.user.isAdmin) {
        showToast('Administrator access required.', 'error');
        window.location.href = 'market.html';
        return;
      }
      document.getElementById('adminIdentity').textContent = `${me.user.name} (${me.user.email})`;
      await loadAllAdminData();
    } catch (err) {
      showToast(err.message || 'Authentication failed', 'error');
      window.location.href = 'login.html?role=admin';
    }
  }

  async function loadAllAdminData() {
    document.getElementById('tabStudents').innerHTML = skeletonListHtml(4);
    document.getElementById('tabWallets').innerHTML = skeletonListHtml(4);
    document.getElementById('tabTransactions').innerHTML = skeletonListHtml(4);
    document.getElementById('tabDisputes').innerHTML = skeletonListHtml(3);
    document.getElementById('tabLogs').innerHTML = skeletonListHtml(4);

    try {
      const [studentsRes, walletsRes, txRes, disputesRes, logsRes] = await Promise.all([
        api('/api/admin/students'),
        api('/api/admin/wallets'),
        api('/api/admin/transactions'),
        api('/api/admin/disputes'),
        api('/api/admin/logs')
      ]);

      const students = studentsRes.data || [];
      const wallets = walletsRes.data || [];
      const jpvmTx = txRes.data?.jpvmTransactions || [];
      const payments = txRes.data?.paymentRecords || [];
      const disputes = disputesRes.data || [];
      const logs = logsRes.data || [];

      document.getElementById('statUsers').textContent = students.length;
      document.getElementById('statWallets').textContent = wallets.length;
      document.getElementById('statDisputes').textContent = disputes.filter((d) => ['OPEN', 'UNDER_REVIEW'].includes(d.dispute_status)).length;
      document.getElementById('statTx').textContent = jpvmTx.length + payments.length;

      renderStudents(students);
      renderWallets(wallets);
      renderTransactions(jpvmTx, payments);
      renderDisputes(disputes);
      renderLogs(logs);
    } catch (err) {
      showToast(err.message || 'Failed to load admin data', 'error');
    }
  }

  function renderStudents(students) {
    const el = document.getElementById('tabStudents');
    if (!students.length) {
      el.innerHTML = '<div class="empty-state">No users registered yet.</div>';
      return;
    }
    el.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>USN</th><th>Name &amp; Email</th><th>Dept / Sem</th><th>Roles</th><th>Trust Score</th><th>Status</th><th>Update Trust</th></tr>
          </thead>
          <tbody>
            ${students
              .map((s) => {
                const roles = [
                  s.is_buyer ? 'Buyer' : null,
                  s.is_seller ? 'Seller' : null,
                  s.is_tutor ? 'Tutor' : null,
                  s.is_admin ? 'Admin' : null
                ].filter(Boolean).join(', ');
                return `
                  <tr>
                    <td><strong>${escapeHtml(s.usn)}</strong></td>
                    <td><div>${escapeHtml(s.name)}</div><small style="color:var(--text-muted)">${escapeHtml(s.email)}</small></td>
                    <td>${escapeHtml(s.dept)} / Sem ${escapeHtml(s.semester)}</td>
                    <td>${escapeHtml(roles || 'User')}</td>
                    <td><strong>${escapeHtml(s.trust_score)}</strong></td>
                    <td>${s.is_active ? statusBadge('ACTIVE') : statusBadge('SUSPENDED')}</td>
                    <td>
                      <div style="display:flex; gap:6px; align-items:center;">
                        <input type="number" class="form-control" style="width:90px; padding:5px 8px;" value="${escapeHtml(s.trust_score)}" id="trust-${escapeHtml(s.usn)}">
                        <button class="btn btn-primary btn-sm" onclick="window.__adminSaveTrust('${escapeHtml(s.usn)}')">Save</button>
                      </div>
                    </td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderWallets(wallets) {
    const el = document.getElementById('tabWallets');
    if (!wallets.length) {
      el.innerHTML = '<div class="empty-state">No wallets found.</div>';
      return;
    }
    el.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>USN</th><th>Name</th><th>Available Tokens</th><th>Locked Tokens</th><th>Starter Grant</th><th>Updated</th></tr></thead>
          <tbody>
            ${wallets
              .map(
                (w) => `
              <tr>
                <td><strong>${escapeHtml(w.usn)}</strong></td>
                <td>${escapeHtml(w.name || '—')}</td>
                <td><strong>${escapeHtml(w.available_balance)} T</strong></td>
                <td>${escapeHtml(w.locked_balance)} T</td>
                <td>${w.starter_grant_claimed ? statusBadge('VERIFIED') : statusBadge('PENDING')}</td>
                <td>${formatDate(w.updated_at)}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderTransactions(jpvmTx, payments) {
    const el = document.getElementById('tabTransactions');
    el.innerHTML = `
      <h3 style="margin:0 0 10px;">JPVM Token Ledger (${jpvmTx.length})</h3>
      <div class="table-wrap" style="margin-bottom:24px;">
        <table class="data-table">
          <thead><tr><th>ID</th><th>Type</th><th>From</th><th>To</th><th>Tokens</th><th>Status</th><th>Date</th></tr></thead>
          <tbody>
            ${
              jpvmTx.length
                ? jpvmTx
                    .map(
                      (t) => `
                  <tr>
                    <td>#${t.transaction_id}</td>
                    <td>${escapeHtml(t.transaction_type)}</td>
                    <td>${escapeHtml(t.sender_usn || 'SYSTEM')}</td>
                    <td>${escapeHtml(t.receiver_usn || 'SYSTEM')}</td>
                    <td><strong>${escapeHtml(t.token_amount)} T</strong></td>
                    <td>${statusBadge(t.transaction_status)}</td>
                    <td>${formatDate(t.created_at)}</td>
                  </tr>`
                    )
                    .join('')
                : '<tr><td colspan="7">No JPVM transactions yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>
      <h3 style="margin:0 0 10px;">Payment Records (${payments.length})</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>ID</th><th>Method</th><th>Buyer</th><th>Payee</th><th>Amount</th><th>Status</th><th>Reference</th><th>Date</th></tr></thead>
          <tbody>
            ${
              payments.length
                ? payments
                    .map(
                      (p) => `
                  <tr>
                    <td>#${p.payment_id}</td>
                    <td><span class="badge badge-neutral">${escapeHtml(p.payment_method)}</span></td>
                    <td>${escapeHtml(p.buyer_usn)}</td>
                    <td>${escapeHtml(p.payee_usn)}</td>
                    <td><strong>${formatInr(p.payment_amount)}</strong></td>
                    <td>${statusBadge(p.payment_status)}</td>
                    <td><small>${escapeHtml(p.provider_reference || p.payment_reference)}</small></td>
                    <td>${formatDate(p.created_at)}</td>
                  </tr>`
                    )
                    .join('')
                : '<tr><td colspan="8">No payment records yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
  }

  function renderDisputes(disputes) {
    const el = document.getElementById('tabDisputes');
    if (!disputes.length) {
      el.innerHTML = '<div class="empty-state">No disputes raised.</div>';
      return;
    }
    el.innerHTML = `
      <div class="list-stack">
        ${disputes
          .map((d) => {
            const isOpen = ['OPEN', 'UNDER_REVIEW'].includes(d.dispute_status);
            return `
              <div class="card">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                  <strong>Dispute #${d.dispute_id} · Tx #${d.transaction_id} (${escapeHtml(d.token_amount || 0)} T)</strong>
                  ${statusBadge(d.dispute_status)}
                </div>
                <p style="margin:8px 0; color:var(--text-muted); font-size:0.9rem;">
                  Raised by <strong>${escapeHtml(d.raised_by_usn)}</strong> against <strong>${escapeHtml(d.against_usn)}</strong> · ${formatDate(d.created_at)}
                </p>
                <p style="margin:0 0 10px;">${escapeHtml(d.reason)}</p>
                ${
                  isOpen
                    ? `<div style="display:flex; gap:8px; flex-wrap:wrap;">
                        <button class="btn btn-success btn-sm" onclick="window.__adminResolveDispute(${d.dispute_id}, 'RELEASE')">Resolve: Release</button>
                        <button class="btn btn-danger btn-sm" onclick="window.__adminResolveDispute(${d.dispute_id}, 'REFUND')">Resolve: Refund</button>
                       </div>`
                    : `<small style="color:var(--text-muted)">Resolution: ${escapeHtml(d.resolution || 'Resolved')}</small>`
                }
              </div>`;
          })
          .join('')}
      </div>`;
  }

  function renderLogs(logs) {
    const el = document.getElementById('tabLogs');
    if (!logs.length) {
      el.innerHTML = '<div class="empty-state">No audit logs recorded yet.</div>';
      return;
    }
    el.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>ID</th><th>Action</th><th>Actor</th><th>Target</th><th>Entity</th><th>Date</th></tr></thead>
          <tbody>
            ${logs
              .map(
                (l) => `
              <tr>
                <td>#${l.log_id}</td>
                <td><strong>${escapeHtml(l.action_type)}</strong></td>
                <td>${escapeHtml(l.actor_usn || 'SYSTEM')}</td>
                <td>${escapeHtml(l.usn || '—')}</td>
                <td>${escapeHtml(l.entity_type)} #${escapeHtml(l.entity_id || '—')}</td>
                <td>${formatDate(l.created_at)}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  window.__adminSaveTrust = async function (usn) {
    const input = document.getElementById(`trust-${usn}`);
    const trustScore = Number(input.value);
    try {
      await api(`/api/admin/students/${encodeURIComponent(usn)}/trust-score`, 'PATCH', { trustScore });
      showToast(`Updated trust score for ${usn}`, 'success');
      await loadAllAdminData();
    } catch (err) {
      showToast(err.message || 'Failed to update trust score', 'error');
    }
  };

  window.__adminResolveDispute = async function (disputeId, decision) {
    try {
      await api(`/api/admin/disputes/${disputeId}/resolve`, 'POST', {
        decision,
        resolutionNote: `Resolved by admin (${decision})`
      });
      showToast(`Dispute #${disputeId} resolved (${decision})`, 'success');
      await loadAllAdminData();
    } catch (err) {
      showToast(err.message || 'Failed to resolve dispute', 'error');
    }
  };

  document.getElementById('adminTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    currentTab = btn.dataset.tab;
    document.querySelectorAll('#adminTabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    const map = {
      students: 'tabStudents',
      wallets: 'tabWallets',
      transactions: 'tabTransactions',
      disputes: 'tabDisputes',
      logs: 'tabLogs',
      security: 'tabSecurity'
    };
    Object.entries(map).forEach(([k, id]) => {
      document.getElementById(id).classList.toggle('hidden', k !== currentTab);
    });
  });

  document.getElementById('refreshAdminBtn').addEventListener('click', loadAllAdminData);
  document.getElementById('adminLogoutBtn').addEventListener('click', () => {
    window.SwapX.setToken(null);
    window.location.href = 'login.html?role=admin';
  });

  document.getElementById('adminPwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/me/password', 'PUT', {
        currentPassword: document.getElementById('curPw').value,
        newPassword: document.getElementById('newPw').value
      });
      showToast('Admin password updated successfully.', 'success');
      e.target.reset();
    } catch (err) {
      showToast(err.message || 'Failed to update password', 'error');
    }
  });

  initAdmin();
})();
