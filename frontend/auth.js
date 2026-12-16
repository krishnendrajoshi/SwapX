// Shared by login.html and signup.html
const params = new URLSearchParams(location.search);
const rawRole = params.get('role');
const ROLE = ['buyer', 'seller', 'tutor'].includes(rawRole) ? rawRole : 'buyer';
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const ROLE_ICON = { buyer: 'fa-bag-shopping', seller: 'fa-store', tutor: 'fa-chalkboard-user' };
const DEPTS = [['CSE', 'Computer Science'], ['ECE', 'Electronics & Communication'], ['EEE', 'Electrical & Electronics'],
               ['ME', 'Mechanical'], ['CV', 'Civil'], ['BT', 'Biotechnology'], ['Other', 'Other']];

const EMAIL_RE = /^[^\s@]+@kletech\.ac\.in$/i;
const USN_RE = /^[A-Z0-9]{10,12}$/;
const UPI_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;

const $ = id => document.getElementById(id);
const dest = role => {
    if (role === 'seller') return 'market.html?view=seller';
    if (role === 'tutor') return 'market.html?view=tutorDashboard';
    return 'market.html';
};
const showError = msg => { $('formError').textContent = msg || ''; };

let signupSlots = [];

async function api(path, method = 'GET', body = null) {
    const headers = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('swapx_token');
    if (token) headers['Authorization'] = 'Bearer ' + token;
    let res;
    try {
        res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : null });
    } catch {
        throw new Error('Cannot reach the server. Is it running?');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
}

function setRoleHeader() {
    $('roleIcon').className = 'fa-solid ' + ROLE_ICON[ROLE];
}

// ---------------- LOGIN PAGE ----------------
function initLogin() {
    setRoleHeader();
    $('roleTitle').textContent = cap(ROLE) + ' login';
    $('signupLink').href = 'signup.html?role=' + ROLE;
    $('signupLink').textContent = 'Create a ' + ROLE + ' account';

    const others = ['buyer', 'seller', 'tutor'].filter(r => r !== ROLE);
    $('otherRolesRow').innerHTML = 'Switch to: ' + others.map(r =>
        `<a href="login.html?role=${r}">${cap(r)} login</a>`
    ).join(' · ');

    ['loginEmail', 'loginPass'].forEach(id =>
        $(id).addEventListener('keydown', e => { if (e.key === 'Enter') handleLogin(); }));
}

async function handleLogin() {
    showError('');
    const email = $('loginEmail').value.trim().toLowerCase();
    const password = $('loginPass').value;
    if (!email || !password) return showError('Enter your college email and password.');

    const btn = $('loginBtn');
    btn.disabled = true;
    try {
        const d = await api('/api/login', 'POST', { role: ROLE, email, password });
        localStorage.setItem('swapx_token', d.token);
        location.href = d.hasRole ? dest(ROLE) : 'signup.html?role=' + ROLE;
    } catch (e) {
        showError(e.message);
        btn.disabled = false;
    }
}

// ---------------- SIGNUP PAGE ----------------
let upgradeMode = false;

function addSignupSlot() {
    const day = $('regSlotDay').value;
    const time = $('regSlotTime').value.trim();
    if (!time) return showError('Enter a time slot (e.g. 4:00 PM - 5:00 PM).');
    showError('');
    if (!signupSlots.some(s => s.day_of_week === day && s.time_slot === time)) {
        signupSlots.push({ day_of_week: day, time_slot: time });
        $('regSlotTime').value = '';
        renderSignupSlots();
    }
}

function removeSignupSlot(idx) {
    signupSlots.splice(idx, 1);
    renderSignupSlots();
}

function renderSignupSlots() {
    const box = $('regSlotsList');
    if (!box) return;
    box.innerHTML = signupSlots.map((s, i) => `
        <span class="slot-chip">
            ${s.day_of_week} • ${s.time_slot}
            <button type="button" onclick="removeSignupSlot(${i})" title="Remove">&times;</button>
        </span>
    `).join('');
}

