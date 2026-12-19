// Handles login.html (Student + Admin Login) and signup.html (New Account + Role Upgrade)

(function () {
  const params = new URLSearchParams(window.location.search);
  const initialRole = params.get('role') || 'buyer';

  // --- LOGIN PAGE ---
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    let activeRole = ['buyer', 'seller', 'tutor', 'admin'].includes(initialRole) ? initialRole : 'buyer';
    let isAdminMode = activeRole === 'admin';

    const titleEl = document.getElementById('loginTitle');
    const subtitleEl = document.getElementById('loginSubtitle');
    const rolePills = document.getElementById('rolePills');
    const emailLabel = document.getElementById('emailLabel');
    const emailInput = document.getElementById('emailInput');
    const toggleAdminBtn = document.getElementById('toggleAdminBtn');
    const signupLinkRow = document.getElementById('signupLinkRow');
    const signupLink = document.getElementById('signupLink');
    const errorEl = document.getElementById('loginError');
    const submitBtn = document.getElementById('loginSubmitBtn');

    function syncLoginUi() {
      errorEl.classList.add('hidden');
      if (isAdminMode) {
        titleEl.textContent = 'Admin Login';
        subtitleEl.textContent = 'Restricted to SwapX administrators';
        rolePills.classList.add('hidden');
        signupLinkRow.classList.add('hidden');
        emailLabel.textContent = 'Admin Username';
        emailInput.placeholder = 'admin@kletech';
        toggleAdminBtn.innerHTML = '<i class="fa-solid fa-arrow-left"></i> Student Login';
      } else {
        const cap = activeRole.charAt(0).toUpperCase() + activeRole.slice(1);
        titleEl.textContent = `${cap} Login`;
        subtitleEl.textContent = 'Sign in with your @kletech.ac.in email';
        rolePills.classList.remove('hidden');
        signupLinkRow.classList.remove('hidden');
        emailLabel.textContent = 'College Email';
        emailInput.placeholder = 'you@kletech.ac.in';
        signupLink.href = `signup.html?role=${activeRole}`;
        toggleAdminBtn.innerHTML = '<i class="fa-solid fa-shield-halved"></i> Login as Admin';
        rolePills.querySelectorAll('.role-pill').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.role === activeRole);
        });
      }
    }

    rolePills.addEventListener('click', (e) => {
      const btn = e.target.closest('.role-pill');
      if (!btn) return;
      activeRole = btn.dataset.role;
      syncLoginUi();
    });

    toggleAdminBtn.addEventListener('click', () => {
      isAdminMode = !isAdminMode;
      if (!isAdminMode && activeRole === 'admin') activeRole = 'buyer';
      syncLoginUi();
    });

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorEl.classList.add('hidden');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing in...';

      try {
        const email = emailInput.value.trim();
        const password = document.getElementById('passwordInput').value;
        const role = isAdminMode ? 'admin' : activeRole;
        const data = await SwapX.api('/api/login', 'POST', { email, password, role });
        SwapX.setToken(data.token);

        if (isAdminMode || (data.user && data.user.isAdmin && role === 'admin')) {
          window.location.href = 'admin.html';
          return;
        }
        if (data.hasRole === false && (role === 'seller' || role === 'tutor')) {
          window.location.href = `signup.html?role=${role}`;
          return;
        }
        window.location.href = 'market.html';
      } catch (err) {
        errorEl.textContent = err.message || 'Login failed';
        errorEl.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Log in';
      }
    });

    syncLoginUi();
  }

  // --- SIGNUP / ROLE UPGRADE PAGE ---
  const signupForm = document.getElementById('signupForm');
  if (signupForm) {
    const roleSelect = document.getElementById('signupRole');
    const studentFields = document.getElementById('studentFields');
    const sellerFields = document.getElementById('sellerFields');
    const tutorFields = document.getElementById('tutorFields');
    const upgradeBanner = document.getElementById('upgradeBanner');
    const slotList = document.getElementById('slotList');
    const addSlotBtn = document.getElementById('addSlotBtn');
    const errorEl = document.getElementById('signupError');
    const submitBtn = document.getElementById('signupSubmitBtn');

    let isUpgradeMode = false;

    if (['buyer', 'seller', 'tutor'].includes(initialRole)) {
      roleSelect.value = initialRole;
    }

    function addSlotRow(day = 'Monday', time = '16:00 - 17:00') {
      const row = document.createElement('div');
      row.className = 'slot-row';
      row.innerHTML = `
        <select class="form-control slot-day">
          ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
            .map((d) => `<option value="${d}" ${d === day ? 'selected' : ''}>${d}</option>`)
            .join('')}
        </select>
        <input type="text" class="form-control slot-time" value="${SwapX.escapeHtml(time)}" placeholder="16:00 - 17:00">
        <button type="button" class="btn btn-outline btn-sm remove-slot"><i class="fa-solid fa-xmark"></i></button>
      `;
      row.querySelector('.remove-slot').addEventListener('click', () => row.remove());
      slotList.appendChild(row);
    }

    addSlotBtn.addEventListener('click', () => addSlotRow());
    addSlotRow('Monday', '16:00 - 17:00');

    function syncRoleFields() {
      const role = roleSelect.value;
      sellerFields.classList.toggle('hidden', role !== 'seller');
      tutorFields.classList.toggle('hidden', role !== 'tutor');
      document.getElementById('suUpi').required = role === 'seller';
    }

    roleSelect.addEventListener('change', syncRoleFields);

    async function checkUpgradeMode() {
      if (!SwapX.getToken()) return;
      try {
        const me = await SwapX.api('/api/me');
        if (me && me.user) {
          isUpgradeMode = true;
          upgradeBanner.classList.remove('hidden');
          studentFields.classList.add('hidden');
          studentFields.querySelectorAll('input, select').forEach((el) => { el.required = false; });
          document.getElementById('signupTitle').textContent = 'Add Account Capability';
          document.getElementById('signupSubtitle').textContent = `Logged in as ${me.user.name} (${me.user.usn})`;
          submitBtn.textContent = 'Activate Role';
        }
      } catch {
        // Ignore invalid token on signup page
      }
    }

    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorEl.classList.add('hidden');
      submitBtn.disabled = true;

      try {
        const role = roleSelect.value;
        const payload = { role };

        if (!isUpgradeMode) {
          payload.email = document.getElementById('suEmail').value.trim();
          payload.usn = document.getElementById('suUsn').value.trim().toUpperCase();
          payload.name = document.getElementById('suName').value.trim();
          payload.dob = document.getElementById('suDob').value;
          payload.dept = document.getElementById('suDept').value;
          payload.semester = Number(document.getElementById('suSem').value);
          payload.password = document.getElementById('suPassword').value;
        }

        if (role === 'seller') {
          payload.upi_id = document.getElementById('suUpi').value.trim();
          payload.mobile = document.getElementById('suMobile').value.trim();
          payload.address = document.getElementById('suAddress').value.trim();
        } else if (role === 'tutor') {
          payload.subjects = document.getElementById('tuSubjects').value.trim();
          payload.bio = document.getElementById('tuBio').value.trim();
          payload.preferred_location = document.getElementById('tuLocation').value.trim();
          payload.tokens_per_session = Number(document.getElementById('tuTokens').value);
          payload.availability = Array.from(slotList.querySelectorAll('.slot-row')).map((r) => ({
            day_of_week: r.querySelector('.slot-day').value,
            time_slot: r.querySelector('.slot-time').value.trim()
          })).filter((s) => s.time_slot);
        }

        const endpoint = isUpgradeMode ? '/api/add-role' : '/api/signup';
        const res = await SwapX.api(endpoint, 'POST', payload);
        if (res.token) SwapX.setToken(res.token);
        window.location.href = 'market.html';
      } catch (err) {
        errorEl.textContent = err.message || 'Signup failed';
        errorEl.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
      }
    });

    syncRoleFields();
    checkUpgradeMode();
  }
})();
