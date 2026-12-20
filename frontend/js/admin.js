(function () {
  const { api, escapeHtml, formatDate, formatInr, showToast, skeletonListHtml, statusBadge, getToken } = window.SwapX;

  let currentSection = 'overview';
  let currentAdminUsn = '';
  const state = {
    users: { search: '', status: 'ALL', role: 'ALL', page: 1, limit: 15 },
    products: { search: '', moderationStatus: 'ALL', status: 'ALL', page: 1, limit: 15 },
    orders: { search: '', paymentMethod: 'ALL', orderStatus: 'ALL', disputedOnly: false, page: 1, limit: 15 },
    tutors: { search: '', moderationStatus: 'ALL', accountStatus: 'ALL', page: 1, limit: 15 },
    files: { search: '', type: 'ALL', page: 1, limit: 15 },
    audit: { search: '', targetType: 'ALL', page: 1, limit: 20 }
  };

  const SECTION_META = {
    overview: { title: 'Moderation Overview', sub: 'Platform health, moderation queues, and recent administrative actions.', container: 'secOverview' },
    users: { title: 'User Management', sub: 'Search users, inspect marketplace activity, suspend/reactivate accounts, or safely remove empty accounts.', container: 'secUsers' },
    products: { title: 'Product Management', sub: 'Hide or remove inappropriate listings without disturbing historical order records.', container: 'secProducts' },
    orders: { title: 'Order Monitoring', sub: 'Inspect orders, payment records, and disputed transactions.', container: 'secOrders' },
    tutors: { title: 'Tutor Management', sub: 'Moderate tutor listings, inspect uploaded notes, and manage tutor account status.', container: 'secTutors' },
    files: { title: 'PDFs & Uploads', sub: 'Preview uploaded PDFs/images and safely remove inappropriate files.', container: 'secFiles' },
    audit: { title: 'Moderation History', sub: 'Immutable audit trail of all administrative moderation actions.', container: 'secAudit' },
    disputes: { title: 'Disputes', sub: 'Review and resolve JPVM escrow disputes.', container: 'secDisputes' },
    wallets: { title: 'Wallets & Ledger', sub: 'Inspect JPVM token wallets and payment records.', container: 'secWallets' },
    security: { title: 'Admin Password', sub: 'Update your administrator account password.', container: 'secSecurity' }
  };

  async function initAdmin() {
    if (!getToken()) {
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
      currentAdminUsn = me.user.usn;
      document.getElementById('adminIdentity').textContent = `${me.user.name} (${me.user.usn})`;
      await loadCurrentSection();
    } catch (err) {
      showToast(err.message || 'Authentication failed', 'error');
      window.location.href = 'login.html?role=admin';
    }
  }

  function switchSection(section) {
    currentSection = section;
    const meta = SECTION_META[section];
    document.getElementById('sectionHeading').textContent = meta.title;
    document.getElementById('sectionSubheading').textContent = meta.sub;
    document.querySelectorAll('#adminSidebar .admin-nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.section === section);
    });
    Object.entries(SECTION_META).forEach(([k, v]) => {
      document.getElementById(v.container).classList.toggle('hidden', k !== section);
    });
    loadCurrentSection();
  }

  async function loadCurrentSection() {
    try {
      if (currentSection === 'overview') await loadOverview();
      else if (currentSection === 'users') await loadUsers();
      else if (currentSection === 'products') await loadProducts();
      else if (currentSection === 'orders') await loadOrders();
      else if (currentSection === 'tutors') await loadTutors();
      else if (currentSection === 'files') await loadFiles();
      else if (currentSection === 'audit') await loadAuditLogs();
      else if (currentSection === 'disputes') await loadDisputes();
      else if (currentSection === 'wallets') await loadWallets();
    } catch (err) {
      showToast(err.message || 'Failed to load section data', 'error');
    }
  }

  function renderPagination(pagination, onPageChangeFnName) {
    if (!pagination) return '';
    const { page, totalPages, total } = pagination;
    return `
      <div class="pagination-bar">
        <span>Page <strong>${page}</strong> of <strong>${totalPages}</strong> (${total} total)</span>
        <div class="action-group">
          <button class="btn btn-outline btn-sm" ${page <= 1 ? 'disabled' : ''} onclick="window.${onPageChangeFnName}(${page - 1})">Previous</button>
          <button class="btn btn-outline btn-sm" ${page >= totalPages ? 'disabled' : ''} onclick="window.${onPageChangeFnName}(${page + 1})">Next</button>
        </div>
      </div>`;
  }

  // ── Modal Helpers ────────────────────────────────────────────────────────────
  function openActionModal({ title, message, requireReason = true, defaultReason = '', confirmLabel = 'Confirm', confirmClass = 'btn-primary', onConfirm }) {
    const backdrop = document.getElementById('actionModalBackdrop');
    const titleEl = document.getElementById('actionModalTitle');
    const msgEl = document.getElementById('actionModalMessage');
    const reasonGroup = document.getElementById('actionReasonGroup');
    const reasonInput = document.getElementById('actionModalReason');
    const errorEl = document.getElementById('actionModalError');
    const confirmBtn = document.getElementById('actionModalConfirm');

    titleEl.textContent = title;
    msgEl.textContent = message;
    reasonGroup.classList.toggle('hidden', !requireReason && !defaultReason);
    reasonInput.value = defaultReason || '';
    errorEl.classList.add('hidden');
    errorEl.textContent = '';
    confirmBtn.textContent = confirmLabel;
    confirmBtn.className = `btn ${confirmClass}`;

    const close = () => backdrop.classList.remove('open');
    document.getElementById('actionModalClose').onclick = close;
    document.getElementById('actionModalCancel').onclick = close;

    confirmBtn.onclick = async () => {
      const reason = reasonInput.value.trim();
      if (requireReason && !reason) {
        errorEl.textContent = 'Please provide a reason for this moderation action.';
        errorEl.classList.remove('hidden');
        return;
      }
      confirmBtn.disabled = true;
      try {
        await onConfirm(reason);
        close();
      } catch (err) {
        errorEl.textContent = err.message || 'Action failed';
        errorEl.classList.remove('hidden');
      } finally {
        confirmBtn.disabled = false;
      }
    };

    backdrop.classList.add('open');
  }

  function openDetailModal(title, html) {
    document.getElementById('detailModalTitle').textContent = title;
    document.getElementById('detailModalBody').innerHTML = html;
    document.getElementById('detailModalBackdrop').classList.add('open');
  }

  document.getElementById('detailModalClose').addEventListener('click', () => {
    document.getElementById('detailModalBackdrop').classList.remove('open');
  });

  // ── Overview ─────────────────────────────────────────────────────────────────
  async function loadOverview() {
    const el = document.getElementById('secOverview');
    el.innerHTML = skeletonListHtml(4);
    const res = await api('/api/admin/overview');
    const d = res.data;
    el.innerHTML = `
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-label">Users (Active / Suspended)</div><div class="stat-value">${d.users.total}</div><small style="color:var(--text-muted)">${d.users.active} active · ${d.users.suspended} suspended</small></div>
        <div class="stat-card"><div class="stat-label">Products (Active / Moderated)</div><div class="stat-value">${d.products.total}</div><small style="color:var(--text-muted)">${d.products.active} active · ${d.products.moderated} hidden/removed</small></div>
        <div class="stat-card"><div class="stat-label">Orders (Disputed)</div><div class="stat-value">${d.orders.total}</div><small style="color:var(--text-muted)">${d.orders.disputed} disputed · ${d.openDisputes} open disputes</small></div>
        <div class="stat-card"><div class="stat-label">Tutors &amp; Uploads</div><div class="stat-value">${d.tutors.total} / ${d.files}</div><small style="color:var(--text-muted)">${d.tutors.active} active tutors · ${d.wallets} wallets</small></div>
      </div>
      <div class="card">
        <h3 style="margin:0 0 12px;">Recent Moderation Actions</h3>
        ${d.recentActions && d.recentActions.length ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Time</th><th>Admin</th><th>Action</th><th>Target</th><th>Reason</th></tr></thead>
              <tbody>
                ${d.recentActions.map((a) => `
                  <tr>
                    <td>${formatDate(a.created_at)}</td>
                    <td><strong>${escapeHtml(a.admin_usn)}</strong></td>
                    <td>${statusBadge(a.action)}</td>
                    <td>${escapeHtml(a.target_type)} #${escapeHtml(a.target_id)}</td>
                    <td>${escapeHtml(a.reason || '—')}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>` : '<div class="empty-state">No moderation actions recorded yet.</div>'}
      </div>`;
  }

  // ── Users ────────────────────────────────────────────────────────────────────
  async function loadUsers() {
    const el = document.getElementById('secUsers');
    const q = new URLSearchParams(state.users).toString();
    const res = await api(`/api/admin/users?${q}`);
    const users = res.data || [];
    el.innerHTML = `
      <div class="toolbar-row">
        <input id="userSearch" class="form-control" placeholder="Search by USN, name, or email..." value="${escapeHtml(state.users.search)}">
        <select id="userStatusFilter" class="form-control">
          <option value="ALL" ${state.users.status === 'ALL' ? 'selected' : ''}>All Statuses</option>
          <option value="ACTIVE" ${state.users.status === 'ACTIVE' ? 'selected' : ''}>Active</option>
          <option value="SUSPENDED" ${state.users.status === 'SUSPENDED' ? 'selected' : ''}>Suspended</option>
        </select>
        <select id="userRoleFilter" class="form-control">
          <option value="ALL" ${state.users.role === 'ALL' ? 'selected' : ''}>All Roles</option>
          <option value="BUYER" ${state.users.role === 'BUYER' ? 'selected' : ''}>Buyers</option>
          <option value="SELLER" ${state.users.role === 'SELLER' ? 'selected' : ''}>Sellers</option>
          <option value="TUTOR" ${state.users.role === 'TUTOR' ? 'selected' : ''}>Tutors</option>
          <option value="ADMIN" ${state.users.role === 'ADMIN' ? 'selected' : ''}>Admins</option>
        </select>
        <button class="btn btn-primary btn-sm" id="userFilterBtn">Apply</button>
      </div>
      ${users.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>USN</th><th>Name &amp; Email</th><th>Dept / Sem</th><th>Registered</th><th>Status</th><th>Trust</th><th>Actions</th></tr></thead>
            <tbody>
              ${users.map((u) => `
                <tr>
                  <td><strong>${escapeHtml(u.usn)}</strong>${u.is_admin ? ' <span class="badge badge-primary">ADMIN</span>' : ''}</td>
                  <td><div>${escapeHtml(u.name)}</div><small style="color:var(--text-muted)">${escapeHtml(u.email)}</small></td>
                  <td>${escapeHtml(u.dept)} / Sem ${escapeHtml(u.semester)}</td>
                  <td>${formatDate(u.created_at)}</td>
                  <td>${u.is_active ? statusBadge('ACTIVE') : statusBadge('SUSPENDED')}</td>
                  <td><strong>${escapeHtml(u.trust_score)}</strong></td>
                  <td>
                    <div class="action-group">
                      <button class="btn btn-outline btn-sm" onclick="window.__admViewUser('${escapeHtml(u.usn)}')">Details</button>
                      ${u.usn !== currentAdminUsn ? (
                        u.is_active
                          ? `<button class="btn btn-danger btn-sm" onclick="window.__admSuspendUser('${escapeHtml(u.usn)}')">Suspend</button>`
                          : `<button class="btn btn-success btn-sm" onclick="window.__admReactivateUser('${escapeHtml(u.usn)}')">Reactivate</button>`
                      ) : ''}
                      ${u.usn !== currentAdminUsn && !u.is_admin ? `<button class="btn btn-outline btn-sm" onclick="window.__admDeleteUser('${escapeHtml(u.usn)}')">Delete</button>` : ''}
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${renderPagination(res.pagination, '__admUsersPage')}
      ` : '<div class="empty-state"><i class="fa-solid fa-users-slash"></i><p>No users match your filters.</p></div>'}`;

    document.getElementById('userFilterBtn').onclick = () => {
      state.users.search = document.getElementById('userSearch').value.trim();
      state.users.status = document.getElementById('userStatusFilter').value;
      state.users.role = document.getElementById('userRoleFilter').value;
      state.users.page = 1;
      loadUsers();
    };
  }

  window.__admUsersPage = (p) => { state.users.page = p; loadUsers(); };
  window.__admViewUser = async (usn) => {
    const res = await api(`/api/admin/users/${encodeURIComponent(usn)}`);
    const { user, wallet, products, orders, tutorListings } = res.data;
    openDetailModal(`User Details — ${user.usn}`, `
      <div class="detail-grid">
        <div class="detail-box"><small>Name</small><strong>${escapeHtml(user.name)}</strong></div>
        <div class="detail-box"><small>Email</small><strong>${escapeHtml(user.email)}</strong></div>
        <div class="detail-box"><small>Dept / Sem</small><strong>${escapeHtml(user.dept)} / Sem ${escapeHtml(user.semester)}</strong></div>
        <div class="detail-box"><small>Status</small>${user.is_active ? statusBadge('ACTIVE') : statusBadge('SUSPENDED')}</div>
        <div class="detail-box"><small>Wallet Balance</small><strong>${escapeHtml(wallet.available_balance)} T (Locked: ${escapeHtml(wallet.locked_balance)} T)</strong></div>
        <div class="detail-box"><small>Trust Score</small><strong>${escapeHtml(user.trust_score)}</strong></div>
      </div>
      ${user.suspended_reason ? `<div class="card" style="margin-bottom:12px; border-left:3px solid var(--danger);"><strong>Suspension Reason:</strong> ${escapeHtml(user.suspended_reason)}</div>` : ''}
      <h4>Products (${products.length})</h4>
      ${products.length ? `<p style="font-size:0.88rem; color:var(--text-muted);">${products.map((p) => `#${p.product_id} ${escapeHtml(p.product_name)} (${p.product_status} / ${p.moderation_status})`).join('<br>')}</p>` : '<p style="color:var(--text-muted)">No products listed.</p>'}
      <h4>Orders (${orders.length})</h4>
      ${orders.length ? `<p style="font-size:0.88rem; color:var(--text-muted);">${orders.map((o) => `Order #${o.order_id} · ${formatInr(o.total_amount)} · ${o.payment_method} · ${o.order_status}`).join('<br>')}</p>` : '<p style="color:var(--text-muted)">No orders.</p>'}
      <h4>Tutor Listings (${tutorListings.length})</h4>
      ${tutorListings.length ? `<p style="font-size:0.88rem; color:var(--text-muted);">${tutorListings.map((t) => `Tutor #${t.tutor_id} · ${t.tokens_per_session} T/session · ${t.moderation_status}`).join('<br>')}</p>` : '<p style="color:var(--text-muted)">No tutor listings.</p>'}
    `);
  };
  window.__admSuspendUser = (usn) => openActionModal({
    title: `Suspend User ${usn}`,
    message: 'Suspended users cannot log in and their active JWT sessions will be rejected immediately.',
    confirmLabel: 'Suspend User',
    confirmClass: 'btn-danger',
    onConfirm: async (reason) => {
      await api(`/api/admin/users/${encodeURIComponent(usn)}/suspend`, 'PATCH', { reason });
      showToast(`User ${usn} suspended.`, 'success');
      await loadUsers();
    }
  });
  window.__admReactivateUser = (usn) => openActionModal({
    title: `Reactivate User ${usn}`,
    message: 'Restore login and marketplace access for this user.',
    requireReason: false,
    defaultReason: 'Reactivated by administrator',
    confirmLabel: 'Reactivate',
    confirmClass: 'btn-success',
    onConfirm: async (reason) => {
      await api(`/api/admin/users/${encodeURIComponent(usn)}/reactivate`, 'PATCH', { reason });
      showToast(`User ${usn} reactivated.`, 'success');
      await loadUsers();
    }
  });
  window.__admDeleteUser = (usn) => openActionModal({
    title: `Delete User ${usn}`,
    message: 'Permanent deletion is only allowed when the user has no orders, transactions, disputes, bookings, or wallet balance.',
    confirmLabel: 'Delete Permanently',
    confirmClass: 'btn-danger',
    onConfirm: async (reason) => {
      try {
        await api(`/api/admin/users/${encodeURIComponent(usn)}`, 'DELETE', { reason });
        showToast(`User ${usn} permanently deleted.`, 'success');
        await loadUsers();
      } catch (err) {
        if (err.code === 'CANNOT_DELETE_HAS_RECORDS') {
          showToast('User has financial/order history. Use Anonymize or Suspend instead.', 'warning');
          openActionModal({
            title: `Anonymize User ${usn} Instead?`,
            message: err.message + ' Click Anonymize to scrub personal info while preserving financial records.',
            defaultReason: reason || 'Anonymized to preserve financial records',
            confirmLabel: 'Anonymize Account',
            confirmClass: 'btn-danger',
            onConfirm: async (anonReason) => {
              await api(`/api/admin/users/${encodeURIComponent(usn)}/anonymize`, 'POST', { reason: anonReason });
              showToast(`User ${usn} anonymized and deactivated.`, 'success');
              await loadUsers();
            }
          });
          return;
        }
        throw err;
      }
    }
  });

  // ── Products ─────────────────────────────────────────────────────────────────
  async function loadProducts() {
    const el = document.getElementById('secProducts');
    const q = new URLSearchParams(state.products).toString();
    const res = await api(`/api/admin/products?${q}`);
    const items = res.data || [];
    el.innerHTML = `
      <div class="toolbar-row">
        <input id="prodSearch" class="form-control" placeholder="Search product ID, name, or seller..." value="${escapeHtml(state.products.search)}">
        <select id="prodModFilter" class="form-control">
          <option value="ALL" ${state.products.moderationStatus === 'ALL' ? 'selected' : ''}>All Moderation</option>
          <option value="ACTIVE" ${state.products.moderationStatus === 'ACTIVE' ? 'selected' : ''}>Active</option>
          <option value="HIDDEN" ${state.products.moderationStatus === 'HIDDEN' ? 'selected' : ''}>Hidden</option>
          <option value="REMOVED" ${state.products.moderationStatus === 'REMOVED' ? 'selected' : ''}>Removed</option>
        </select>
        <select id="prodStatusFilter" class="form-control">
          <option value="ALL" ${state.products.status === 'ALL' ? 'selected' : ''}>All Listing Status</option>
          <option value="AVAILABLE" ${state.products.status === 'AVAILABLE' ? 'selected' : ''}>AVAILABLE</option>
          <option value="RESERVED" ${state.products.status === 'RESERVED' ? 'selected' : ''}>RESERVED</option>
          <option value="SOLD" ${state.products.status === 'SOLD' ? 'selected' : ''}>SOLD</option>
        </select>
        <button class="btn btn-primary btn-sm" id="prodFilterBtn">Apply</button>
      </div>
      ${items.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>ID</th><th>Product</th><th>Seller</th><th>Price / Stock</th><th>Status</th><th>Moderation</th><th>Uploaded</th><th>Actions</th></tr></thead>
            <tbody>
              ${items.map((p) => `
                <tr>
                  <td>#${p.product_id}</td>
                  <td>
                    <div style="display:flex; align-items:center; gap:8px;">
                      ${p.image_url ? `<img src="${escapeHtml(p.image_url)}" class="table-thumb" alt="">` : ''}
                      <div><strong>${escapeHtml(p.product_name)}</strong><br><small style="color:var(--text-muted)">${escapeHtml(p.category)}</small></div>
                    </div>
                  </td>
                  <td><div>${escapeHtml(p.seller_name)}</div><small style="color:var(--text-muted)">${escapeHtml(p.seller_usn)}</small></td>
                  <td><strong>${formatInr(p.listed_price)}</strong><br><small>Stock: ${p.stock}</small></td>
                  <td>${statusBadge(p.product_status)}</td>
                  <td>${statusBadge(p.moderation_status || 'ACTIVE')}</td>
                  <td>${formatDate(p.created_at)}</td>
                  <td>
                    <div class="action-group">
                      <button class="btn btn-outline btn-sm" onclick="window.__admViewProduct(${p.product_id})">Inspect</button>
                      ${p.moderation_status === 'ACTIVE' ? `
                        <button class="btn btn-outline btn-sm" onclick="window.__admModProduct(${p.product_id}, 'HIDE')">Hide</button>
                        <button class="btn btn-danger btn-sm" onclick="window.__admModProduct(${p.product_id}, 'REMOVE')">Remove</button>
                      ` : `
                        <button class="btn btn-success btn-sm" onclick="window.__admModProduct(${p.product_id}, 'RESTORE')">Restore</button>
                      `}
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${renderPagination(res.pagination, '__admProdPage')}
      ` : '<div class="empty-state"><i class="fa-solid fa-box-open"></i><p>No products found.</p></div>'}`;

    document.getElementById('prodFilterBtn').onclick = () => {
      state.products.search = document.getElementById('prodSearch').value.trim();
      state.products.moderationStatus = document.getElementById('prodModFilter').value;
      state.products.status = document.getElementById('prodStatusFilter').value;
      state.products.page = 1;
      loadProducts();
    };
  }

  window.__admProdPage = (p) => { state.products.page = p; loadProducts(); };
  window.__admViewProduct = async (id) => {
    const res = await api(`/api/admin/products/${id}`);
    const { product, orderCount, offerCount } = res.data;
    openDetailModal(`Product #${product.product_id} — ${product.product_name}`, `
      <div class="detail-grid">
        <div class="detail-box"><small>Seller</small><strong>${escapeHtml(product.seller_name)} (${escapeHtml(product.seller_usn)})</strong></div>
        <div class="detail-box"><small>Price / Stock</small><strong>${formatInr(product.listed_price)} · Stock ${product.stock}</strong></div>
        <div class="detail-box"><small>Listing Status</small>${statusBadge(product.product_status)}</div>
        <div class="detail-box"><small>Moderation Status</small>${statusBadge(product.moderation_status)}</div>
        <div class="detail-box"><small>Historical Orders</small><strong>${orderCount} order(s)</strong></div>
        <div class="detail-box"><small>Offers</small><strong>${offerCount} offer(s)</strong></div>
      </div>
      <p>${escapeHtml(product.product_description || 'No description provided.')}</p>
      ${product.moderation_reason ? `<div class="card" style="border-left:3px solid var(--warning);"><strong>Moderation Reason:</strong> ${escapeHtml(product.moderation_reason)}</div>` : ''}
    `);
  };
  window.__admModProduct = (id, action) => openActionModal({
    title: `${action === 'RESTORE' ? 'Restore' : (action === 'HIDE' ? 'Hide' : 'Remove')} Product #${id}`,
    message: action === 'RESTORE'
      ? 'Make this product visible and purchasable on the marketplace again.'
      : 'This product will no longer be visible or purchasable, while preserving all historical orders.',
    requireReason: action !== 'RESTORE',
    defaultReason: action === 'RESTORE' ? 'Restored by administrator' : '',
    confirmLabel: action === 'RESTORE' ? 'Restore Product' : (action === 'HIDE' ? 'Hide Product' : 'Remove Product'),
    confirmClass: action === 'RESTORE' ? 'btn-success' : 'btn-danger',
    onConfirm: async (reason) => {
      await api(`/api/admin/products/${id}/moderate`, 'PATCH', { action, reason });
      showToast(`Product #${id} updated (${action}).`, 'success');
      await loadProducts();
    }
  });

  // ── Orders ───────────────────────────────────────────────────────────────────
  async function loadOrders() {
    const el = document.getElementById('secOrders');
    const q = new URLSearchParams(state.orders).toString();
    const res = await api(`/api/admin/orders?${q}`);
    const orders = res.data || [];
    el.innerHTML = `
      <div class="toolbar-row">
        <input id="ordSearch" class="form-control" placeholder="Search order ID, buyer, or seller..." value="${escapeHtml(state.orders.search)}">
        <select id="ordMethodFilter" class="form-control">
          <option value="ALL" ${state.orders.paymentMethod === 'ALL' ? 'selected' : ''}>All Methods</option>
          <option value="TOKENS" ${state.orders.paymentMethod === 'TOKENS' ? 'selected' : ''}>TOKENS (JPVM)</option>
          <option value="UPI" ${state.orders.paymentMethod === 'UPI' ? 'selected' : ''}>UPI</option>
          <option value="COD" ${state.orders.paymentMethod === 'COD' ? 'selected' : ''}>COD</option>
        </select>
        <select id="ordStatusFilter" class="form-control">
          <option value="ALL" ${state.orders.orderStatus === 'ALL' ? 'selected' : ''}>All Order Statuses</option>
          <option value="HANDOVER_PENDING" ${state.orders.orderStatus === 'HANDOVER_PENDING' ? 'selected' : ''}>HANDOVER_PENDING</option>
          <option value="COMPLETED" ${state.orders.orderStatus === 'COMPLETED' ? 'selected' : ''}>COMPLETED</option>
          <option value="DISPUTED" ${state.orders.orderStatus === 'DISPUTED' ? 'selected' : ''}>DISPUTED</option>
          <option value="CANCELLED" ${state.orders.orderStatus === 'CANCELLED' ? 'selected' : ''}>CANCELLED</option>
          <option value="REFUNDED" ${state.orders.orderStatus === 'REFUNDED' ? 'selected' : ''}>REFUNDED</option>
        </select>
        <button class="btn btn-primary btn-sm" id="ordFilterBtn">Apply</button>
      </div>
      ${orders.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Order</th><th>Buyer</th><th>Seller</th><th>Items</th><th>Amount</th><th>Payment</th><th>Order Status</th><th>Date</th><th>Action</th></tr></thead>
            <tbody>
              ${orders.map((o) => `
                <tr>
                  <td><strong>#${o.order_id}</strong></td>
                  <td><div>${escapeHtml(o.buyer_name)}</div><small style="color:var(--text-muted)">${escapeHtml(o.buyer_usn)}</small></td>
                  <td><div>${escapeHtml(o.seller_name)}</div><small style="color:var(--text-muted)">${escapeHtml(o.seller_usn)}</small></td>
                  <td><small>${escapeHtml(o.items_summary || '—')}</small></td>
                  <td><strong>${formatInr(o.total_amount)}</strong></td>
                  <td><span class="badge badge-neutral">${escapeHtml(o.payment_method)}</span><br>${statusBadge(o.payment_status)}</td>
                  <td>${statusBadge(o.order_status)}</td>
                  <td>${formatDate(o.created_at)}</td>
                  <td><button class="btn btn-outline btn-sm" onclick="window.__admViewOrder(${o.order_id})">Inspect</button></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${renderPagination(res.pagination, '__admOrdPage')}
      ` : '<div class="empty-state"><i class="fa-solid fa-receipt"></i><p>No orders match your filters.</p></div>'}`;

    document.getElementById('ordFilterBtn').onclick = () => {
      state.orders.search = document.getElementById('ordSearch').value.trim();
      state.orders.paymentMethod = document.getElementById('ordMethodFilter').value;
      state.orders.orderStatus = document.getElementById('ordStatusFilter').value;
      state.orders.page = 1;
      loadOrders();
    };
  }

  window.__admOrdPage = (p) => { state.orders.page = p; loadOrders(); };
  window.__admViewOrder = async (id) => {
    const res = await api(`/api/admin/orders/${id}`);
    const { order, items, paymentRecords, jpvmTransactions, disputes } = res.data;
    openDetailModal(`Order #${order.order_id}`, `
      <div class="detail-grid">
        <div class="detail-box"><small>Buyer</small><strong>${escapeHtml(order.buyer_name)} (${escapeHtml(order.buyer_usn)})</strong></div>
        <div class="detail-box"><small>Seller</small><strong>${escapeHtml(order.seller_name)} (${escapeHtml(order.seller_usn)})</strong></div>
        <div class="detail-box"><small>Total Amount</small><strong>${formatInr(order.total_amount)}</strong></div>
        <div class="detail-box"><small>Method / Payment</small><strong>${escapeHtml(order.payment_method)} · ${escapeHtml(order.payment_status)}</strong></div>
        <div class="detail-box"><small>Order Status</small>${statusBadge(order.order_status)}</div>
        <div class="detail-box"><small>Created</small><strong>${formatDate(order.created_at)}</strong></div>
      </div>
      <h4>Order Items</h4>
      <div class="table-wrap" style="margin-bottom:12px;">
        <table class="data-table"><thead><tr><th>Product</th><th>Unit Price</th><th>Qty</th><th>Subtotal</th></tr></thead>
        <tbody>${items.map((i) => `<tr><td>${escapeHtml(i.title)}</td><td>${formatInr(i.unit_price)}</td><td>${i.quantity}</td><td>${formatInr(i.subtotal)}</td></tr>`).join('')}</tbody></table>
      </div>
      <h4>Payment &amp; Ledger History</h4>
      <p style="font-size:0.86rem; color:var(--text-muted);">
        Payment Records: ${paymentRecords.length} | JPVM Transactions: ${jpvmTransactions.length} | Disputes: ${disputes.length}
      </p>
      ${disputes.length ? `<div class="card" style="border-left:3px solid var(--danger);">Dispute #${disputes[0].dispute_id}: ${escapeHtml(disputes[0].reason)} (${disputes[0].dispute_status})</div>` : ''}
    `);
  };

  // ── Tutors ───────────────────────────────────────────────────────────────────
  async function loadTutors() {
    const el = document.getElementById('secTutors');
    const q = new URLSearchParams(state.tutors).toString();
    const res = await api(`/api/admin/tutors?${q}`);
    const tutors = res.data || [];
    el.innerHTML = `
      <div class="toolbar-row">
        <input id="tutSearch" class="form-control" placeholder="Search tutor USN, name, or subjects..." value="${escapeHtml(state.tutors.search)}">
        <select id="tutModFilter" class="form-control">
          <option value="ALL" ${state.tutors.moderationStatus === 'ALL' ? 'selected' : ''}>All Moderation</option>
          <option value="ACTIVE" ${state.tutors.moderationStatus === 'ACTIVE' ? 'selected' : ''}>Active</option>
          <option value="HIDDEN" ${state.tutors.moderationStatus === 'HIDDEN' ? 'selected' : ''}>Hidden</option>
          <option value="REMOVED" ${state.tutors.moderationStatus === 'REMOVED' ? 'selected' : ''}>Removed</option>
        </select>
        <select id="tutAccFilter" class="form-control">
          <option value="ALL" ${state.tutors.accountStatus === 'ALL' ? 'selected' : ''}>All Accounts</option>
          <option value="ACTIVE" ${state.tutors.accountStatus === 'ACTIVE' ? 'selected' : ''}>Active Account</option>
          <option value="SUSPENDED" ${state.tutors.accountStatus === 'SUSPENDED' ? 'selected' : ''}>Suspended Account</option>
        </select>
        <button class="btn btn-primary btn-sm" id="tutFilterBtn">Apply</button>
      </div>
      ${tutors.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Tutor</th><th>Subjects</th><th>Price</th><th>Bookings / Slots</th><th>Listing</th><th>Account</th><th>Actions</th></tr></thead>
            <tbody>
              ${tutors.map((t) => {
                let subj = t.subjects;
                try { subj = JSON.parse(t.subjects).join(', '); } catch {}
                return `
                  <tr>
                    <td><strong>${escapeHtml(t.name)}</strong><br><small style="color:var(--text-muted)">${escapeHtml(t.tutor_usn)}</small></td>
                    <td><small>${escapeHtml(subj)}</small></td>
                    <td><strong>${t.tokens_per_session} T</strong></td>
                    <td>${t.booking_count} bookings · ${t.slot_count} slots</td>
                    <td>${statusBadge(t.moderation_status || 'ACTIVE')}</td>
                    <td>${t.is_active ? statusBadge('ACTIVE') : statusBadge('SUSPENDED')}</td>
                    <td>
                      <div class="action-group">
                        <button class="btn btn-outline btn-sm" onclick="window.__admViewTutor(${t.tutor_id})">Inspect</button>
                        ${t.moderation_status === 'ACTIVE'
                          ? `<button class="btn btn-danger btn-sm" onclick="window.__admModTutor(${t.tutor_id}, 'HIDE')">Hide</button>`
                          : `<button class="btn btn-success btn-sm" onclick="window.__admModTutor(${t.tutor_id}, 'RESTORE')">Restore</button>`}
                        ${t.is_active
                          ? `<button class="btn btn-outline btn-sm" onclick="window.__admSuspendTutorUser('${escapeHtml(t.tutor_usn)}')">Suspend User</button>`
                          : ''}
                      </div>
                    </td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
        ${renderPagination(res.pagination, '__admTutPage')}
      ` : '<div class="empty-state"><i class="fa-solid fa-chalkboard-user"></i><p>No tutor listings found.</p></div>'}`;

    document.getElementById('tutFilterBtn').onclick = () => {
      state.tutors.search = document.getElementById('tutSearch').value.trim();
      state.tutors.moderationStatus = document.getElementById('tutModFilter').value;
      state.tutors.accountStatus = document.getElementById('tutAccFilter').value;
      state.tutors.page = 1;
      loadTutors();
    };
  }

  window.__admTutPage = (p) => { state.tutors.page = p; loadTutors(); };
  window.__admViewTutor = async (id) => {
    const res = await api(`/api/admin/tutors/${id}`);
    const { tutor, availability, bookings, notes } = res.data;
    openDetailModal(`Tutor Listing #${tutor.tutor_id} — ${tutor.name}`, `
      <div class="detail-grid">
        <div class="detail-box"><small>USN</small><strong>${escapeHtml(tutor.tutor_usn)}</strong></div>
        <div class="detail-box"><small>Session Fee</small><strong>${tutor.tokens_per_session} T (${tutor.session_duration_minutes} min)</strong></div>
        <div class="detail-box"><small>Moderation</small>${statusBadge(tutor.moderation_status)}</div>
        <div class="detail-box"><small>Account</small>${tutor.is_active ? statusBadge('ACTIVE') : statusBadge('SUSPENDED')}</div>
      </div>
      <p>${escapeHtml(tutor.bio)}</p>
      <h4>Availability (${availability.length})</h4>
      <p style="font-size:0.86rem; color:var(--text-muted);">${availability.map((a) => `${escapeHtml(a.day_of_week)} ${escapeHtml(a.time_slot)}`).join(' · ') || 'None'}</p>
      <h4>Recent Bookings (${bookings.length})</h4>
      <p style="font-size:0.86rem; color:var(--text-muted);">${bookings.map((b) => `#${b.booking_id} ${escapeHtml(b.student_name)} (${b.session_date}) — ${b.booking_status}`).join('<br>') || 'No bookings yet.'}</p>
      <h4>Uploaded Tutor PDFs (${notes.length})</h4>
      ${notes.length ? notes.map((n) => `
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--border);">
          <span><strong>${escapeHtml(n.title)}</strong> (${escapeHtml(n.subject)})</span>
          ${n.file_id ? `<button class="btn btn-outline btn-sm" onclick="window.__admPreviewFile(${n.file_id}, 'application/pdf')">Inspect PDF</button>` : ''}
        </div>`).join('') : '<p style="color:var(--text-muted)">No PDFs uploaded.</p>'}
    `);
  };
  window.__admModTutor = (id, action) => openActionModal({
    title: `${action === 'RESTORE' ? 'Restore' : 'Hide'} Tutor Listing #${id}`,
    message: action === 'RESTORE' ? 'Restore tutor listing to public browse.' : 'Hide this tutor listing from student browse while preserving existing bookings.',
    requireReason: action !== 'RESTORE',
    defaultReason: action === 'RESTORE' ? 'Restored by administrator' : '',
    confirmLabel: action === 'RESTORE' ? 'Restore' : 'Hide Listing',
    confirmClass: action === 'RESTORE' ? 'btn-success' : 'btn-danger',
    onConfirm: async (reason) => {
      await api(`/api/admin/tutors/${id}/moderate`, 'PATCH', { action, reason });
      showToast(`Tutor listing #${id} updated.`, 'success');
      await loadTutors();
    }
  });
  window.__admSuspendTutorUser = (usn) => openActionModal({
    title: `Suspend Tutor Account ${usn}`,
    message: 'Suspends the user account via the standard blocking mechanism.',
    confirmLabel: 'Suspend Account',
    confirmClass: 'btn-danger',
    onConfirm: async (reason) => {
      await api(`/api/admin/users/${encodeURIComponent(usn)}/suspend`, 'PATCH', { reason });
      showToast(`Tutor account ${usn} suspended.`, 'success');
      await loadTutors();
    }
  });

  // ── Files & PDFs ─────────────────────────────────────────────────────────────
  async function loadFiles() {
    const el = document.getElementById('secFiles');
    const q = new URLSearchParams(state.files).toString();
    const res = await api(`/api/admin/files?${q}`);
    const files = res.data || [];
    el.innerHTML = `
      <div class="toolbar-row">
        <input id="fileSearch" class="form-control" placeholder="Search filename, owner USN, or name..." value="${escapeHtml(state.files.search)}">
        <select id="fileTypeFilter" class="form-control">
          <option value="ALL" ${state.files.type === 'ALL' ? 'selected' : ''}>All File Types</option>
          <option value="TUTOR_NOTE" ${state.files.type === 'TUTOR_NOTE' ? 'selected' : ''}>Tutor Note PDFs</option>
          <option value="PRODUCT_PDF" ${state.files.type === 'PRODUCT_PDF' ? 'selected' : ''}>Product PDFs</option>
          <option value="PRODUCT_IMAGE" ${state.files.type === 'PRODUCT_IMAGE' ? 'selected' : ''}>Product Images</option>
          <option value="PROFILE_IMAGE" ${state.files.type === 'PROFILE_IMAGE' ? 'selected' : ''}>Profile Images</option>
        </select>
        <button class="btn btn-primary btn-sm" id="fileFilterBtn">Apply</button>
      </div>
      ${files.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>ID</th><th>File</th><th>Uploaded By</th><th>Associated Entity</th><th>Type / Size</th><th>Uploaded</th><th>Actions</th></tr></thead>
            <tbody>
              ${files.map((f) => `
                <tr>
                  <td>#${f.file_id}</td>
                  <td><small>${escapeHtml(f.storage_key)}</small></td>
                  <td><div>${escapeHtml(f.owner_name || f.owner_usn)}</div><small style="color:var(--text-muted)">${escapeHtml(f.owner_usn)}</small></td>
                  <td>${escapeHtml(f.product_name || f.tutor_note_title || (f.entity_id ? `#${f.entity_id}` : '—'))}</td>
                  <td><span class="badge badge-neutral">${escapeHtml(f.entity_type)}</span><br><small>${Math.round((f.file_size || 0) / 1024)} KB</small></td>
                  <td>${formatDate(f.created_at)}</td>
                  <td>
                    <div class="action-group">
                      <button class="btn btn-outline btn-sm" onclick="window.__admPreviewFile(${f.file_id}, '${escapeHtml(f.mime_type)}')">Preview</button>
                      <button class="btn btn-outline btn-sm" onclick="window.__admViewUser('${escapeHtml(f.owner_usn)}')">Uploader</button>
                      <button class="btn btn-danger btn-sm" onclick="window.__admDeleteFile(${f.file_id})">Delete</button>
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${renderPagination(res.pagination, '__admFilePage')}
      ` : '<div class="empty-state"><i class="fa-solid fa-file-circle-xmark"></i><p>No uploaded files match your filters.</p></div>'}`;

    document.getElementById('fileFilterBtn').onclick = () => {
      state.files.search = document.getElementById('fileSearch').value.trim();
      state.files.type = document.getElementById('fileTypeFilter').value;
      state.files.page = 1;
      loadFiles();
    };
  }

  window.__admFilePage = (p) => { state.files.page = p; loadFiles(); };
  window.__admPreviewFile = async (fileId, mimeType) => {
    try {
      const res = await fetch(`/api/admin/files/${fileId}/preview`, {
        headers: { Authorization: `Bearer ${getToken()}` }
      });
      if (!res.ok) throw new Error('Failed to load file preview');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (String(mimeType).includes('pdf')) {
        openDetailModal(`Preview File #${fileId}`, `<iframe class="preview-frame" src="${url}"></iframe>`);
      } else {
        openDetailModal(`Preview File #${fileId}`, `<img src="${url}" style="max-width:100%; max-height:62vh; margin:0 auto; border-radius:var(--radius-sm);">`);
      }
    } catch (err) {
      showToast(err.message || 'Preview failed', 'error');
    }
  };
  window.__admDeleteFile = (fileId) => openActionModal({
    title: `Delete File #${fileId}`,
    message: 'Removes the database association and deletes the physical file if not referenced elsewhere.',
    confirmLabel: 'Delete File',
    confirmClass: 'btn-danger',
    onConfirm: async (reason) => {
      await api(`/api/admin/files/${fileId}`, 'DELETE', { reason });
      showToast(`File #${fileId} deleted.`, 'success');
      await loadFiles();
    }
  });

  // ── Moderation History (Audit Logs) ──────────────────────────────────────────
  async function loadAuditLogs() {
    const el = document.getElementById('secAudit');
    const q = new URLSearchParams(state.audit).toString();
    const res = await api(`/api/admin/audit-logs?${q}`);
    const logs = res.data || [];
    el.innerHTML = `
      <div class="toolbar-row">
        <input id="auditSearch" class="form-control" placeholder="Search admin USN, target ID, or reason..." value="${escapeHtml(state.audit.search)}">
        <select id="auditTypeFilter" class="form-control">
          <option value="ALL" ${state.audit.targetType === 'ALL' ? 'selected' : ''}>All Targets</option>
          <option value="USER" ${state.audit.targetType === 'USER' ? 'selected' : ''}>USER</option>
          <option value="PRODUCT" ${state.audit.targetType === 'PRODUCT' ? 'selected' : ''}>PRODUCT</option>
          <option value="FILE" ${state.audit.targetType === 'FILE' ? 'selected' : ''}>FILE</option>
          <option value="TUTOR" ${state.audit.targetType === 'TUTOR' ? 'selected' : ''}>TUTOR</option>
          <option value="DISPUTE" ${state.audit.targetType === 'DISPUTE' ? 'selected' : ''}>DISPUTE</option>
        </select>
        <button class="btn btn-primary btn-sm" id="auditFilterBtn">Apply</button>
      </div>
      ${logs.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>ID</th><th>Timestamp</th><th>Admin USN</th><th>Action</th><th>Target</th><th>Reason</th></tr></thead>
            <tbody>
              ${logs.map((l) => `
                <tr>
                  <td>#${l.audit_id}</td>
                  <td>${formatDate(l.created_at)}</td>
                  <td><strong>${escapeHtml(l.admin_usn)}</strong></td>
                  <td>${statusBadge(l.action)}</td>
                  <td>${escapeHtml(l.target_type)} #${escapeHtml(l.target_id)}</td>
                  <td>${escapeHtml(l.reason || '—')}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${renderPagination(res.pagination, '__admAuditPage')}
      ` : '<div class="empty-state"><i class="fa-solid fa-clipboard-list"></i><p>No moderation actions recorded yet.</p></div>'}`;

    document.getElementById('auditFilterBtn').onclick = () => {
      state.audit.search = document.getElementById('auditSearch').value.trim();
      state.audit.targetType = document.getElementById('auditTypeFilter').value;
      state.audit.page = 1;
      loadAuditLogs();
    };
  }
  window.__admAuditPage = (p) => { state.audit.page = p; loadAuditLogs(); };

  // ── Disputes & Wallets ───────────────────────────────────────────────────────
  async function loadDisputes() {
    const el = document.getElementById('secDisputes');
    const res = await api('/api/admin/disputes');
    const disputes = res.data || [];
    if (!disputes.length) {
      el.innerHTML = '<div class="empty-state">No disputes raised.</div>';
      return;
    }
    el.innerHTML = `<div class="list-stack">${disputes.map((d) => {
      const isOpen = ['OPEN', 'UNDER_REVIEW'].includes(d.dispute_status);
      return `<div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <strong>Dispute #${d.dispute_id} · Tx #${d.transaction_id} (${escapeHtml(d.token_amount || 0)} T)</strong>
          ${statusBadge(d.dispute_status)}
        </div>
        <p style="margin:8px 0; color:var(--text-muted); font-size:0.9rem;">Raised by <strong>${escapeHtml(d.raised_by_usn)}</strong> against <strong>${escapeHtml(d.against_usn)}</strong> · ${formatDate(d.created_at)}</p>
        <p style="margin:0 0 10px;">${escapeHtml(d.reason)}</p>
        ${isOpen ? `<div class="action-group">
          <button class="btn btn-success btn-sm" onclick="window.__admResolveDispute(${d.dispute_id}, 'RELEASE')">Resolve: Release</button>
          <button class="btn btn-danger btn-sm" onclick="window.__admResolveDispute(${d.dispute_id}, 'REFUND')">Resolve: Refund</button>
        </div>` : `<small style="color:var(--text-muted)">Resolution: ${escapeHtml(d.resolution || 'Resolved')}</small>`}
      </div>`;
    }).join('')}</div>`;
  }

  window.__admResolveDispute = (disputeId, decision) => openActionModal({
    title: `Resolve Dispute #${disputeId} (${decision})`,
    message: `Confirm ${decision} for this JPVM escrow dispute.`,
    defaultReason: `Resolved by admin (${decision})`,
    confirmLabel: `Confirm ${decision}`,
    confirmClass: decision === 'RELEASE' ? 'btn-success' : 'btn-danger',
    onConfirm: async (reason) => {
      await api(`/api/admin/disputes/${disputeId}/resolve`, 'POST', { decision, resolutionNote: reason });
      showToast(`Dispute #${disputeId} resolved (${decision}).`, 'success');
      await loadDisputes();
    }
  });

  async function loadWallets() {
    const el = document.getElementById('secWallets');
    const [walletsRes, txRes] = await Promise.all([api('/api/admin/wallets'), api('/api/admin/transactions')]);
    const wallets = walletsRes.data || [];
    const jpvmTx = txRes.data?.jpvmTransactions || [];
    el.innerHTML = `
      <h3 style="margin:0 0 10px;">JPVM Wallets (${wallets.length})</h3>
      <div class="table-wrap" style="margin-bottom:24px;">
        <table class="data-table">
          <thead><tr><th>USN</th><th>Name</th><th>Available</th><th>Locked</th><th>Starter Grant</th><th>Updated</th></tr></thead>
          <tbody>${wallets.map((w) => `<tr><td><strong>${escapeHtml(w.usn)}</strong></td><td>${escapeHtml(w.name || '—')}</td><td><strong>${w.available_balance} T</strong></td><td>${w.locked_balance} T</td><td>${w.starter_grant_claimed ? statusBadge('VERIFIED') : statusBadge('PENDING')}</td><td>${formatDate(w.updated_at)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
      <h3 style="margin:0 0 10px;">Recent JPVM Ledger (${jpvmTx.length})</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>ID</th><th>Type</th><th>From</th><th>To</th><th>Tokens</th><th>Status</th><th>Date</th></tr></thead>
          <tbody>${jpvmTx.slice(0, 50).map((t) => `<tr><td>#${t.transaction_id}</td><td>${escapeHtml(t.transaction_type)}</td><td>${escapeHtml(t.sender_usn || 'SYSTEM')}</td><td>${escapeHtml(t.receiver_usn || 'SYSTEM')}</td><td><strong>${t.token_amount} T</strong></td><td>${statusBadge(t.transaction_status)}</td><td>${formatDate(t.created_at)}</td></tr>`).join('')}</tbody>
        </table>
      </div>`;
  }

  // ── Navigation & Events ──────────────────────────────────────────────────────
  document.getElementById('adminSidebar').addEventListener('click', (e) => {
    const btn = e.target.closest('.admin-nav-btn');
    if (btn && btn.dataset.section) switchSection(btn.dataset.section);
  });

  document.getElementById('refreshAdminBtn').addEventListener('click', loadCurrentSection);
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
