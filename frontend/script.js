// SwapX Frontend Application (Marketplace, Cart, Checkout, Token Wallet, Offline Student Tutors)

let user = null;
let products = [];
let currentCategory = 'All';
let currentProduct = null;
let currentViewId = 'marketView';
let cartData = { sellerId: null, sellerName: null, sellerUpiId: null, items: [], totalAmount: 0, itemCount: 0 };
let pendingConflictAdd = null; // { productId, quantity, goToCheckout }
let checkoutData = null;
let selectedPaymentMethod = 'TOKENS';
let sellImageFile = null;

// Tutor state
let currentTutorDetail = null;
let selectedSlotId = null;
let tutorDashData = null;
let editTutorSlots = [];

// ---------- HELPERS ----------
const $ = (id) => document.getElementById(id);

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fmtMoney(n) {
    const num = Number(n || 0);
    return '₹' + (Number.isInteger(num) ? num : num.toFixed(2));
}

function fmtBytes(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
}

function makeIdempotencyKey(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function api(path, method = 'GET', body = null, isFormData = false) {
    const headers = {};
    const token = localStorage.getItem('swapx_token');
    if (token) headers['Authorization'] = 'Bearer ' + token;
    if (!isFormData) headers['Content-Type'] = 'application/json';

    let res;
    try {
        res = await fetch(path, {
            method,
            headers,
            body: body ? (isFormData ? body : JSON.stringify(body)) : null
        });
    } catch {
        throw new Error('Cannot reach the server. Please check if it is running.');
    }

    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/me') {
        localStorage.removeItem('swapx_token');
        location.href = 'login.html';
        throw new Error('Session expired. Please log in again.');
    }
    if (!res.ok) {
        const err = new Error(data.error || 'Something went wrong');
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data;
}

// ---------- APP INIT ----------
window.onload = async () => {
    try {
        user = (await api('/api/me')).user;
    } catch {
        localStorage.removeItem('swapx_token');
        location.href = 'index.html';
        return;
    }

    if (localStorage.getItem('swapx_theme') === 'dark') {
        document.body.classList.add('dark-mode');
    }

    $('mainNav').style.display = 'flex';
    updateProfileUI();
    await refreshWalletBadge();
    if (user.isBuyer) await loadCartBadge();

    const viewParam = new URLSearchParams(location.search).get('view');
    if (viewParam === 'seller' && user.isSeller) {
        switchView('sellerView');
    } else if (viewParam === 'tutorDashboard' && user.isTutor) {
        switchView('tutorDashboardView');
    } else if (viewParam === 'tutors') {
        switchView('tutorsView');
    } else if (user.isBuyer) {
        switchView('marketView');
    } else if (user.isTutor) {
        switchView('tutorDashboardView');
    } else if (user.isSeller) {
        switchView('sellerView');
    } else {
        switchView('tutorsView');
    }
};

function toggleTheme() {
    document.body.classList.toggle('dark-mode');
    localStorage.setItem('swapx_theme', document.body.classList.contains('dark-mode') ? 'dark' : 'light');
}

function logout() {
    localStorage.removeItem('swapx_token');
    location.href = 'index.html';
}

function updateProfileUI() {
    $('profileName').textContent = user.name;
    const roles = [
        user.isBuyer ? 'Buyer' : '',
        user.isSeller ? 'Seller' : '',
        user.isTutor ? 'Tutor' : ''
    ].filter(Boolean).join(' · ');
    $('profileStatus').textContent = `${user.usn} • ${user.dept} Sem ${user.semester} • Trust Score: ${user.trustScore ?? 0} • ${roles || 'Student'}`;

    const upgradeBtns = [];
    if (!user.isBuyer) upgradeBtns.push(`<a class="btn btn-outline btn-auto" href="signup.html?role=buyer">+ Add Buyer Role</a>`);
    if (!user.isSeller) upgradeBtns.push(`<a class="btn btn-outline btn-auto" href="signup.html?role=seller">+ Add Seller Role</a>`);
    if (!user.isTutor) upgradeBtns.push(`<a class="btn btn-outline btn-auto" href="signup.html?role=tutor">+ Become a Tutor</a>`);
    $('roleUpgradeButtons').innerHTML = upgradeBtns.join('');
}

function switchView(id) {
    document.querySelectorAll('.view-section').forEach((el) => el.classList.remove('active'));
    const target = $(id);
    if (target) target.classList.add('active');
    window.scrollTo(0, 0);
    currentViewId = id;

    // Highlight top nav links
    $('navMarketBtn')?.classList.toggle('active', ['marketView', 'detailsView', 'cartView', 'paymentView'].includes(id));
    $('navTutorsBtn')?.classList.toggle('active', ['tutorsView', 'tutorDetailView'].includes(id));

    if (id === 'marketView') loadProducts();
    if (id === 'cartView') loadCart();
    if (id === 'sellerView') renderSeller();
    if (id === 'profileView') loadProfileAndWallet();
    if (id === 'tutorsView') loadTutors();
    if (id === 'tutorDashboardView') loadTutorDashboard();
}

function goHome() {
    if (user && !user.isBuyer) return switchToBuyer();
    switchView('marketView');
}

function switchToBuyer() {
    if (user.isBuyer) switchView('marketView');
    else location.href = 'signup.html?role=buyer';
}

function attemptOpenSeller() {
    if (user.isSeller) switchView('sellerView');
    else location.href = 'signup.html?role=seller';
}

function attemptOpenTutorDashboard() {
    if (user.isTutor) switchView('tutorDashboardView');
    else location.href = 'signup.html?role=tutor';
}

function openTutorsView() {
    switchView('tutorsView');
}

function openCartView() {
    if (!user.isBuyer) return switchToBuyer();
    switchView('cartView');
}

// ---------- MARKETPLACE ----------
async function loadProducts() {
    const grid = $('productGrid');
    grid.innerHTML = '<div class="empty-state">Loading campus listings...</div>';
    try {
        const search = ($('searchInput')?.value || '').trim();
        const params = new URLSearchParams();
        if (currentCategory && currentCategory !== 'All') params.set('category', currentCategory);
        if (search) params.set('search', search);
        const data = await api('/api/products?' + params.toString());
        products = data.products || [];
        renderProductGrid();
    } catch (e) {
        grid.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
}

function renderGrid(cat, btnEl) {
    currentCategory = cat || 'All';
    if (btnEl) {
        document.querySelectorAll('#marketChips .chip').forEach((c) => c.classList.remove('active'));
        btnEl.classList.add('active');
    }
    loadProducts();
}

let searchTimer = null;
function handleSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadProducts, 220);
}