async function initSignup() {
    setRoleHeader();
    $('roleTitle').textContent = 'Create ' + ROLE + ' account';
    $('loginLink').href = 'login.html?role=' + ROLE;

    for (let i = 1; i <= 8; i++) $('regSem').add(new Option('Semester ' + i, i));
    DEPTS.forEach(([v, label]) => $('regDept').add(new Option(v + ' – ' + label, v)));
    $('regDob').max = new Date().toISOString().slice(0, 10);
    if (ROLE === 'seller') $('upiGroup').style.display = 'block';
    if (ROLE === 'tutor') $('tutorFields').style.display = 'block';

    // already logged in? then this is "add the other role" mode
    if (localStorage.getItem('swapx_token')) {
        try {
            const { user } = await api('/api/me');
            const has = ROLE === 'seller' ? user.isSeller : ROLE === 'tutor' ? user.isTutor : user.isBuyer;
            if (has) { location.href = dest(ROLE); return; }
            enterUpgradeMode(user);
        } catch {
            localStorage.removeItem('swapx_token');
        }
    }
    $('signupForm').style.display = 'block';
}

function enterUpgradeMode(user) {
    upgradeMode = true;
    $('roleTitle').textContent = 'Add ' + ROLE + ' role';
    $('fullFields').style.display = 'none';
    $('passFields').style.display = 'none';
    $('upgradeInfo').style.display = 'block';
    let msg = 'Logged in as ' + user.name + ' (' + user.usn + '). Your details and password stay the same – ';
    if (ROLE === 'seller') msg += 'just add your UPI ID to start selling.';
    else if (ROLE === 'tutor') msg += 'complete your offline tutor profile below.';
    else msg += 'confirm to start buying.';
    $('upgradeText').textContent = msg;
    $('signupBtn').textContent = 'Add ' + ROLE + ' role';
    $('loginLink').parentElement.style.display = 'none';
}

function notYou() {
    localStorage.removeItem('swapx_token');
    location.reload();
}

function getTutorPayload() {
    return {
        subjects: $('regTutorSubjects').value,
        bio: $('regTutorBio').value.trim(),
        experience: $('regTutorExp').value.trim(),
        preferred_location: $('regTutorLoc').value.trim(),
        tokens_per_session: Number($('regTutorTokens').value),
        availability: signupSlots
    };
}

function validateTutorFields(t) {
    if (!t.subjects.trim()) return 'Enter at least one subject you can teach.';
    if (t.bio.length < 10) return 'Enter a short tutor description (at least 10 characters).';
    if (!t.preferred_location) return 'Enter your preferred offline campus teaching location.';
    if (!Number.isInteger(t.tokens_per_session) || t.tokens_per_session < 1) return 'Enter a valid token amount per session.';
    if (t.availability.length === 0) return 'Add at least one available day and time slot.';
    return null;
}

async function handleSignup() {
    showError('');
    const btn = $('signupBtn');

    if (upgradeMode) {
        const upi = $('regUpi').value.trim();
        if (ROLE === 'seller' && !UPI_RE.test(upi)) return showError('Enter a valid UPI ID (like name@bank).');
        let payload = { role: ROLE, upi_id: upi };
        if (ROLE === 'tutor') {
            const t = getTutorPayload();
            const err = validateTutorFields(t);
            if (err) return showError(err);
            payload = { ...payload, ...t };
        }
        btn.disabled = true;
        try {
            await api('/api/add-role', 'POST', payload);
            location.href = dest(ROLE);
        } catch (e) { showError(e.message); btn.disabled = false; }
        return;
    }

    const b = {
        role: ROLE,
        email: $('regEmail').value.trim(),
        name: $('regName').value.trim(),
        usn: $('regUsn').value.trim().toUpperCase(),
        semester: $('regSem').value,
        dept: $('regDept').value,
        dob: $('regDob').value,
        password: $('regPass').value,
        upi_id: $('regUpi').value.trim(),
        ...(ROLE === 'tutor' ? getTutorPayload() : {})
    };

    if (!EMAIL_RE.test(b.email)) return showError('Use your college email ending in @kletech.ac.in');
    if (!b.name) return showError('Enter your full name.');
    if (!USN_RE.test(b.usn)) return showError('Enter a valid USN (10-12 letters/digits).');
    if (!b.semester) return showError('Select your semester.');
    if (!b.dept) return showError('Select your department.');
    if (!b.dob) return showError('Enter your date of birth.');
    if (ROLE === 'seller' && !UPI_RE.test(b.upi_id)) return showError('Enter a valid UPI ID (like name@bank).');
    if (ROLE === 'tutor') {
        const err = validateTutorFields(b);
        if (err) return showError(err);
    }
    if (b.password.length < 8) return showError('Password must be at least 8 characters.');
    if (b.password !== $('regPass2').value) return showError('Passwords do not match.');

    btn.disabled = true;
    try {
        const d = await api('/api/signup', 'POST', b);
        localStorage.setItem('swapx_token', d.token);
        location.href = dest(ROLE);
    } catch (e) { showError(e.message); btn.disabled = false; }
}