function renderProductGrid() {
    const grid = $('productGrid');
    if (!products.length) {
        grid.innerHTML = '<div class="empty-state">No listings match your filter yet.</div>';
        return;
    }

    grid.innerHTML = products.map((p) => {
        const isOwn = user && (p.seller_usn ? p.seller_usn === user.usn : p.seller_id === user.id);
        const soldOut = p.status !== 'Active' || p.stock < 1;
        return `
        <div class="card" onclick="openDetails(${p.id})">
            <div class="card-img-wrap">
                <img src="${esc(p.image_url)}" alt="${esc(p.title)}">
                ${soldOut ? '<span class="card-badge sold">Sold Out</span>' : `<span class="card-badge">${esc(p.category)}</span>`}
            </div>
            <div class="card-body">
                <h3 class="card-title">${esc(p.title)}</h3>
                <div class="card-meta">${esc(p.seller_name)} • ${p.stock} left</div>
                <div class="card-footer">
                    <span class="card-price">${fmtMoney(p.price)}</span>
                    ${!isOwn && !soldOut && user.isBuyer
                        ? `<button class="btn btn-primary btn-sm" onclick="event.stopPropagation(); quickAddToCart(${p.id})"><i class="fa-solid fa-cart-plus"></i> Add</button>`
                        : ''}
                </div>
            </div>
        </div>`;
    }).join('');
}

async function openDetails(productId) {
    try {
        const { product } = await api(`/api/products/${productId}`);
        currentProduct = product;
        $('detailImg').src = product.image_url;
        $('detailTitle').textContent = product.title;
        $('detailPrice').textContent = fmtMoney(product.price);
        $('detailSellerName').textContent = `${product.seller_name} (${product.seller_dept || 'Student'})`;
        $('detailDesc').textContent = product.description;

        const soldOut = product.status !== 'Active' || product.stock < 1;
        const isOwn = user && (product.seller_usn ? product.seller_usn === user.usn : product.seller_id === user.id);
        $('detailStock').textContent = soldOut ? 'Sold Out' : `${product.stock} in stock`;
        $('detailStock').className = 'stock-tag' + (soldOut ? ' out' : '');

        $('btnAddToCart').disabled = soldOut || isOwn;
        $('btnBuyNow').disabled = soldOut || isOwn;
        $('btnAddToCart').style.display = isOwn ? 'none' : '';
        $('btnBuyNow').style.display = isOwn ? 'none' : '';

        switchView('detailsView');
    } catch (e) {
        alert(e.message);
    }
}

// ---------- BUYER CART (SINGLE-SELLER RESTRICTION) ----------
async function loadCartBadge() {
    try {
        const data = await api('/api/cart');
        cartData = data;
        const badge = $('cartBadge');
        if (badge) {
            badge.textContent = data.itemCount || 0;
            badge.style.display = data.itemCount > 0 ? 'inline-flex' : 'none';
        }
    } catch {
        // Ignore if not buyer
    }
}

async function quickAddToCart(productId) {
    await addToCart(productId, 1, false, false);
}

async function addToCartFromDetails() {
    if (!currentProduct) return;
    if (!user.isBuyer) return switchToBuyer();
    await addToCart(currentProduct.id, 1, false, false);
}

async function buyNowFromDetails() {
    if (!currentProduct) return;
    if (!user.isBuyer) return switchToBuyer();
    await addToCart(currentProduct.id, 1, false, true);
}

async function addToCart(productId, quantity = 1, clearExisting = false, goToCheckout = false) {
    try {
        const data = await api('/api/cart/items', 'POST', { productId, quantity, clearExisting });
        cartData = data;
        await loadCartBadge();
        if (goToCheckout) {
            await proceedToPayment();
        } else {
            alert('Added to cart!');
        }
    } catch (e) {
        if (e.status === 409 && e.data?.code === 'DIFFERENT_SELLER') {
            pendingConflictAdd = { productId, quantity, goToCheckout };
            $('sellerConflictMsg').textContent =
                `Your cart already contains products from ${e.data.existingSellerName}. You can purchase items from only one seller at a time. Clear your existing cart to continue with ${e.data.newSellerName}?`;
            $('sellerConflictModal').style.display = 'flex';
        } else {
            alert(e.message);
        }
    }
}

function closeConflictModal() {
    pendingConflictAdd = null;
    $('sellerConflictModal').style.display = 'none';
}

async function confirmClearAndAdd() {
    if (!pendingConflictAdd) return;
    const { productId, quantity, goToCheckout } = pendingConflictAdd;
    $('sellerConflictModal').style.display = 'none';
    pendingConflictAdd = null;
    await addToCart(productId, quantity, true, goToCheckout);
}

async function loadCart() {
    const list = $('cartItemsList');
    list.innerHTML = '<div class="empty-state">Loading cart...</div>';
    try {
        cartData = await api('/api/cart');
        await loadCartBadge();
        renderCart();
    } catch (e) {
        list.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
}

function renderCart() {
    const list = $('cartItemsList');
    const hasItems = cartData.items && cartData.items.length > 0;
    $('clearCartBtn').style.display = hasItems ? 'inline-flex' : 'none';
    $('cartSellerBanner').style.display = hasItems ? 'flex' : 'none';
    $('cartSummaryCard').style.display = hasItems ? 'block' : 'none';

    if (!hasItems) {
        list.innerHTML = '<div class="empty-state">Your cart is empty. Browse the marketplace to add items!</div>';
        return;
    }

    $('cartSellerName').textContent = cartData.sellerName || 'Seller';
    $('cartTotalAmount').textContent = fmtMoney(cartData.totalAmount);

    list.innerHTML = cartData.items.map((item) => `
        <div class="list-item cart-row">
            <img src="${esc(item.imageUrl)}" class="cart-thumb" alt="${esc(item.title)}">
            <div class="cart-item-info">
                <strong>${esc(item.title)}</strong>
                <div class="hint-text">${fmtMoney(item.price)} each • ${item.stock} in stock</div>
            </div>
            <div class="qty-controls">
                <button class="btn btn-outline btn-xs" onclick="updateCartQty(${item.productId}, ${item.quantity - 1})">-</button>
                <span class="qty-val">${item.quantity}</span>
                <button class="btn btn-outline btn-xs" onclick="updateCartQty(${item.productId}, ${item.quantity + 1})">+</button>
            </div>
            <div class="cart-item-sub">
                <strong>${fmtMoney(item.subtotal)}</strong>
                <button class="btn btn-danger btn-xs" onclick="removeCartItem(${item.productId})" title="Remove"><i class="fa-solid fa-trash"></i></button>
            </div>
        </div>
    `).join('');
}

async function updateCartQty(productId, qty) {
    try {
        cartData = await api(`/api/cart/items/${productId}`, 'PATCH', { quantity: qty });
        await loadCartBadge();
        renderCart();
    } catch (e) {
        alert(e.message);
    }
}

async function removeCartItem(productId) {
    try {
        cartData = await api(`/api/cart/items/${productId}`, 'DELETE');
        await loadCartBadge();
        renderCart();
    } catch (e) {
        alert(e.message);
    }
}

async function clearCart() {
    if (!confirm('Clear all items from your cart?')) return;
    try {
        cartData = await api('/api/cart', 'DELETE');
        await loadCartBadge();
        renderCart();
    } catch (e) {
        alert(e.message);
    }
}

// ---------- CHECKOUT & PAYMENT (TOKENS, UPI, COD - NO ESCROW) ----------
async function proceedToPayment() {
    try {
        checkoutData = await api('/api/checkout');
        $('checkoutSellerName').textContent = checkoutData.sellerName || 'Seller';
        $('payAmount').textContent = fmtMoney(checkoutData.totalAmount);

        $('checkoutItemsSummary').innerHTML = checkoutData.items.map((it) => `
            <div class="checkout-item-line">
                <span>${esc(it.title)} × ${it.quantity}</span>
                <strong>${fmtMoney(it.subtotal)}</strong>
            </div>
        `).join('');

        // Tokens panel
        $('checkoutTokenBalance').textContent = `${checkoutData.tokenBalance} Tokens`;
        $('checkoutTokenCost').textContent = `${checkoutData.tokenCost} Tokens`;
        const insufficient = checkoutData.tokenBalance < checkoutData.tokenCost;
        $('tokenInsufficientMsg').style.display = insufficient ? 'block' : 'none';
        $('payTokensBtn').disabled = insufficient;

        // UPI panel
        if (checkoutData.upiUri) {
            $('checkoutSellerUpi').textContent = checkoutData.sellerUpiId;
            $('checkoutUpiAmount').textContent = fmtMoney(checkoutData.totalAmount);
            $('qrCodeImg').src = checkoutData.qrDataUrl || `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(checkoutData.upiUri)}`;
            $('qrCodeImg').style.display = 'block';
            $('payUpiBtn').disabled = false;
        } else {
            $('checkoutSellerUpi').textContent = 'Seller has not registered a UPI ID';
            $('checkoutUpiAmount').textContent = fmtMoney(checkoutData.totalAmount);
            $('qrCodeImg').style.display = 'none';
            $('payUpiBtn').disabled = true;
        }
        $('upiRefInput').value = '';

        togglePaymentMethod(insufficient ? 'UPI' : 'TOKENS');
        switchView('paymentView');
    } catch (e) {
        alert(e.message);
    }
}

function togglePaymentMethod(method) {
    selectedPaymentMethod = method;
    $('optTokens').classList.toggle('active', method === 'TOKENS');
    $('optUpi').classList.toggle('active', method === 'UPI');
    $('optCod').classList.toggle('active', method === 'COD');

    $('tokensSection').style.display = method === 'TOKENS' ? 'block' : 'none';
    $('upiSection').style.display = method === 'UPI' ? 'block' : 'none';
    $('codSection').style.display = method === 'COD' ? 'block' : 'none';
}

async function placeOrder(method) {
    const btnMap = { TOKENS: 'payTokensBtn', UPI: 'payUpiBtn', COD: 'payCodBtn' };
    const btn = $(btnMap[method]);
    if (btn) btn.disabled = true;

    try {
        const payload = {
            paymentMethod: method,
            upiRef: method === 'UPI' ? $('upiRefInput').value.trim() : null,
            idempotencyKey: makeIdempotencyKey('ord')
        };
        const res = await api('/api/checkout/place-order', 'POST', payload);
        await loadCartBadge();
        await refreshWalletBadge();
        alert(`Order #${res.orderId} placed! Payment status: ${res.paymentStatus}`);
        switchView('profileView');
    } catch (e) {
        alert(e.message);
        if (btn) btn.disabled = false;
    }
}

// ---------- SELLER HUB ----------
async function renderSeller() {
    try {
        const [invRes, ordRes] = await Promise.all([
            api('/api/seller/products'),
            api('/api/seller/orders')
        ]);
        const myProds = invRes.products || [];
        const sellerOrders = ordRes.orders || [];

        const totalEarnings = sellerOrders
            .filter((o) => o.payment_status === 'VERIFIED' || o.payment_status === 'Paid')
            .reduce((sum, o) => sum + Number(o.total_amount || 0), 0);
        const activeCount = myProds.filter((p) => p.status === 'Active' && p.stock > 0).length;

        $('statEarnings').textContent = fmtMoney(totalEarnings);
        $('statActive').textContent = activeCount;

        const invList = $('inventoryList');
        if (!myProds.length) {
            invList.innerHTML = '<div class="empty-state">You have not listed any items yet. Click "List item" to start selling.</div>';
        } else {
            invList.innerHTML = myProds.map((p) => `
                <div class="list-item">
                    <div class="list-left">
                        <img src="${esc(p.image_url)}" class="mini-thumb" alt="${esc(p.title)}">
                        <div>
                            <strong>${esc(p.title)}</strong>
                            <div class="hint-text">${fmtMoney(p.price)} • Stock: ${p.stock} • <span class="badge ${p.status === 'Active' ? 'ok' : 'muted'}">${esc(p.status)}</span></div>
                        </div>
                    </div>
                    <div class="list-actions">
                        <button class="btn btn-danger btn-xs" onclick="deleteSellerProduct(${p.id})"><i class="fa-solid fa-trash"></i> Delete</button>
                    </div>
                </div>
            `).join('');
        }

        const ordList = $('sellerOrdersList');
        if (!sellerOrders.length) {
            ordList.innerHTML = '<div class="empty-state">No incoming orders yet.</div>';
        } else {
            ordList.innerHTML = sellerOrders.map((o) => {
                const itemsText = (o.items || []).map((i) => `${esc(i.title)} × ${i.quantity}`).join(', ');
                const isPaid = o.payment_status === 'VERIFIED' || o.payment_status === 'Paid';
                const canVerify = !isPaid && !['CANCELLED', 'Cancelled', 'REFUNDED'].includes(o.order_status);
                const canHandover = (isPaid || o.payment_method === 'COD') && !o.seller_handover_confirmed && !['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(o.order_status);
                return `
                <div class="list-item order-card">
                    <div>
                        <strong>Order #${o.id}</strong> — ${itemsText}
                        <div class="hint-text">Buyer: ${esc(o.buyer_name)} (${esc(o.buyer_usn)}) • Total: <strong>${fmtMoney(o.total_amount)}</strong></div>
                        <div class="hint-text">Method: <strong>${esc(o.payment_method)}</strong> • Payment: <span class="badge ${isPaid ? 'ok' : 'warn'}">${esc(o.payment_status)}</span> • Order: ${esc(o.order_status)}</div>
                        ${o.upi_ref ? `<div class="hint-text">UPI Ref: <code>${esc(o.upi_ref)}</code></div>` : ''}
                    </div>
                    <div class="list-actions">
                        ${canVerify ? `<button class="btn btn-primary btn-xs" onclick="verifySellerPayment(${o.id})"><i class="fa-solid fa-check"></i> Confirm Payment</button>` : ''}
                        ${canHandover ? `<button class="btn btn-outline btn-xs" onclick="confirmOrderHandover(${o.id}, 'seller')"><i class="fa-solid fa-handshake"></i> Confirm Handover</button>` : ''}
                    </div>
                </div>`;
            }).join('');
        }
    } catch (e) {
        $('inventoryList').innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
}

async function deleteSellerProduct(id) {
    if (!confirm('Delete this listing?')) return;
    try {
        await api(`/api/products/${id}`, 'DELETE');
        renderSeller();
    } catch (e) {
        alert(e.message);
    }
}

async function verifySellerPayment(orderId) {
    if (!confirm('Confirm that you received payment for Order #' + orderId + '?')) return;
    try {
        await api(`/api/seller/orders/${orderId}/verify-payment`, 'POST');
        renderSeller();
    } catch (e) {
        alert(e.message);
    }
}

async function confirmOrderHandover(orderId, role) {
    if (!confirm('Confirm campus handover for Order #' + orderId + '?')) return;
    try {
        await api(`/api/orders/${orderId}/confirm-handover`, 'POST');
        if (role === 'seller') renderSeller();
        else loadProfileAndWallet();
    } catch (e) {
        alert(e.message);
    }
}

function openSellModal() {
    sellImageFile = null;
    $('sellImgInput').value = '';
    $('sellImgPreview').innerHTML = '<div class="upload-placeholder"><i class="fa-solid fa-cloud-arrow-up"></i><br>Click to upload image (required)</div>';
    $('sellTitle').value = '';
    $('sellPrice').value = '';
    $('sellStock').value = '1';
    $('sellDesc').value = '';
    $('sellError').style.display = 'none';
    $('sellModal').style.display = 'flex';
}

function previewImage(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    sellImageFile = file;
    $('sellError').style.display = 'none';
    const reader = new FileReader();
    reader.onload = (e) => {
        $('sellImgPreview').innerHTML = `<img src="${e.target.result}" alt="Preview">`;
    };
    reader.readAsDataURL(file);
}

function generateAiDesc() {
    const title = $('sellTitle').value.trim() || 'Campus item';
    const cat = $('sellCat').value;
    $('sellDesc').value = `Well-maintained ${title} (${cat}) in great working condition. Available for quick campus pickup.`;
}

async function submitListing() {
    const title = $('sellTitle').value.trim();
    const price = $('sellPrice').value;
    const stock = $('sellStock').value || '1';
    const category = $('sellCat').value;
    const description = $('sellDesc').value.trim();

    if (!sellImageFile) {
        $('sellError').textContent = '⚠ Please upload an image!';
        $('sellError').style.display = 'block';
        return;
    }
    if (!title || !price || !description) {
        $('sellError').textContent = '⚠ Title, price, and description are required.';
        $('sellError').style.display = 'block';
        return;
    }

    const btn = $('publishListingBtn');
    btn.disabled = true;
    try {
        const fd = new FormData();
        fd.append('image', sellImageFile);
        fd.append('title', title);
        fd.append('price', price);
        fd.append('stock', stock);
        fd.append('category', category);
        fd.append('description', description);

        await api('/api/products', 'POST', fd, true);
        $('sellModal').style.display = 'none';
        renderSeller();
    } catch (e) {
        $('sellError').textContent = '⚠ ' + e.message;
        $('sellError').style.display = 'block';
    } finally {
        btn.disabled = false;
    }
}

// ---------- PROFILE, TOKEN WALLET & ORDERS ----------
async function refreshWalletBadge() {
    try {
        const data = await api('/api/wallet');
        $('navTokenBalance').textContent = data.wallet.balance;
        return data;
    } catch {
        return null;
    }
}

async function loadProfileAndWallet() {
    updateProfileUI();
    try {
        const [walletRes, ordersRes, bookingsRes] = await Promise.all([
            api('/api/wallet'),
            api('/api/orders'),
            api('/api/tutor-bookings/my')
        ]);

        // Wallet
        const w = walletRes.wallet;
        $('navTokenBalance').textContent = w.balance;
        $('walletBalance').textContent = w.balance;
        $('walletReceived').textContent = w.total_received;
        $('walletSpent').textContent = w.total_spent;

        const txList = $('walletTxList');
        const txs = walletRes.transactions || [];
        if (!txs.length) {
            txList.innerHTML = '<div class="empty-state">No token transactions yet.</div>';
        } else {
            txList.innerHTML = txs.map((tx) => `
                <div class="list-item tx-row">
                    <div>
                        <strong>${esc(tx.description)}</strong>
                        <div class="hint-text">${new Date(tx.created_at).toLocaleString()} • Balance after: ${tx.balance_after}</div>
                    </div>
                    <span class="tx-amt ${tx.type === 'credit' ? 'credit' : 'debit'}">
                        ${tx.type === 'credit' ? '+' : '-'}${tx.amount} Tokens
                    </span>
                </div>
            `).join('');
        }

        // Orders
        const ordList = $('ordersList');
        const ords = ordersRes.orders || [];
        if (!ords.length) {
            ordList.innerHTML = '<div class="empty-state">No marketplace orders yet.</div>';
        } else {
            ordList.innerHTML = ords.map((o) => {
                const itemsText = (o.items || []).map((i) => `${esc(i.title)} × ${i.quantity}`).join(', ');
                const isPaid = o.payment_status === 'VERIFIED' || o.payment_status === 'Paid';
                const canHandover = (isPaid || o.payment_method === 'COD') && !o.buyer_handover_confirmed && !['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(o.order_status);
                return `
                <div class="list-item">
                    <div>
                        <strong>Order #${o.id}</strong> — ${itemsText}
                        <div class="hint-text">Seller: ${esc(o.seller_name)} • Total: <strong>${fmtMoney(o.total_amount)}</strong></div>
                        <div class="hint-text">Method: ${esc(o.payment_method)} • Payment: <span class="badge ${isPaid ? 'ok' : 'warn'}">${esc(o.payment_status)}</span> • Status: ${esc(o.order_status)}</div>
                    </div>
                    <div class="list-actions">
                        ${canHandover ? `<button class="btn btn-primary btn-xs" onclick="confirmOrderHandover(${o.id}, 'buyer')"><i class="fa-solid fa-handshake"></i> Confirm Handover</button>` : ''}
                    </div>
                </div>`;
            }).join('');
        }

        // My Tutoring Bookings
        const bkList = $('myTutorBookingsList');
        const bks = bookingsRes.bookings || [];
        if (!bks.length) {
            bkList.innerHTML = '<div class="empty-state">No offline tutoring bookings yet.</div>';
        } else {
            bkList.innerHTML = bks.map((b) => `
                <div class="list-item">
                    <div>
                        <strong>${esc(b.subject)}</strong> with ${esc(b.tutor_name)}
                        <div class="hint-text">${esc(b.session_date)} (${esc(b.day_of_week)}) • ${esc(b.time_slot)} • 📍 ${esc(b.location)}</div>
                        <div class="hint-text">Paid: <strong>${b.tokens_paid} Tokens</strong> • Status: <span class="badge ${b.status === 'Accepted' || b.status === 'Completed' ? 'ok' : (b.status === 'Pending' ? 'warn' : 'muted')}">${esc(b.status)}</span></div>
                    </div>
                    <div class="list-actions">
                        ${['Pending', 'Accepted'].includes(b.status) ? `<button class="btn btn-danger btn-xs" onclick="cancelMyBooking(${b.id})">Cancel</button>` : ''}
                    </div>
                </div>
            `).join('');
        }
    } catch (e) {
        console.error(e);
    }
}

async function cancelMyBooking(id) {
    if (!confirm('Cancel this tutoring booking and refund tokens?')) return;
    try {
        const res = await api(`/api/tutor-bookings/${id}/cancel`, 'POST');
        alert(res.message);
        loadProfileAndWallet();
    } catch (e) {
        alert(e.message);
    }
}

// ---------- CUSTOMER SUPPORT (TRACK ORDER) ----------
async function trackOrder() {
    const id = $('trackInput').value.trim();
    if (!id) return;
    try {
        const { order } = await api(`/api/orders/${id}`);
        $('trackOrderId').textContent = order.id;
        $('trackTitle').textContent = (order.items || []).map((i) => i.title).join(', ') || 'Order';
        $('trackMethod').textContent = order.payment_method;
        $('trackPayStatus').textContent = order.payment_status;
        $('trackStatusVal').textContent = order.order_status;
        $('trackResult').style.display = 'block';
    } catch (e) {
        $('trackResult').style.display = 'none';
        alert(e.message);
    }
}

// ---------- BUYER-SELLER CHAT ----------
async function openSellerChat() {
    if (!currentProduct) return;
    $('sellerWindow').style.display = 'flex';
    await loadProductMessages();
}

function closeSellerChat() {
    $('sellerWindow').style.display = 'none';
}

async function loadProductMessages() {
    if (!currentProduct) return;
    try {
        const { messages } = await api(`/api/products/${currentProduct.id}/messages`);
        const body = $('sellerBody');
        if (!messages.length) {
            body.innerHTML = '<div class="hint-text" style="text-align:center; padding:12px;">Start a conversation about this item.</div>';
        } else {
            body.innerHTML = messages.map((m) => `
                <div class="msg ${(m.sender_usn ? m.sender_usn === user.usn : m.sender_id === user.id) ? 'me' : 'them'}">
                    <div class="msg-sender">${esc(m.sender_name)}</div>
                    <div>${esc(m.message)}</div>
                </div>
            `).join('');
            body.scrollTop = body.scrollHeight;
        }
    } catch (e) {
        console.error(e);
    }
}

function handleSellerEnter(e) {
    if (e.key === 'Enter') sendSellerMsg();
}

async function sendSellerMsg() {
    if (!currentProduct) return;
    const input = $('sellerInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try {
        await api(`/api/products/${currentProduct.id}/messages`, 'POST', { message: text });
        await loadProductMessages();
    } catch (e) {
        alert(e.message);
    }
}

// ---------- STUDENT TUTORS BROWSE & NOTES ----------
function switchTutorBrowseTab(tab) {
    $('tabFindTutors').classList.toggle('active', tab === 'tutors');
    $('tabBrowseNotes').classList.toggle('active', tab === 'notes');
    $('tutorsBrowsePanel').style.display = tab === 'tutors' ? 'block' : 'none';
    $('notesBrowsePanel').style.display = tab === 'notes' ? 'block' : 'none';
    if (tab === 'tutors') loadTutors();
    else loadAllNotes();
}

async function loadTutors() {
    const grid = $('tutorsGrid');
    grid.innerHTML = '<div class="empty-state">Loading student tutors...</div>';
    try {
        const params = new URLSearchParams();
        const q = ($('tutorSearchInput')?.value || '').trim();
        const dept = $('tutorDeptFilter')?.value || 'All';
        const sem = $('tutorSemFilter')?.value || 'All';
        if (q) params.set('search', q);
        if (dept !== 'All') params.set('dept', dept);
        if (sem !== 'All') params.set('semester', sem);

        const { tutors } = await api('/api/tutors?' + params.toString());
        if (!tutors.length) {
            grid.innerHTML = '<div class="empty-state">No tutors found matching your filters.</div>';
            return;
        }
        grid.innerHTML = tutors.map((t) => `
            <div class="card tutor-card" onclick="openTutorDetail(${t.id})">
                <div class="card-body">
                    <div class="tutor-card-top">
                        <div class="avatar small-avatar"><i class="fa-solid fa-chalkboard-user"></i></div>
                        <div>
                            <h3 class="card-title">${esc(t.name)}</h3>
                            <div class="card-meta">${esc(t.dept)} • Sem ${t.semester}</div>
                        </div>
                    </div>
                    <p class="tutor-card-bio">${esc(t.bio)}</p>
                    <div class="tag-list">
                        ${(t.subjects || []).slice(0, 4).map((s) => `<span class="subj-tag">${esc(s)}</span>`).join('')}
                    </div>
                    <div class="card-meta" style="margin-top:8px;"><i class="fa-solid fa-location-dot"></i> ${esc(t.preferred_location)} • ${t.notesCount || 0} PDF notes</div>
                    <div class="card-footer" style="margin-top:10px;">
                        <span class="card-price"><i class="fa-solid fa-coins"></i> ${t.tokens_per_session} Tokens/session</span>
                        <button class="btn btn-primary btn-sm">View &amp; Book</button>
                    </div>
                </div>
            </div>
        `).join('');
    } catch (e) {
        grid.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
}

async function loadAllNotes() {
    const list = $('notesBrowseList');
    list.innerHTML = '<div class="empty-state">Loading published notes...</div>';
    try {
        const q = ($('notesSearchInput')?.value || '').trim();
        const params = new URLSearchParams();
        if (q) params.set('search', q);
        const { notes } = await api('/api/tutor/notes?' + params.toString());
        if (!notes.length) {
            list.innerHTML = '<div class="empty-state">No PDF notes found.</div>';
            return;
        }
        list.innerHTML = notes.map((n) => `
            <div class="list-item">
                <div>
                    <strong><i class="fa-solid fa-file-pdf" style="color:#c53030;"></i> ${esc(n.title)}</strong>
                    <div class="hint-text">${esc(n.subject)} • By ${esc(n.tutor_name)} (${esc(n.tutor_dept)} Sem ${n.tutor_semester}) • ${fmtBytes(n.file_size)}</div>
                    ${n.description ? `<div class="hint-text">${esc(n.description)}</div>` : ''}
                </div>
                <div class="list-actions">
                    <a class="btn btn-outline btn-xs" href="/api/tutor/notes/${n.id}/download" target="_blank"><i class="fa-solid fa-download"></i> View / Download PDF</a>
                </div>
            </div>
        `).join('');
    } catch (e) {
        list.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
}

async function openTutorDetail(tutorId) {
    try {
        const [tRes, wRes] = await Promise.all([
            api(`/api/tutors/${tutorId}`),
            api('/api/wallet')
        ]);
        const t = tRes.tutor;
        currentTutorDetail = t;
        selectedSlotId = null;

        $('tdName').textContent = t.name;
        $('tdMeta').textContent = `${t.dept} • Semester ${t.semester} • ${t.usn}`;
        $('tdBio').textContent = t.bio;
        $('tdLocation').textContent = t.preferred_location;
        $('tdExpRow').style.display = t.experience ? 'block' : 'none';
        $('tdExperience').textContent = t.experience || '';
        $('tdTokens').textContent = t.tokens_per_session;
        $('tdMyBalance').textContent = `${wRes.wallet.balance} Tokens`;
        $('tdFee').textContent = `${t.tokens_per_session} Tokens`;

        $('tdSubjects').innerHTML = (t.subjects || []).map((s) => `<span class="subj-tag">${esc(s)}</span>`).join('');
        $('bookSubject').innerHTML = (t.subjects || []).map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');

        const today = new Date().toISOString().slice(0, 10);
        $('bookDate').min = today;
        $('bookDate').value = today;
        $('bookError').textContent = '';

        const notesList = $('tdNotesList');
        if (!t.notes || !t.notes.length) {
            notesList.innerHTML = '<div class="empty-state">No PDF notes published by this tutor yet.</div>';
        } else {
            notesList.innerHTML = t.notes.map((n) => `
                <div class="list-item">
                    <div>
                        <strong><i class="fa-solid fa-file-pdf" style="color:#c53030;"></i> ${esc(n.title)}</strong>
                        <div class="hint-text">${esc(n.subject)} • ${fmtBytes(n.file_size)}</div>
                    </div>
                    <a class="btn btn-outline btn-xs" href="/api/tutor/notes/${n.id}/download" target="_blank">PDF</a>
                </div>
            `).join('');
        }

        switchView('tutorDetailView');
        await loadTutorSlotsForDate();
    } catch (e) {
        alert(e.message);
    }
}

async function loadTutorSlotsForDate() {
    if (!currentTutorDetail) return;
    const date = $('bookDate').value;
    const container = $('bookSlotsContainer');
    selectedSlotId = null;
    if (!date) {
        container.innerHTML = '<div class="hint-text">Select a date to see available slots.</div>';
        return;
    }
    try {
        const { slots } = await api(`/api/tutors/${currentTutorDetail.id}/slots?date=${encodeURIComponent(date)}`);
        if (!slots.length) {
            container.innerHTML = '<div class="hint-text">No slots configured by this tutor.</div>';
            return;
        }
        container.innerHTML = slots.map((s) => `
            <button type="button" class="slot-btn ${s.isBooked ? 'booked' : ''}" ${s.isBooked ? 'disabled' : ''} onclick="selectBookingSlot(${s.id}, this)">
                <div><strong>${esc(s.day_of_week)}</strong></div>
                <div>${esc(s.time_slot)}</div>
                ${s.isBooked ? '<small>Booked</small>' : ''}
            </button>
        `).join('');
    } catch (e) {
        container.innerHTML = `<div class="hint-text">${esc(e.message)}</div>`;
    }
}

function selectBookingSlot(availId, btnEl) {
    selectedSlotId = availId;
    document.querySelectorAll('#bookSlotsContainer .slot-btn').forEach((b) => b.classList.remove('active'));
    btnEl.classList.add('active');
    $('bookError').textContent = '';
}

async function bookTutorSession() {
    if (!currentTutorDetail) return;
    $('bookError').textContent = '';
    const subject = $('bookSubject').value;
    const sessionDate = $('bookDate').value;
    if (!subject || !sessionDate || !selectedSlotId) {
        $('bookError').textContent = 'Please select a subject, date, and an available time slot.';
        return;
    }

    const btn = $('bookSessionBtn');
    btn.disabled = true;
    try {
        const res = await api('/api/tutor-bookings', 'POST', {
            tutorId: currentTutorDetail.id,
            availabilityId: selectedSlotId,
            subject,
            sessionDate,
            idempotencyKey: makeIdempotencyKey('tb')
        });
        await refreshWalletBadge();
        alert(res.message);
        switchView('profileView');
    } catch (e) {
        $('bookError').textContent = e.message;
    } finally {
        btn.disabled = false;
    }
}

// ---------- TUTOR DASHBOARD ----------
async function loadTutorDashboard() {
    try {
        tutorDashData = await api('/api/tutor/dashboard');
        const st = tutorDashData.stats;
        $('tdStatNotes').textContent = st.totalNotes;
        $('tdStatBookings').textContent = st.totalBookings;
        $('tdStatUpcoming').textContent = st.upcomingSessions;
        $('tdStatCompleted').textContent = st.completedSessions;
        $('tdStatEarnings').textContent = st.tokenEarnings;

        renderTutorRequests();
        renderTutorSchedule();
        renderTutorMyNotes();
        populateEditTutorProfile();
        renderTutorEarnings();
    } catch (e) {
        console.error(e);
    }
}

function switchTutorDashTab(tab, btnEl) {
    document.querySelectorAll('#tutorDashTabs .chip').forEach((c) => c.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');

    const map = {
        requests: 'tdTabRequests',
        schedule: 'tdTabSchedule',
        myNotes: 'tdTabMyNotes',
        uploadNotes: 'tdTabUploadNotes',
        tutorProfile: 'tdTabTutorProfile',
        earnings: 'tdTabEarnings'
    };
    Object.values(map).forEach((id) => { $(id).style.display = 'none'; });
    if (map[tab]) $(map[tab]).style.display = 'block';
}

function renderTutorRequests() {
    const list = $('tdRequestsList');
    const pending = (tutorDashData.bookings || []).filter((b) => b.status === 'Pending');
    if (!pending.length) {
        list.innerHTML = '<div class="empty-state">No pending session requests.</div>';
        return;
    }
    list.innerHTML = pending.map((b) => `
        <div class="list-item">
            <div>
                <strong>${esc(b.subject)}</strong> — ${esc(b.student_name)} (${esc(b.student_usn)})
                <div class="hint-text">${esc(b.session_date)} (${esc(b.day_of_week)}) • ${esc(b.time_slot)} • ${b.tokens_paid} Tokens</div>
            </div>
            <div class="list-actions">
                <button class="btn btn-primary btn-xs" onclick="acceptTutorBooking(${b.id})">Accept</button>
                <button class="btn btn-danger btn-xs" onclick="rejectTutorBooking(${b.id})">Reject</button>
            </div>
        </div>
    `).join('');
}

function renderTutorSchedule() {
    const list = $('tdScheduleList');
    const sched = (tutorDashData.bookings || []).filter((b) => ['Accepted', 'Completed'].includes(b.status));
    if (!sched.length) {
        list.innerHTML = '<div class="empty-state">No accepted or completed sessions yet.</div>';
        return;
    }
    list.innerHTML = sched.map((b) => `
        <div class="list-item">
            <div>
                <strong>${esc(b.subject)}</strong> — ${esc(b.student_name)} (${esc(b.student_dept)} Sem ${b.student_semester})
                <div class="hint-text">${esc(b.session_date)} (${esc(b.day_of_week)}) • ${esc(b.time_slot)} • 📍 ${esc(b.location)}</div>
                <div class="hint-text">Status: <span class="badge ok">${esc(b.status)}</span> • ${b.tokens_paid} Tokens</div>
            </div>
            <div class="list-actions">
                ${b.status === 'Accepted' ? `<button class="btn btn-primary btn-xs" onclick="completeTutorBooking(${b.id})">Mark Completed</button>` : ''}
            </div>
        </div>
    `).join('');
}

async function acceptTutorBooking(id) {
    try {
        await api(`/api/tutor-bookings/${id}/accept`, 'POST');
        loadTutorDashboard();
    } catch (e) { alert(e.message); }
}

async function rejectTutorBooking(id) {
    if (!confirm('Reject this session request and refund tokens to the student?')) return;
    try {
        await api(`/api/tutor-bookings/${id}/reject`, 'POST');
        await refreshWalletBadge();
        loadTutorDashboard();
    } catch (e) { alert(e.message); }
}

async function completeTutorBooking(id) {
    try {
        await api(`/api/tutor-bookings/${id}/complete`, 'POST');
        loadTutorDashboard();
    } catch (e) { alert(e.message); }
}

function renderTutorMyNotes() {
    const list = $('tdMyNotesList');
    const notes = tutorDashData.notes || [];
    if (!notes.length) {
        list.innerHTML = '<div class="empty-state">You have not uploaded any PDF notes yet.</div>';
        return;
    }
    list.innerHTML = notes.map((n) => `
        <div class="list-item">
            <div>
                <strong><i class="fa-solid fa-file-pdf" style="color:#c53030;"></i> ${esc(n.title)}</strong>
                <div class="hint-text">${esc(n.subject)} • ${fmtBytes(n.file_size)}</div>
                ${n.description ? `<div class="hint-text">${esc(n.description)}</div>` : ''}
            </div>
            <div class="list-actions">
                <a class="btn btn-outline btn-xs" href="/api/tutor/notes/${n.id}/download" target="_blank">View</a>
                <button class="btn btn-outline btn-xs" onclick="openEditNoteModal(${n.id})">Edit</button>
                <button class="btn btn-danger btn-xs" onclick="deleteTutorNote(${n.id})">Delete</button>
            </div>
        </div>
    `).join('');
}

async function uploadTutorNote() {
    const title = $('noteTitle').value.trim();
    const subject = $('noteSubject').value.trim();
    const description = $('noteDesc').value.trim();
    const file = $('notePdfFile').files[0];
    $('uploadNoteErr').textContent = '';

    if (!title || !subject || !file) {
        $('uploadNoteErr').textContent = 'Title, subject, and a PDF file are required.';
        return;
    }

    const btn = $('uploadNoteBtn');
    btn.disabled = true;
    try {
        const fd = new FormData();
        fd.append('title', title);
        fd.append('subject', subject);
        fd.append('description', description);
        fd.append('pdf', file);

        await api('/api/tutor/notes', 'POST', fd, true);
        $('noteTitle').value = '';
        $('noteSubject').value = '';
        $('noteDesc').value = '';
        $('notePdfFile').value = '';
        await loadTutorDashboard();
        const myNotesBtn = document.querySelector('#tutorDashTabs .chip:nth-child(3)');
        switchTutorDashTab('myNotes', myNotesBtn);
    } catch (e) {
        $('uploadNoteErr').textContent = e.message;
    } finally {
        btn.disabled = false;
    }
}

function openEditNoteModal(noteId) {
    const note = (tutorDashData.notes || []).find((n) => n.id === noteId);
    if (!note) return;
    $('editNoteId').value = note.id;
    $('editNoteTitle').value = note.title;
    $('editNoteSubject').value = note.subject;
    $('editNoteDesc').value = note.description || '';
    $('editNoteModal').style.display = 'flex';
}

async function saveEditedNote() {
    const id = $('editNoteId').value;
    try {
        await api(`/api/tutor/notes/${id}`, 'PUT', {
            title: $('editNoteTitle').value.trim(),
            subject: $('editNoteSubject').value.trim(),
            description: $('editNoteDesc').value.trim()
        });
        $('editNoteModal').style.display = 'none';
        loadTutorDashboard();
    } catch (e) {
        alert(e.message);
    }
}

async function deleteTutorNote(id) {
    if (!confirm('Delete this PDF note permanently?')) return;
    try {
        await api(`/api/tutor/notes/${id}`, 'DELETE');
        loadTutorDashboard();
    } catch (e) {
        alert(e.message);
    }
}

function populateEditTutorProfile() {
    const t = tutorDashData.tutor;
    $('editTutorSubjects').value = (t.subjects || []).join(', ');
    $('editTutorBio').value = t.bio || '';
    $('editTutorLoc').value = t.preferred_location || '';
    $('editTutorTokens').value = t.tokens_per_session || 50;
    $('editTutorExp').value = t.experience || '';
    editTutorSlots = (t.availability || []).map((s) => ({ day_of_week: s.day_of_week, time_slot: s.time_slot }));
    renderEditTutorSlots();
}

function addEditTutorSlot() {
    const day = $('editSlotDay').value;
    const time = $('editSlotTime').value.trim();
    if (!time) return;
    if (!editTutorSlots.some((s) => s.day_of_week === day && s.time_slot === time)) {
        editTutorSlots.push({ day_of_week: day, time_slot: time });
        $('editSlotTime').value = '';
        renderEditTutorSlots();
    }
}

function removeEditTutorSlot(idx) {
    editTutorSlots.splice(idx, 1);
    renderEditTutorSlots();
}

function renderEditTutorSlots() {
    $('editSlotsList').innerHTML = editTutorSlots.map((s, i) => `
        <span class="slot-chip">${esc(s.day_of_week)} • ${esc(s.time_slot)}
            <button type="button" onclick="removeEditTutorSlot(${i})">×</button>
        </span>
    `).join('');
}

async function saveTutorProfile() {
    $('editTutorErr').textContent = '';
    try {
        await api('/api/tutor/profile', 'PUT', {
            subjects: $('editTutorSubjects').value,
            bio: $('editTutorBio').value.trim(),
            preferred_location: $('editTutorLoc').value.trim(),
            tokens_per_session: Number($('editTutorTokens').value),
            experience: $('editTutorExp').value.trim(),
            availability: editTutorSlots
        });
        alert('Tutor profile updated!');
        loadTutorDashboard();
    } catch (e) {
        $('editTutorErr').textContent = e.message;
    }
}

function renderTutorEarnings() {
    const list = $('tdEarningsList');
    const txs = tutorDashData.recentTransactions || [];
    if (!txs.length) {
        list.innerHTML = '<div class="empty-state">No tutoring token transactions yet.</div>';
        return;
    }
    list.innerHTML = txs.map((tx) => `
        <div class="list-item tx-row">
            <div>
                <strong>${esc(tx.description)}</strong>
                <div class="hint-text">${new Date(tx.created_at).toLocaleString()}</div>
            </div>
            <span class="tx-amt ${tx.type === 'credit' ? 'credit' : 'debit'}">
                ${tx.type === 'credit' ? '+' : '-'}${tx.amount} Tokens
            </span>
        </div>
    `).join('');
}
