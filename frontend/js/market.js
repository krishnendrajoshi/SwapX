(function () {
  const {
    api,
    setToken,
    escapeHtml,
    formatInr,
    formatDate,
    showToast,
    downloadAuthenticatedFile,
    skeletonCardsHtml,
    skeletonListHtml,
    statusBadge
  } = window.SwapX;

  let currentUser = null;
  let currentCategory = 'All';
  let currentProduct = null;
  let currentOrderTab = 'purchases';
  let activeCheckoutOfferId = null;
  let selectedPayMethod = 'TOKENS';
  let checkoutIdempotencyKey = null;
  let pendingConflictProductId = null;
  let jpvmConfig = { tokensPerInr: 1, minPurchaseInr: 10, maxPurchaseInr: 50000, gatewayConfigured: false, demoModeEnabled: false };

  const VIEW_IDS = [
    'marketView',
    'detailsView',
    'offersView',
    'cartView',
    'paymentView',
    'ordersView',
    'walletView',
    'sellerView',
    'tutorsView',
    'tutorDetailView',
    'tutorDashboardView',
    'profileView',
    'supportView'
  ];

  function showView(viewKey) {
    const targetId = viewKey.endsWith('View') ? viewKey : `${viewKey}View`;
    VIEW_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('active', id === targetId);
    });
    document.querySelectorAll('#navLinks .nav-tab').forEach((btn) => {
      btn.classList.toggle('active', `${btn.dataset.nav}View` === targetId);
    });
    document.getElementById('navLinks').classList.remove('mobile-open');

    if (targetId === 'marketView') loadProducts();
    else if (targetId === 'offersView') loadBuyerOffers();
    else if (targetId === 'cartView') loadCart();
    else if (targetId === 'ordersView') loadOrders();
    else if (targetId === 'walletView') loadWallet();
    else if (targetId === 'sellerView') loadSellerHub();
    else if (targetId === 'tutorsView') loadTutors();
    else if (targetId === 'tutorDashboardView') loadTutorDashboard();
    else if (targetId === 'profileView') loadProfile();
    else if (targetId === 'supportView') loadSupport();
  }

  async function init() {
    if (!window.SwapX.getToken()) {
      window.location.href = 'login.html';
      return;
    }
    try {
      const me = await api('/api/me');
      currentUser = me.user;
      if (currentUser.isAdmin && !currentUser.isBuyer && !currentUser.isSeller && !currentUser.isTutor) {
        window.location.href = 'admin.html';
        return;
      }
      updateNavIdentity();
      await Promise.all([refreshNavWallet(), refreshNavCart()]);
      loadProducts();
    } catch (err) {
      showToast(err.message || 'Session expired', 'error');
      setToken(null);
      window.location.href = 'login.html';
    }
  }

  function updateNavIdentity() {
    const profileBtn = document.getElementById('navProfileBtn');
    if (currentUser?.profileImage) {
      profileBtn.innerHTML = `<img src="${escapeHtml(currentUser.profileImage)}" alt="Profile" class="avatar-sm">`;
      profileBtn.style.padding = '0';
      profileBtn.style.border = 'none';
    } else {
      profileBtn.innerHTML = '<i class="fa-solid fa-user"></i>';
      profileBtn.style.padding = '';
      profileBtn.style.border = '';
    }
    document.getElementById('navTutorHubBtn').classList.toggle('hidden', !currentUser?.isTutor);
    const goTutorDashBtn = document.getElementById('goTutorDashBtn');
    if (goTutorDashBtn) goTutorDashBtn.classList.toggle('hidden', !currentUser?.isTutor);
    const becomeTutorBtn = document.getElementById('becomeTutorBtn');
    if (becomeTutorBtn) becomeTutorBtn.classList.toggle('hidden', Boolean(currentUser?.isTutor));
  }

  function isProductPurchasable(p) {
    const st = String(p?.product_status || p?.status || '').toUpperCase();
    const stock = Number(p?.stock ?? 0);
    return (st === 'AVAILABLE' || st === 'ACTIVE') && stock > 0;
  }

  async function refreshNavWallet() {
    try {
      const w = await api('/api/wallet/balance');
      const bal = w.wallet?.availableBalance ?? w.data?.availableBalance ?? w.availableBalance ?? 0;
      document.getElementById('navTokenBalance').textContent = `${bal} T`;
    } catch {
      // Ignore silent badge refresh errors
    }
  }

  async function refreshNavCart() {
    try {
      const c = await api('/api/cart');
      const count = Number(c.itemCount ?? (c.items || []).reduce((sum, it) => sum + Number(it.quantity || 1), 0));
      const badge = document.getElementById('cartBadge');
      badge.textContent = count;
      badge.classList.toggle('hidden', count <= 0);
    } catch {
      // Ignore silent badge refresh errors
    }
  }

  // --- 1. MARKETPLACE ---
  async function loadProducts() {
    const grid = document.getElementById('productGrid');
    grid.innerHTML = skeletonCardsHtml(6);
    try {
      const q = document.getElementById('searchInput').value.trim();
      const params = new URLSearchParams();
      if (currentCategory && currentCategory !== 'All') params.set('category', currentCategory);
      if (q) params.set('search', q);
      const res = await api(`/api/products?${params.toString()}`);
      const products = res.products || res.data || [];

      if (!products.length) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><i class="fa-solid fa-box-open"></i><p>No products match your search.</p></div>`;
        return;
      }

      grid.innerHTML = products
        .map((p) => {
          const img = p.image_url ? escapeHtml(p.image_url) : 'favicon.svg';
          return `
            <article class="product-card" data-product-id="${p.product_id}">
              <img class="product-thumb" src="${img}" alt="${escapeHtml(p.title || p.product_name)}" onerror="this.src='favicon.svg'">
              <div class="product-body">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                  <span class="badge badge-primary">${escapeHtml(p.category)}</span>
                  ${statusBadge(p.product_status || p.status)}
                </div>
                <h3 class="product-title">${escapeHtml(p.title || p.product_name)}</h3>
                <div class="product-price">${formatInr(p.price ?? p.listed_price)}</div>
                <div class="product-meta">
                  <span>${escapeHtml(p.seller_name || p.seller_usn)}</span>
                  <span>Stock: ${escapeHtml(p.stock ?? 1)}</span>
                </div>
              </div>
            </article>`;
        })
        .join('');
    } catch (err) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p><button class="btn btn-outline btn-sm" onclick="window.__reloadMarket()">Retry</button></div>`;
    }
  }
  window.__reloadMarket = loadProducts;

  // --- 2. PRODUCT DETAILS & MAKE AN OFFER (NO MESSAGE SELLER) ---
  async function openProductDetails(productId) {
    showView('details');
    const container = document.getElementById('productDetailContainer');
    container.innerHTML = skeletonListHtml(3);

    try {
      const [prodRes, offersRes] = await Promise.all([
        api(`/api/products/${productId}`),
        api('/api/offers/my-offers').catch(() => [])
      ]);
      const p = prodRes.product || prodRes;
      currentProduct = p;

      const isOwn = p.seller_usn === currentUser.usn;
      const myOffer = (Array.isArray(offersRes) ? offersRes : []).find(
        (o) => Number(o.product_id) === Number(p.product_id) && o.buyer_usn === currentUser.usn && ['PENDING', 'CONFIRMED'].includes(o.offer_status)
      );

      let offerBlock = '';
      if (!isOwn) {
        if (myOffer && myOffer.offer_status === 'CONFIRMED') {
          offerBlock = `
            <div class="card" style="margin-top:16px; border-color:var(--success);">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <strong>Offer Accepted at ${formatInr(myOffer.order_value)}</strong>
                ${statusBadge('CONFIRMED')}
              </div>
              <p style="margin:6px 0 12px; color:var(--text-muted); font-size:0.88rem;">
                Original price: ${formatInr(p.listed_price)}. Your agreed price will be used at checkout.
              </p>
              <button type="button" class="btn btn-success btn-block" id="checkoutOfferBtn" data-offer-id="${myOffer.offer_id}">
                Proceed to Checkout (${formatInr(myOffer.order_value)})
              </button>
            </div>`;
        } else if (myOffer && myOffer.offer_status === 'PENDING') {
          offerBlock = `
            <div class="card" style="margin-top:16px;">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <strong>Your Offer: ${formatInr(myOffer.order_value)}</strong>
                ${statusBadge('PENDING')}
              </div>
              <p style="margin:6px 0 0; color:var(--text-muted); font-size:0.86rem;">Waiting for seller to accept or reject.</p>
            </div>`;
        } else if (isProductPurchasable(p)) {
          offerBlock = `
            <div class="card" style="margin-top:16px;">
              <h4 style="margin:0 0 8px;">Make an Offer</h4>
              <p style="margin:0 0 10px; font-size:0.85rem; color:var(--text-muted);">Propose a fair price to the seller.</p>
              <form id="makeOfferForm" style="display:flex; gap:8px;">
                <input id="offerPriceInput" type="number" class="form-control" min="1" step="1" placeholder="Enter your offer (₹)" required>
                <button type="submit" class="btn btn-outline" id="submitOfferBtn">Submit Offer</button>
              </form>
            </div>`;
        }
      }

      container.innerHTML = `
        <div class="split-2">
          <div class="card" style="padding:12px;">
            <img src="${p.image_url ? escapeHtml(p.image_url) : 'favicon.svg'}" alt="${escapeHtml(p.product_name)}" style="width:100%; max-height:420px; object-fit:contain; border-radius:8px; background:var(--surface-alt);" onerror="this.src='favicon.svg'">
          </div>
          <div>
            <div style="display:flex; gap:8px; align-items:center; margin-bottom:8px;">
              <span class="badge badge-primary">${escapeHtml(p.category)}</span>
              ${statusBadge(p.product_status || p.status)}
            </div>
            <h1 class="page-title">${escapeHtml(p.title || p.product_name)}</h1>
            <div style="font-size:1.6rem; font-weight:800; color:var(--primary); margin:8px 0;">
              ${formatInr(p.price ?? p.listed_price)}
            </div>
            <p style="color:var(--text-muted); font-size:0.9rem;">
              Seller: <strong>${escapeHtml(p.seller_name || p.seller_usn)}</strong> · Trust Score: <strong>${escapeHtml(p.seller_trust_score ?? 0)}</strong> · Stock: <strong>${escapeHtml(p.stock ?? 1)}</strong>
            </p>
            <p style="margin:14px 0; white-space:pre-line;">${escapeHtml(p.description || p.product_description || 'No description provided.')}</p>
            ${
              p.notes_pdf_url
                ? `<a class="btn btn-outline btn-sm" href="${escapeHtml(p.notes_pdf_url)}" target="_blank" rel="noopener" style="margin-bottom:14px;"><i class="fa-solid fa-file-pdf"></i> View Attached PDF</a>`
                : ''
            }
            ${
              isOwn
                ? `<div class="badge badge-info" style="padding:8px 12px; text-transform:none;">This is your listing. Manage it in Seller Hub.</div>`
                : `<div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:12px;">
                    <button type="button" class="btn btn-outline" id="addToCartBtn" ${!isProductPurchasable(p) ? 'disabled' : ''}>
                      <i class="fa-solid fa-cart-plus"></i> Add to Cart
                    </button>
                    <button type="button" class="btn btn-primary" id="buyNowBtn" ${!isProductPurchasable(p) ? 'disabled' : ''}>
                      <i class="fa-solid fa-bolt"></i> Buy Now
                    </button>
                   </div>
                   ${!isProductPurchasable(p) ? '<p style="margin:8px 0 0; font-size:0.84rem; color:var(--danger);">This item is currently unavailable or out of stock.</p>' : ''}`
            }
            ${offerBlock}
          </div>
        </div>`;

      const addBtn = document.getElementById('addToCartBtn');
      if (addBtn) addBtn.addEventListener('click', () => addToCart(p.product_id, false));

      const buyBtn = document.getElementById('buyNowBtn');
      if (buyBtn) {
        buyBtn.addEventListener('click', async () => {
          const added = await addToCart(p.product_id, false);
          if (added) openCheckout(null);
        });
      }

      const checkoutOfferBtn = document.getElementById('checkoutOfferBtn');
      if (checkoutOfferBtn) {
        checkoutOfferBtn.addEventListener('click', () => openCheckout(Number(checkoutOfferBtn.dataset.offerId)));
      }

      const makeOfferForm = document.getElementById('makeOfferForm');
      if (makeOfferForm) {
        makeOfferForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = document.getElementById('submitOfferBtn');
          btn.disabled = true;
          try {
            const offered_price = Number(document.getElementById('offerPriceInput').value);
            await api('/api/offers', 'POST', { product_id: p.product_id, offered_price });
            showToast('Offer submitted to seller!', 'success');
            await openProductDetails(p.product_id);
          } catch (err) {
            showToast(err.message || 'Failed to submit offer', 'error');
          } finally {
            btn.disabled = false;
          }
        });
      }
    } catch (err) {
      container.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  // --- 3. BUYER OFFERS ---
  async function loadBuyerOffers() {
    const list = document.getElementById('buyerOffersList');
    list.innerHTML = skeletonListHtml(4);
    try {
      const offers = await api('/api/offers/my-offers');
      const myBuyerOffers = (Array.isArray(offers) ? offers : []).filter((o) => o.user_role === 'BUYER');
      if (!myBuyerOffers.length) {
        list.innerHTML = '<div class="empty-state"><i class="fa-solid fa-handshake"></i><p>You have not submitted any price offers yet.</p></div>';
        return;
      }
      list.innerHTML = myBuyerOffers
        .map((o) => {
          const img = o.image_url ? escapeHtml(o.image_url) : 'favicon.svg';
          return `
            <div class="list-item">
              <div style="display:flex; align-items:center; gap:12px;">
                <img src="${img}" alt="" class="table-thumb" onerror="this.src='favicon.svg'">
                <div>
                  <div style="font-weight:700;">${escapeHtml(o.product_name)}</div>
                  <div style="font-size:0.85rem; color:var(--text-muted);">
                    Listed: ${formatInr(o.listed_price)} · Your Offer: <strong>${formatInr(o.order_value)}</strong> · Seller: ${escapeHtml(o.seller_name)}
                  </div>
                  <div style="font-size:0.82rem; color:var(--text-muted);">${escapeHtml(o.summary_message || '')}</div>
                </div>
              </div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                ${statusBadge(o.offer_status)}
                ${
                  o.offer_status === 'CONFIRMED'
                    ? `<button type="button" class="btn btn-success btn-sm" onclick="window.__checkoutOffer(${o.offer_id})">Checkout (${formatInr(o.order_value)})</button>`
                    : ''
                }
                ${
                  o.offer_status === 'PENDING'
                    ? `<button type="button" class="btn btn-outline btn-sm" onclick="window.__cancelBuyerOffer(${o.offer_id})">Cancel</button>`
                    : ''
                }
              </div>
            </div>`;
        })
        .join('');
    } catch (err) {
      list.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }
  window.__checkoutOffer = (offerId) => openCheckout(offerId);
  window.__cancelBuyerOffer = async (offerId) => {
    try {
      await api(`/api/offers/${offerId}/reject`, 'PATCH');
      showToast('Offer cancelled.', 'info');
      loadBuyerOffers();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // --- 4. CART ---
  async function addToCart(productId, clearExisting = false) {
    try {
      await api('/api/cart/items', 'POST', { productId, quantity: 1, clearExisting });
      showToast('Added to cart', 'success');
      await refreshNavCart();
      return true;
    } catch (err) {
      if (err.code === 'DIFFERENT_SELLER' || err.status === 409) {
        if (err.data?.code === 'DIFFERENT_SELLER') {
          pendingConflictProductId = productId;
          document.getElementById('conflictModal').classList.add('open');
          return false;
        }
      }
      showToast(err.message || 'Could not add to cart', 'error');
      return false;
    }
  }

  async function loadCart() {
    const el = document.getElementById('cartContent');
    el.innerHTML = skeletonListHtml(3);
    try {
      const cart = await api('/api/cart');
      if (!cart.items || !cart.items.length) {
        el.innerHTML = '<div class="empty-state"><i class="fa-solid fa-cart-shopping"></i><p>Your cart is empty.</p></div>';
        return;
      }
      el.innerHTML = `
        <div class="split-sidebar">
          <div class="list-stack">
            ${cart.items
              .map((it) => {
                const qty = Number(it.quantity);
                const stock = Number(it.stock || 0);
                const disableMinus = qty <= 1 ? 'disabled' : '';
                const disablePlus = stock > 0 && qty >= stock ? 'disabled' : '';
                return `
              <div class="list-item">
                <div style="display:flex; align-items:center; gap:12px;">
                  <img src="${it.imageUrl ? escapeHtml(it.imageUrl) : 'favicon.svg'}" class="table-thumb" alt="${escapeHtml(it.title)}" onerror="this.src='favicon.svg'">
                  <div>
                    <div style="font-weight:700;">${escapeHtml(it.title)}</div>
                    <div style="font-size:0.85rem; color:var(--text-muted);">${formatInr(it.price)} each · Subtotal: <strong>${formatInr(it.subtotal)}</strong></div>
                  </div>
                </div>
                <div style="display:flex; align-items:center; gap:8px;">
                  <button type="button" class="btn btn-outline btn-sm" aria-label="Decrease quantity" ${disableMinus} onclick="window.__updateCartQty(${it.productId}, ${qty - 1})">-</button>
                  <strong>${qty}</strong>
                  <button type="button" class="btn btn-outline btn-sm" aria-label="Increase quantity" ${disablePlus} onclick="window.__updateCartQty(${it.productId}, ${qty + 1})">+</button>
                  <button type="button" class="btn btn-ghost btn-sm" aria-label="Remove item" onclick="window.__removeCartItem(${it.productId})"><i class="fa-solid fa-trash"></i></button>
                </div>
              </div>`;
              })
              .join('')}
          </div>
          <div class="card">
            <h3 style="margin:0 0 10px;">Order Summary</h3>
            <p style="margin:0 0 6px; color:var(--text-muted); font-size:0.9rem;">Seller: <strong>${escapeHtml(cart.sellerName)}</strong></p>
            <p style="margin:0 0 6px; color:var(--text-muted); font-size:0.9rem;">Total Quantity: <strong>${escapeHtml(cart.itemCount)}</strong></p>
            <p style="margin:0 0 16px; font-size:1.35rem; font-weight:800;">Total: ${formatInr(cart.totalAmount)}</p>
            <button class="btn btn-primary btn-block" id="proceedCheckoutBtn">Proceed to Checkout</button>
          </div>
        </div>`;
      document.getElementById('proceedCheckoutBtn').addEventListener('click', () => openCheckout(null));
    } catch (err) {
      el.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }
  window.__updateCartQty = async (productId, quantity) => {
    try {
      await api(`/api/cart/items/${productId}`, 'PATCH', { quantity });
      await Promise.all([loadCart(), refreshNavCart()]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  window.__removeCartItem = async (productId) => {
    try {
      await api(`/api/cart/items/${productId}`, 'DELETE');
      await Promise.all([loadCart(), refreshNavCart()]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // --- 5. CHECKOUT (CART OR ACCEPTED OFFER) ---
  async function openCheckout(offerId = null) {
    activeCheckoutOfferId = offerId;
    checkoutIdempotencyKey = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    showView('payment');
    const el = document.getElementById('checkoutContent');
    el.innerHTML = skeletonListHtml(3);

    try {
      const endpoint = offerId ? `/api/checkout/offer/${offerId}` : '/api/checkout';
      const data = await api(endpoint);
      selectedPayMethod = 'TOKENS';

      const insufficientTokens = Number(data.tokenBalance) < Number(data.tokenCost);

      el.innerHTML = `
        <div class="split-sidebar">
          <div class="card">
            <h2 class="page-title" style="font-size:1.3rem; margin-bottom:4px;">
              ${offerId ? 'Accepted Offer Checkout' : 'Checkout'}
            </h2>
            <p class="page-subtitle" style="margin-bottom:16px;">Seller: <strong>${escapeHtml(data.sellerName)}</strong></p>

            <div class="payment-methods" id="payMethodGroup">
              <button type="button" class="method-card active" data-method="TOKENS"><i class="fa-solid fa-coins"></i><br>SwapX Tokens (JPVM)</button>
              <button type="button" class="method-card" data-method="UPI"><i class="fa-solid fa-qrcode"></i><br>Direct UPI</button>
              <button type="button" class="method-card" data-method="COD"><i class="fa-solid fa-hand-holding-dollar"></i><br>Cash on Delivery</button>
            </div>

            <div id="payPanelTokens">
              <p style="margin:0 0 8px;">Your Token Balance: <strong>${escapeHtml(data.tokenBalance)} T</strong> · Required: <strong>${escapeHtml(data.tokenCost)} T</strong> (1 Token = ₹1)</p>
              ${
                insufficientTokens
                  ? `<div class="badge badge-danger" style="padding:8px 10px; text-transform:none; margin-bottom:10px;">Insufficient tokens. Please buy tokens in your wallet or pick UPI/COD.</div>
                     <button type="button" class="btn btn-outline btn-sm" id="goBuyTokensFromCheckout">Buy SwapX Tokens</button>`
                  : `<p style="color:var(--text-muted); font-size:0.88rem; margin:0;">Processed via JPVM token transfer.</p>`
              }
            </div>

            <div id="payPanelUpi" class="hidden">
              ${
                data.sellerUpiId
                  ? `<p style="margin:0 0 10px;">Pay <strong>${formatInr(data.totalAmount)}</strong> to UPI ID: <strong>${escapeHtml(data.sellerUpiId)}</strong></p>
                     ${data.qrDataUrl ? `<img src="${data.qrDataUrl}" alt="UPI QR" style="width:180px; height:180px; border:1px solid var(--border); border-radius:8px; margin-bottom:12px;">` : ''}
                     <div class="form-group">
                       <label class="form-label" for="checkoutUpiRef">UTR / Transaction Reference (optional now, can submit after paying)</label>
                       <input id="checkoutUpiRef" class="form-control" type="text" placeholder="e.g. 412345678901">
                     </div>`
                  : `<div class="badge badge-danger" style="padding:8px 10px; text-transform:none;">Seller has not configured a UPI ID.</div>`
              }
            </div>

            <div id="payPanelCod" class="hidden">
              <p style="margin:0; color:var(--text-muted);">Pay <strong>${formatInr(data.totalAmount)}</strong> in cash during campus handover. Both buyer and seller confirm handover to complete the order.</p>
            </div>

            <button type="button" class="btn btn-primary btn-block" id="confirmPlaceOrderBtn" style="margin-top:18px;">
              Confirm &amp; Place Order (${formatInr(data.totalAmount)})
            </button>
          </div>

          <div class="card">
            <h3 style="margin:0 0 12px;">Items</h3>
            <div class="list-stack" style="margin-bottom:14px;">
              ${data.items
                .map(
                  (it) => `
                <div style="display:flex; justify-content:space-between; gap:10px; font-size:0.9rem;">
                  <span>${escapeHtml(it.title)} × ${it.quantity}</span>
                  <span>
                    ${
                      it.originalPrice && Number(it.originalPrice) !== Number(it.price)
                        ? `<s style="color:var(--text-muted); font-size:0.82rem;">${formatInr(it.originalPrice)}</s> `
                        : ''
                    }
                    <strong>${formatInr(it.subtotal)}</strong>
                  </span>
                </div>`
                )
                .join('')}
            </div>
            <div style="border-top:1px solid var(--border); padding-top:10px; display:flex; justify-content:space-between; font-size:1.15rem; font-weight:800;">
              <span>Total</span>
              <span>${formatInr(data.totalAmount)}</span>
            </div>
          </div>
        </div>`;

      const goBuyBtn = document.getElementById('goBuyTokensFromCheckout');
      if (goBuyBtn) goBuyBtn.addEventListener('click', () => showView('wallet'));

      document.getElementById('payMethodGroup').addEventListener('click', (e) => {
        const card = e.target.closest('.method-card');
        if (!card) return;
        selectedPayMethod = card.dataset.method;
        document.querySelectorAll('#payMethodGroup .method-card').forEach((c) => c.classList.toggle('active', c === card));
        document.getElementById('payPanelTokens').classList.toggle('hidden', selectedPayMethod !== 'TOKENS');
        document.getElementById('payPanelUpi').classList.toggle('hidden', selectedPayMethod !== 'UPI');
        document.getElementById('payPanelCod').classList.toggle('hidden', selectedPayMethod !== 'COD');
      });

      document.getElementById('confirmPlaceOrderBtn').addEventListener('click', async () => {
        const btn = document.getElementById('confirmPlaceOrderBtn');
        btn.disabled = true;
        btn.textContent = 'Processing...';
        try {
          const upiRefEl = document.getElementById('checkoutUpiRef');
          const payload = {
            paymentMethod: selectedPayMethod,
            upiRef: upiRefEl ? upiRefEl.value.trim() : undefined,
            idempotencyKey: checkoutIdempotencyKey,
            offerId: activeCheckoutOfferId || undefined
          };
          const res = await api('/api/checkout/place-order', 'POST', payload);
          showToast(`Order #${res.orderId} placed!`, 'success');
          await Promise.all([refreshNavWallet(), refreshNavCart()]);
          showView('orders');
        } catch (err) {
          showToast(err.message || 'Order failed', 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = `Confirm & Place Order (${formatInr(data.totalAmount)})`;
        }
      });
    } catch (err) {
      el.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  // --- 6. MY MARKETPLACE ORDERS ---
  async function loadOrders() {
    const container = document.getElementById('ordersTableContainer');
    container.innerHTML = skeletonListHtml(4);
    try {
      const isSales = currentOrderTab === 'sales';
      if (isSales && !currentUser.isSeller) {
        container.innerHTML = '<div class="empty-state"><p>Activate Seller Hub to view your sales.</p></div>';
        return;
      }
      const res = await api(isSales ? '/api/seller/orders' : '/api/orders');
      const orders = res.orders || [];

      if (!orders.length) {
        container.innerHTML = `<div class="empty-state"><i class="fa-solid fa-receipt"></i><p>No ${isSales ? 'sales' : 'purchases'} yet.</p></div>`;
        return;
      }

      container.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Order ID</th>
                <th>Product</th>
                <th>${isSales ? 'Buyer' : 'Seller'}</th>
                <th>Agreed Price</th>
                <th>Date</th>
                <th>Payment</th>
                <th>Order Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${orders
                .map((o) => {
                  const firstItem = (o.items && o.items[0]) || {};
                  const itemTitle = o.items && o.items.length > 1
                    ? `${firstItem.title || 'Item'} (+${o.items.length - 1} more)`
                    : (firstItem.title || 'Order Item');
                  const thumb = firstItem.image_url ? escapeHtml(firstItem.image_url) : 'favicon.svg';
                  const counterparty = isSales ? (o.buyer_name || o.buyer_usn) : (o.seller_name || o.seller_usn);

                  let actions = '';
                  let statusNote = '';
                  const terminal = ['COMPLETED', 'CANCELLED', 'REFUNDED', 'DISPUTED'].includes(o.order_status);
                  if (isSales) {
                    if (o.payment_method === 'TOKENS') {
                      if (!terminal) {
                        statusNote = `<div style="font-size:0.78rem; color:var(--warning); margin-top:4px;">Awaiting buyer receipt (${escapeHtml(o.total_amount)} T pending settlement)</div>`;
                      } else if (o.order_status === 'COMPLETED') {
                        statusNote = `<div style="font-size:0.78rem; color:var(--success); margin-top:4px;">Settled (+${escapeHtml(o.total_amount)} T credited)</div>`;
                      }
                    } else {
                      if (o.payment_method === 'UPI' && ['PENDING', 'VERIFICATION_PENDING'].includes(o.payment_status)) {
                        actions += `<button class="btn btn-primary btn-sm" onclick="window.__sellerVerifyUpi(${o.order_id})">Verify UPI</button> `;
                      }
                      if (!terminal && !o.seller_handover_confirmed && (o.payment_status === 'VERIFIED' || o.payment_method === 'COD')) {
                        actions += `<button class="btn btn-success btn-sm" onclick="window.__confirmHandover(${o.order_id})">Confirm Handover</button>`;
                      }
                    }
                  } else {
                    if (o.payment_method === 'TOKENS') {
                      if (!terminal) {
                        statusNote = '<div style="font-size:0.78rem; color:var(--info); margin-top:4px;">Payment completed · Awaiting receipt confirmation</div>';
                        actions += `<button class="btn btn-success btn-sm" onclick="window.__markOrderReceived(${o.order_id})">Mark as Received</button> `;
                        if (['HANDOVER_PENDING', 'PAYMENT_PENDING', 'CREATED'].includes(o.order_status)) {
                          actions += `<button class="btn btn-outline btn-sm" onclick="window.__cancelOrder(${o.order_id})">Cancel</button>`;
                        }
                      } else if (o.order_status === 'COMPLETED') {
                        statusNote = '<div style="font-size:0.78rem; color:var(--success); margin-top:4px;">Receipt confirmed · Order completed</div>';
                      }
                    } else {
                      if (!terminal && !o.buyer_handover_confirmed && (o.payment_status === 'VERIFIED' || o.payment_method === 'COD')) {
                        actions += `<button class="btn btn-success btn-sm" onclick="window.__confirmHandover(${o.order_id})">Confirm Handover</button>`;
                      }
                    }
                  }
                  if (!actions) actions = '<span style="color:var(--text-muted); font-size:0.8rem;">No action</span>';

                  return `
                    <tr>
                      <td><strong>#${o.order_id}</strong></td>
                      <td>
                        <div style="display:flex; align-items:center; gap:10px;">
                          <img src="${thumb}" class="table-thumb" alt="" onerror="this.src='favicon.svg'">
                          <span>${escapeHtml(itemTitle)}</span>
                        </div>
                      </td>
                      <td>${escapeHtml(counterparty)}</td>
                      <td><strong>${formatInr(o.total_amount)}</strong></td>
                      <td>${formatDate(o.created_at)}</td>
                      <td>
                        <div><span class="badge badge-neutral">${escapeHtml(o.payment_method)}</span></div>
                        <div style="margin-top:4px;">${statusBadge(o.payment_status)}</div>
                      </td>
                      <td>${statusBadge(o.order_status)}${statusNote}</td>
                      <td>${actions}</td>
                    </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`;
    } catch (err) {
      container.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }
  window.__markOrderReceived = async (orderId) => {
    try {
      await api(`/api/orders/${orderId}/mark-received`, 'POST');
      showToast(`Order #${orderId} marked as received! Tokens released to seller.`, 'success');
      await Promise.all([loadOrders(), refreshNavWallet()]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  window.__cancelOrder = async (orderId) => {
    try {
      await api(`/api/orders/${orderId}/cancel`, 'POST');
      showToast(`Order #${orderId} cancelled and refunded.`, 'info');
      await Promise.all([loadOrders(), refreshNavWallet()]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  window.__confirmHandover = async (orderId) => {
    try {
      await api(`/api/orders/${orderId}/confirm-handover`, 'POST');
      showToast(`Handover confirmed for Order #${orderId}`, 'success');
      loadOrders();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  window.__sellerVerifyUpi = async (orderId) => {
    try {
      await api(`/api/seller/orders/${orderId}/verify-payment`, 'POST');
      showToast(`UPI payment verified for Order #${orderId}`, 'success');
      loadOrders();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // --- 7. TOKEN WALLET & BUY TOKENS ---
  async function loadWallet() {
    document.getElementById('tokenPurchasesContainer').innerHTML = skeletonListHtml(3);
    document.getElementById('walletTxContainer').innerHTML = skeletonListHtml(3);
    try {
      const [walletRes, cfgRes, histRes] = await Promise.all([
        api('/api/wallet'),
        api('/api/jpvm/config'),
        api('/api/jpvm/history')
      ]);
      const w = walletRes.wallet || walletRes;
      jpvmConfig = cfgRes.data || jpvmConfig;

      document.getElementById('wAvailable').textContent = `${w.availableBalance ?? 0} T`;
      document.getElementById('wLocked').textContent = `${w.lockedBalance ?? 0} T`;
      document.getElementById('wReceived').textContent = `${w.totalReceived ?? 0} T`;
      document.getElementById('wSpent').textContent = `${w.totalSpent ?? 0} T`;

      document.getElementById('buyTokensRateInfo').textContent =
        `Rate: ₹1 = ${jpvmConfig.tokensPerInr} SwapX Token(s) · Min: ₹${jpvmConfig.minPurchaseInr} · Max: ₹${jpvmConfig.maxPurchaseInr}`;

      const amtInput = document.getElementById('buyAmountInr');
      amtInput.min = jpvmConfig.minPurchaseInr;
      amtInput.max = jpvmConfig.maxPurchaseInr;

      const demoNotice = document.getElementById('demoModeNotice');
      const banner = document.getElementById('gatewayConfigBanner');
      const buyBtn = document.getElementById('buyTokensBtn');

      if (jpvmConfig.demoModeEnabled) {
        demoNotice.classList.remove('hidden');
        banner.classList.add('hidden');
        buyBtn.textContent = 'Complete Demo Purchase';
      } else {
        demoNotice.classList.add('hidden');
        buyBtn.textContent = 'Initiate Token Purchase';
        if (!jpvmConfig.gatewayConfigured) {
          banner.textContent = 'Gateway credentials are not configured on the server. Purchase requests will be created as CREATED until live gateway verification is configured.';
          banner.classList.remove('hidden');
        } else {
          banner.classList.add('hidden');
        }
      }

      const purchases = Array.isArray(histRes.data) ? histRes.data : (histRes.data?.purchases || []);
      document.getElementById('tokenPurchasesContainer').innerHTML = purchases.length
        ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>ID</th><th>Payment Type</th><th>INR Paid</th><th>Tokens</th><th>Rate</th><th>Reference</th><th>Status</th><th>Date &amp; Time</th></tr></thead><tbody>
            ${purchases
              .map((p) => {
                const isDemo = p.payment_type === 'DEMO PURCHASE' || String(p.gateway_order_id || '').startsWith('DEMO_');
                const paymentTypeBadge = isDemo
                  ? '<span class="badge badge-info">DEMO PURCHASE</span>'
                  : '<span class="badge badge-neutral">GATEWAY</span>';
                const dt = p.created_at ? new Date(p.created_at).toLocaleString('en-IN') : '—';
                return `<tr>
                  <td>#${p.purchase_id}</td>
                  <td>${paymentTypeBadge}</td>
                  <td>${formatInr(p.money_amount)}</td>
                  <td><strong>${p.token_amount} T</strong></td>
                  <td>1:${p.conversion_rate}</td>
                  <td><small>${escapeHtml(p.gateway_order_id)}</small></td>
                  <td>${statusBadge(p.payment_status)}</td>
                  <td>${escapeHtml(dt)}</td>
                </tr>`;
              })
              .join('')}
          </tbody></table></div>`
        : '<div class="empty-state">No token purchases yet.</div>';

      const txs = walletRes.transactions || [];
      document.getElementById('walletTxContainer').innerHTML = txs.length
        ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>ID</th><th>Type</th><th>From</th><th>To</th><th>Tokens</th><th>Status</th><th>Notes</th><th>Date</th></tr></thead><tbody>
            ${txs
              .map(
                (t) => `<tr>
                  <td>#${t.transaction_id}</td>
                  <td>${escapeHtml(t.transaction_type)}</td>
                  <td>${escapeHtml(t.sender_usn || 'SYSTEM')}</td>
                  <td>${escapeHtml(t.receiver_usn || 'SYSTEM')}</td>
                  <td><strong>${t.token_amount} T</strong></td>
                  <td>${statusBadge(t.transaction_status)}</td>
                  <td><small>${escapeHtml(t.notes || '—')}</small></td>
                  <td>${formatDate(t.created_at)}</td>
                </tr>`
              )
              .join('')}
          </tbody></table></div>`
        : '<div class="empty-state">No JPVM transactions yet.</div>';
    } catch (err) {
      showToast(err.message || 'Failed to load wallet', 'error');
    }
  }

  // --- 8. SELLER HUB (LISTINGS + EDIT LISTING + INCOMING OFFERS) ---
  async function loadSellerHub() {
    const el = document.getElementById('sellerHubContent');
    if (!currentUser.isSeller) {
      el.innerHTML = `
        <div class="empty-state">
          <i class="fa-solid fa-store"></i>
          <h3>Become a Campus Seller</h3>
          <p>Add your UPI ID to start listing items and reviewing buyer offers.</p>
          <a href="signup.html?role=seller" class="btn btn-primary">Activate Seller Profile</a>
        </div>`;
      return;
    }

    el.innerHTML = skeletonListHtml(4);
    try {
      const [prodRes, offersRes] = await Promise.all([
        api('/api/seller/products'),
        api('/api/offers/my-offers')
      ]);
      const products = prodRes.products || [];
      const incomingOffers = (Array.isArray(offersRes) ? offersRes : []).filter((o) => o.user_role === 'SELLER');

      el.innerHTML = `
        <h3 style="margin:0 0 12px;">Incoming Buyer Offers (${incomingOffers.length})</h3>
        <div class="list-stack" style="margin-bottom:28px;">
          ${
            incomingOffers.length
              ? incomingOffers
                  .map((o) => {
                    const thumb = o.image_url ? escapeHtml(o.image_url) : 'favicon.svg';
                    return `
                      <div class="list-item">
                        <div style="display:flex; align-items:center; gap:12px;">
                          <img src="${thumb}" class="table-thumb" alt="" onerror="this.src='favicon.svg'">
                          <div>
                            <div style="font-weight:700;">${escapeHtml(o.product_name)}</div>
                            <div style="font-size:0.85rem; color:var(--text-muted);">
                              Listed: ${formatInr(o.listed_price)} · Proposed: <strong>${formatInr(o.order_value)}</strong>
                            </div>
                            <div style="font-size:0.82rem; color:var(--text-muted);">
                              Buyer: ${escapeHtml(o.buyer_name)} (${escapeHtml(o.buyer_usn)}) · ${formatDate(o.created_at)}
                            </div>
                          </div>
                        </div>
                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                          ${statusBadge(o.offer_status)}
                          ${
                            o.offer_status === 'PENDING'
                              ? `<button class="btn btn-success btn-sm" onclick="window.__sellerOfferAction(${o.offer_id}, 'accept')">Accept</button>
                                 <button class="btn btn-danger btn-sm" onclick="window.__sellerOfferAction(${o.offer_id}, 'reject')">Reject</button>`
                              : ''
                          }
                        </div>
                      </div>`;
                  })
                  .join('')
              : '<div class="empty-state">No incoming offers yet.</div>'
          }
        </div>

        <h3 style="margin:0 0 12px;">My Listings (${products.length})</h3>
        <div class="list-stack">
          ${
            products.length
              ? products
                  .map(
                    (p) => `
                  <div class="list-item">
                    <div style="display:flex; align-items:center; gap:12px;">
                      <img src="${p.image_url ? escapeHtml(p.image_url) : 'favicon.svg'}" class="table-thumb" alt="" onerror="this.src='favicon.svg'">
                      <div>
                        <div style="font-weight:700;">${escapeHtml(p.title || p.product_name)}</div>
                        <div style="font-size:0.85rem; color:var(--text-muted);">
                          ${escapeHtml(p.category)} · <strong>${formatInr(p.price ?? p.listed_price)}</strong> · Stock: ${escapeHtml(p.stock ?? 1)}
                        </div>
                      </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                      ${statusBadge(p.status || p.product_status)}
                      <button class="btn btn-outline btn-sm" onclick="window.__openEditListing(${p.product_id})"><i class="fa-solid fa-pen"></i> Edit</button>
                      <button class="btn btn-danger btn-sm" onclick="window.__deleteListing(${p.product_id})"><i class="fa-solid fa-trash"></i></button>
                    </div>
                  </div>`
                  )
                  .join('')
              : '<div class="empty-state">You have not created any listings yet.</div>'
          }
        </div>`;

      window.__sellerProductsCache = products;
    } catch (err) {
      el.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  window.__sellerOfferAction = async (offerId, action) => {
    try {
      await api(`/api/offers/${offerId}/${action}`, 'PATCH');
      showToast(`Offer ${action}ed!`, action === 'accept' ? 'success' : 'info');
      loadSellerHub();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  window.__openEditListing = (productId) => {
    const p = (window.__sellerProductsCache || []).find((x) => Number(x.product_id) === Number(productId));
    if (!p) return;
    document.getElementById('listingModalTitle').textContent = 'Edit Listing';
    document.getElementById('editProductId').value = p.product_id;
    document.getElementById('lTitle').value = p.title || p.product_name || '';
    document.getElementById('lCategory').value = p.category || 'Other';
    document.getElementById('lPrice').value = p.price ?? p.listed_price ?? 0;
    document.getElementById('lStock').value = p.stock ?? 1;
    document.getElementById('lStatus').value = p.status || p.product_status || 'AVAILABLE';
    document.getElementById('lDesc').value = p.description || p.product_description || '';
    document.getElementById('lImage').value = '';
    document.getElementById('lStatusGroup').classList.remove('hidden');
    document.getElementById('listingModal').classList.add('open');
  };

  window.__deleteListing = async (productId) => {
    try {
      await api(`/api/products/${productId}`, 'DELETE');
      showToast('Listing deleted', 'info');
      loadSellerHub();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // --- 9. TUTORS & PDF NOTES ---
  async function loadTutors() {
    const grid = document.getElementById('tutorsGrid');
    grid.innerHTML = skeletonCardsHtml(4);
    try {
      const q = document.getElementById('tutorSearchInput').value.trim();
      const dept = document.getElementById('tutorDeptFilter').value;
      const params = new URLSearchParams();
      if (q) params.set('search', q);
      if (dept) params.set('dept', dept);
      const res = await api(`/api/tutors?${params.toString()}`);
      const tutors = res.tutors || [];

      if (!tutors.length) {
        grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;"><p>No tutors found.</p></div>';
        return;
      }
      grid.innerHTML = tutors
        .map(
          (t) => `
        <article class="product-card" onclick="window.__openTutorDetail(${t.tutor_id || t.id})">
          <div class="product-body">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <span class="badge badge-primary">${escapeHtml(t.dept)} · Sem ${escapeHtml(t.semester)}</span>
              <span class="badge badge-success">${escapeHtml(t.tokens_per_session)} T/session</span>
            </div>
            <h3 class="product-title" style="margin-top:6px;">${escapeHtml(t.name)}</h3>
            <p style="margin:0; font-size:0.85rem; color:var(--text-muted);">${escapeHtml((t.subjects || []).join(', '))}</p>
            <div class="product-meta">
              <span><i class="fa-solid fa-location-dot"></i> ${escapeHtml(t.preferred_location)}</span>
              <span>Trust: ${escapeHtml(t.trust_score || 0)}</span>
            </div>
          </div>
        </article>`
        )
        .join('');
    } catch (err) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  async function loadAllTutorNotes() {
    const el = document.getElementById('notesBrowseList');
    el.innerHTML = skeletonListHtml(3);
    try {
      const res = await api('/api/tutor/notes');
      const notes = res.notes || [];
      if (!notes.length) {
        el.innerHTML = '<div class="empty-state">No PDF notes published yet.</div>';
        return;
      }
      el.innerHTML = notes
        .map(
          (n) => `
        <div class="list-item">
          <div>
            <div style="font-weight:700;">${escapeHtml(n.title)}</div>
            <div style="font-size:0.85rem; color:var(--text-muted);">${escapeHtml(n.subject)} · By ${escapeHtml(n.tutor_name || n.tutor_usn)}</div>
          </div>
          <button class="btn btn-outline btn-sm" onclick="window.__downloadNote(${n.id || n.note_id}, '${escapeHtml(n.title).replace(/'/g, '')}')">
            <i class="fa-solid fa-download"></i> Download PDF
          </button>
        </div>`
        )
        .join('');
    } catch (err) {
      el.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  window.__downloadNote = async (noteId, title) => {
    try {
      await downloadAuthenticatedFile(`/api/tutor/notes/${noteId}/download`, `${title || 'notes'}.pdf`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  window.__openTutorDetail = async (tutorId) => {
    showView('tutorDetail');
    const el = document.getElementById('tutorDetailContent');
    el.innerHTML = skeletonListHtml(3);
    try {
      const res = await api(`/api/tutors/${tutorId}`);
      const t = res.tutor;
      const subjects = t.subjects || [];
      const weeklyAvail = t.availability || [];
      const today = new Date().toISOString().slice(0, 10);

      const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
      const groupedAvail = new Map();
      for (const s of weeklyAvail) {
        const day = s.day_of_week || 'Other';
        if (!groupedAvail.has(day)) groupedAvail.set(day, []);
        groupedAvail.get(day).push(s.time_slot);
      }
      const sortedDays = Array.from(groupedAvail.keys()).sort((a, b) => {
        const ia = dayOrder.indexOf(a);
        const ib = dayOrder.indexOf(b);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
      const weeklyHtml = sortedDays.length
        ? `<ul style="margin:6px 0 0; padding-left:18px; font-size:0.9rem;">
            ${sortedDays.map((d) => `<li><strong>${escapeHtml(d)}:</strong> ${escapeHtml(groupedAvail.get(d).join(', '))}</li>`).join('')}
           </ul>`
        : '<p style="margin:6px 0 0; color:var(--text-muted); font-size:0.88rem;">No weekly availability configured yet.</p>';

      el.innerHTML = `
        <div class="split-2">
          <div class="card">
            <span class="badge badge-primary">${escapeHtml(t.dept)} · Sem ${escapeHtml(t.semester)}</span>
            <h1 class="page-title" style="margin-top:8px;">${escapeHtml(t.name)}</h1>
            <p style="color:var(--text-muted);">${escapeHtml(t.bio)}</p>
            <p><strong>Location:</strong> ${escapeHtml(t.preferred_location)} · <strong>Fee:</strong> ${escapeHtml(t.tokens_per_session)} Tokens (${escapeHtml(t.session_duration_minutes || 60)} min)</p>
            <p><strong>Subjects:</strong> ${escapeHtml(subjects.join(', '))}</p>
            <div style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border);">
              <strong>Weekly Availability</strong>
              ${weeklyHtml}
            </div>
          </div>
          <div class="card">
            <h3 style="margin:0 0 12px;">Book Session with Tokens</h3>
            <form id="bookTutorForm" class="form-grid">
              <div class="form-group">
                <label class="form-label" for="bookSubject">Subject</label>
                <select id="bookSubject" class="form-control" required>
                  ${subjects.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="bookDate">Session Date</label>
                <input id="bookDate" type="date" class="form-control" min="${today}" value="${today}" required>
              </div>
              <div class="form-group">
                <label class="form-label" for="bookSlot">Available Slot (filtered by weekday)</label>
                <select id="bookSlot" class="form-control" required></select>
                <div id="bookSlotMsg" style="font-size:0.82rem; color:var(--text-muted); margin-top:4px;"></div>
              </div>
              <button type="submit" class="btn btn-primary btn-block" id="bookTutorBtn">Book Session (${escapeHtml(t.tokens_per_session)} T)</button>
            </form>
          </div>
        </div>`;

      async function loadSlotsForDate() {
        const d = document.getElementById('bookDate').value;
        const slotSel = document.getElementById('bookSlot');
        const msgEl = document.getElementById('bookSlotMsg');
        const bookBtn = document.getElementById('bookTutorBtn');
        slotSel.innerHTML = '<option value="">Loading slots...</option>';
        msgEl.textContent = '';
        try {
          const sRes = await api(`/api/tutors/${tutorId}/slots?date=${encodeURIComponent(d)}`);
          const allSlots = sRes.slots || [];
          const openSlots = allSlots.filter((s) => !s.isBooked);
          if (!allSlots.length) {
            slotSel.innerHTML = '<option value="">No slots scheduled for this weekday</option>';
            msgEl.textContent = 'Tutor has no scheduled availability on this weekday. Please pick another date.';
            bookBtn.disabled = true;
            return allSlots;
          }
          slotSel.innerHTML = allSlots
            .map((s) =>
              s.isBooked
                ? `<option value="${s.id}" disabled>${escapeHtml(s.day_of_week)} · ${escapeHtml(s.time_slot)} (Booked)</option>`
                : `<option value="${s.id}">${escapeHtml(s.day_of_week)} · ${escapeHtml(s.time_slot)}</option>`
            )
            .join('');
          if (!openSlots.length) {
            msgEl.textContent = 'All slots on this date are already booked. Please choose another date.';
            bookBtn.disabled = true;
          } else {
            slotSel.value = String(openSlots[0].id);
            bookBtn.disabled = false;
          }
          return allSlots;
        } catch {
          slotSel.innerHTML = '<option value="">Failed to load slots</option>';
          bookBtn.disabled = true;
          return [];
        }
      }
      document.getElementById('bookDate').addEventListener('change', loadSlotsForDate);
      await loadSlotsForDate();

      document.getElementById('bookTutorForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const availabilityId = Number(document.getElementById('bookSlot').value);
        const sessionDate = document.getElementById('bookDate').value;
        if (!availabilityId) return showToast('Select an available slot.', 'warning');
        const btn = document.getElementById('bookTutorBtn');
        btn.disabled = true;
        try {
          // Refresh slot availability before confirming booking to prevent stale selection
          const freshRes = await api(`/api/tutors/${tutorId}/slots?date=${encodeURIComponent(sessionDate)}`);
          const chosen = (freshRes.slots || []).find((s) => Number(s.id) === availabilityId);
          if (!chosen || chosen.isBooked) {
            await loadSlotsForDate();
            showToast('This slot was just booked or is no longer available. Please choose another slot.', 'warning');
            return;
          }

          await api('/api/tutor-bookings', 'POST', {
            tutorId: Number(tutorId),
            availabilityId,
            subject: document.getElementById('bookSubject').value,
            sessionDate,
            idempotencyKey: `tb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
          });
          showToast('Tutor session booked!', 'success');
          await refreshNavWallet();
          showView('profile');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    } catch (err) {
      el.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  };

  function renderAvailabilitySlots(containerEl, slots) {
    if (!slots.length) {
      containerEl.innerHTML = '<div style="font-size:0.84rem; color:var(--text-muted);">No availability slots added yet.</div>';
      return;
    }
    containerEl.innerHTML = slots
      .map(
        (s, idx) => `
      <div class="list-item" style="padding:8px 12px;">
        <span><strong>${escapeHtml(s.day_of_week)}</strong> · ${escapeHtml(s.time_slot)}</span>
        <button type="button" class="btn btn-outline btn-sm" data-remove-slot="${idx}"><i class="fa-solid fa-xmark"></i></button>
      </div>`
      )
      .join('');
  }

  let regAvailabilitySlots = [{ day_of_week: 'Monday', time_slot: '16:00 - 17:00' }];

  async function loadTutorDashboard() {
    const el = document.getElementById('tutorDashContent');
    el.innerHTML = skeletonListHtml(4);
    try {
      const res = await api('/api/tutor/dashboard');
      const tutor = res.tutor || {};
      const bookings = res.bookings || [];
      const notes = res.notes || [];
      const stats = res.stats || {};
      const recentTx = res.recentTransactions || [];
      let dashSlots = (tutor.availability || []).map((s) => ({
        day_of_week: s.day_of_week,
        time_slot: s.time_slot
      }));

      el.innerHTML = `
        <div class="stats-grid">
          <div class="stat-card"><div class="stat-label">Total Sessions</div><div class="stat-value">${stats.totalBookings ?? bookings.length}</div></div>
          <div class="stat-card"><div class="stat-label">Upcoming</div><div class="stat-value">${stats.upcomingSessions ?? 0}</div></div>
          <div class="stat-card"><div class="stat-label">Token Earnings</div><div class="stat-value">${stats.tokenEarnings ?? 0} T</div></div>
          <div class="stat-card"><div class="stat-label">Published Notes</div><div class="stat-value">${stats.totalNotes ?? notes.length}</div></div>
        </div>

        <div class="card" style="margin-bottom:24px;">
          <h3 style="margin:0 0 12px;">My Tutor Profile &amp; Weekly Availability</h3>
          <form id="dashTutorProfileForm" class="form-grid">
            <div class="form-group">
              <label class="form-label" for="dtSubjects">Subjects (comma separated)</label>
              <input id="dtSubjects" class="form-control" type="text" value="${escapeHtml((tutor.subjects || []).join(', '))}" required>
            </div>
            <div class="form-group">
              <label class="form-label" for="dtBio">Bio (min 10 chars)</label>
              <textarea id="dtBio" class="form-control" rows="2" minlength="10" required>${escapeHtml(tutor.bio || '')}</textarea>
            </div>
            <div class="form-row-2">
              <div class="form-group">
                <label class="form-label" for="dtExp">Experience</label>
                <input id="dtExp" class="form-control" type="text" value="${escapeHtml(tutor.experience || '')}">
              </div>
              <div class="form-group">
                <label class="form-label" for="dtLoc">Preferred Location</label>
                <input id="dtLoc" class="form-control" type="text" value="${escapeHtml(tutor.preferred_location || '')}" required>
              </div>
            </div>
            <div class="form-row-2">
              <div class="form-group">
                <label class="form-label" for="dtDuration">Session Duration (minutes)</label>
                <input id="dtDuration" class="form-control" type="number" min="15" max="240" value="${escapeHtml(tutor.session_duration_minutes || 60)}" required>
              </div>
              <div class="form-group">
                <label class="form-label" for="dtTokens">Tokens per Session</label>
                <input id="dtTokens" class="form-control" type="number" min="1" value="${escapeHtml(tutor.tokens_per_session || 20)}" required>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">Weekly Availability Slots</label>
              <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                <select id="dtAvailDay" class="form-control" style="flex:1 1 140px;">
                  ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
                    .map((d) => `<option value="${d}">${d}</option>`)
                    .join('')}
                </select>
                <input id="dtAvailTime" class="form-control" type="text" value="16:00 - 17:00" placeholder="16:00 - 17:00" style="flex:1 1 150px;">
                <button type="button" class="btn btn-outline btn-sm" id="dtAddSlotBtn">+ Add Slot</button>
              </div>
              <div id="dtAvailList" class="list-stack"></div>
            </div>
            <button type="submit" id="saveTutorProfileBtn" class="btn btn-primary" style="width:fit-content;">Save Profile &amp; Availability</button>
          </form>
        </div>

        <h3 style="margin:0 0 10px;">Session Requests</h3>
        <div class="list-stack" style="margin-bottom:24px;">
          ${
            bookings.length
              ? bookings
                  .map(
                    (b) => `
                  <div class="list-item">
                    <div>
                      <strong>${escapeHtml(b.subject)}</strong> · Student: ${escapeHtml(b.student_name || b.student_usn)}
                      <div style="font-size:0.85rem; color:var(--text-muted);">${formatDate(b.session_date)} · ${escapeHtml(b.day_of_week || '')} ${escapeHtml(b.time_slot || '')} · ${escapeHtml(b.tokens_paid)} T</div>
                    </div>
                    <div style="display:flex; gap:8px; align-items:center;">
                      ${statusBadge(b.booking_status)}
                      ${b.booking_status === 'PENDING' ? `<button class="btn btn-success btn-sm" onclick="window.__tutorBookAct(${b.booking_id}, 'accept')">Accept</button><button class="btn btn-danger btn-sm" onclick="window.__tutorBookAct(${b.booking_id}, 'reject')">Reject</button>` : ''}
                      ${b.booking_status === 'ACCEPTED' ? `<button class="btn btn-primary btn-sm" onclick="window.__tutorBookAct(${b.booking_id}, 'complete')">Complete</button>` : ''}
                    </div>
                  </div>`
                  )
                  .join('')
              : '<div class="empty-state">No session requests yet.</div>'
          }
        </div>

        <div class="split-2" style="margin-bottom:24px;">
          <div class="card">
            <h3 style="margin:0 0 10px;">Upload PDF Study Note</h3>
            <form id="uploadNoteForm" class="form-grid">
              <input id="noteTitle" class="form-control" placeholder="Note Title" required>
              <input id="noteSubject" class="form-control" placeholder="Subject" required>
              <input id="notePdfFile" type="file" class="form-control" accept="application/pdf" required>
              <button type="submit" class="btn btn-primary" style="width:fit-content;">Upload Note</button>
            </form>
          </div>

          <div class="card">
            <h3 style="margin:0 0 10px;">My Published Notes (${notes.length})</h3>
            <div class="list-stack">
              ${
                notes.length
                  ? notes
                      .map(
                        (n) => `
                      <div class="list-item" style="padding:10px 12px;">
                        <div>
                          <strong>${escapeHtml(n.title)}</strong>
                          <div style="font-size:0.82rem; color:var(--text-muted);">${escapeHtml(n.subject)}</div>
                        </div>
                        <button class="btn btn-danger btn-sm" onclick="window.__deleteTutorNote(${n.id || n.note_id})"><i class="fa-solid fa-trash"></i></button>
                      </div>`
                      )
                      .join('')
                  : '<div style="font-size:0.86rem; color:var(--text-muted);">No notes uploaded yet.</div>'
              }
            </div>
          </div>
        </div>

        <h3 style="margin:0 0 10px;">Tutor Token Earnings History</h3>
        <div class="list-stack">
          ${
            recentTx.length
              ? recentTx
                  .map(
                    (tx) => `
                  <div class="list-item">
                    <div>
                      <strong>${escapeHtml(tx.description || tx.transaction_type)}</strong>
                      <div style="font-size:0.82rem; color:var(--text-muted);">${formatDate(tx.created_at)}</div>
                    </div>
                    <div style="display:flex; gap:8px; align-items:center;">
                      <strong>+${escapeHtml(tx.amount)} T</strong>
                      ${statusBadge(tx.transaction_status)}
                    </div>
                  </div>`
                  )
                  .join('')
              : '<div class="empty-state">No tutoring token transactions yet.</div>'
          }
        </div>`;

      const dtAvailList = document.getElementById('dtAvailList');
      renderAvailabilitySlots(dtAvailList, dashSlots);

      document.getElementById('dtAddSlotBtn').addEventListener('click', () => {
        const day = document.getElementById('dtAvailDay').value;
        const time = document.getElementById('dtAvailTime').value.trim();
        if (!time) return showToast('Enter a time slot (e.g. 16:00 - 17:00).', 'warning');
        if (dashSlots.some((s) => s.day_of_week === day && s.time_slot === time)) {
          return showToast('This slot is already added.', 'warning');
        }
        dashSlots.push({ day_of_week: day, time_slot: time });
        renderAvailabilitySlots(dtAvailList, dashSlots);
      });

      dtAvailList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove-slot]');
        if (!btn) return;
        const idx = Number(btn.dataset.removeSlot);
        dashSlots.splice(idx, 1);
        renderAvailabilitySlots(dtAvailList, dashSlots);
      });

      document.getElementById('dashTutorProfileForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!dashSlots.length) {
          return showToast('Add at least one weekly availability slot.', 'warning');
        }
        const btn = document.getElementById('saveTutorProfileBtn');
        btn.disabled = true;
        try {
          await api('/api/tutor/profile', 'PUT', {
            subjects: document.getElementById('dtSubjects').value.trim(),
            bio: document.getElementById('dtBio').value.trim(),
            experience: document.getElementById('dtExp').value.trim(),
            preferred_location: document.getElementById('dtLoc').value.trim(),
            session_duration_minutes: Number(document.getElementById('dtDuration').value),
            tokens_per_session: Number(document.getElementById('dtTokens').value),
            availability: dashSlots
          });
          showToast('Tutor profile and weekly availability updated!', 'success');
          loadTutorDashboard();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });

      document.getElementById('uploadNoteForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.append('title', document.getElementById('noteTitle').value.trim());
        fd.append('subject', document.getElementById('noteSubject').value.trim());
        fd.append('pdf', document.getElementById('notePdfFile').files[0]);
        try {
          await api('/api/tutor/notes', 'POST', fd, true);
          showToast('PDF note uploaded!', 'success');
          loadTutorDashboard();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    } catch (err) {
      el.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }
  window.__deleteTutorNote = async (noteId) => {
    try {
      await api(`/api/tutor/notes/${noteId}`, 'DELETE');
      showToast('Note deleted.', 'info');
      loadTutorDashboard();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  window.__tutorBookAct = async (bookingId, action) => {
    try {
      await api(`/api/tutor-bookings/${bookingId}/${action}`, 'POST');
      showToast(`Booking ${action}ed`, 'success');
      loadTutorDashboard();
      refreshNavWallet();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // --- 12. PROFILE & PROFILE PICTURE UPLOAD ---
  async function loadProfile() {
    const el = document.getElementById('profileContent');
    el.innerHTML = skeletonListHtml(3);
    try {
      const [meRes, bookingsRes] = await Promise.all([
        api('/api/me'),
        api('/api/tutor-bookings/my').catch(() => ({ bookings: [] }))
      ]);
      currentUser = meRes.user;
      updateNavIdentity();
      const bookings = bookingsRes.bookings || [];
      const avatarSrc = currentUser.profileImage ? escapeHtml(currentUser.profileImage) : '';

      el.innerHTML = `
        <div class="split-2" style="margin-bottom:24px;">
          <div class="card">
            <div style="display:flex; align-items:center; gap:16px; margin-bottom:16px;">
              <div id="avatarPreviewBox" style="width:78px; height:78px; border-radius:999px; overflow:hidden; background:var(--surface-alt); border:2px solid var(--border); display:grid; place-items:center; flex-shrink:0;">
                ${avatarSrc ? `<img src="${avatarSrc}" alt="Profile" style="width:100%; height:100%; object-fit:cover;">` : '<i class="fa-solid fa-user" style="font-size:2rem; color:var(--text-muted);"></i>'}
              </div>
              <div>
                <h2 style="margin:0;">${escapeHtml(currentUser.name)}</h2>
                <div style="color:var(--text-muted); font-size:0.9rem;">${escapeHtml(currentUser.usn)} · ${escapeHtml(currentUser.email)}</div>
                <div style="margin-top:6px; display:flex; gap:6px; flex-wrap:wrap;">
                  <span class="badge badge-primary">${escapeHtml(currentUser.dept)} Sem ${escapeHtml(currentUser.semester)}</span>
                  <span class="badge badge-success">Trust Score: ${escapeHtml(currentUser.trustScore)}</span>
                </div>
              </div>
            </div>

            <form id="avatarForm" class="form-grid" style="border-top:1px solid var(--border); padding-top:14px;">
              <label class="form-label" for="avatarInput">Profile Picture (JPG, PNG, WebP · max 5 MB)</label>
              <input id="avatarInput" type="file" class="form-control" accept="image/jpeg,image/png,image/webp">
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="submit" class="btn btn-primary btn-sm" id="saveAvatarBtn">Save Picture</button>
                ${currentUser.profileImage ? '<button type="button" class="btn btn-outline btn-sm" id="removeAvatarBtn">Remove Picture</button>' : ''}
              </div>
            </form>
          </div>

          <div class="card">
            <h3 style="margin:0 0 10px;">Account Capabilities &amp; Security</h3>
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px;">
              ${!currentUser.isSeller ? '<a href="signup.html?role=seller" class="btn btn-outline btn-sm">Become a Seller</a>' : '<span class="badge badge-success">Seller Active</span>'}
              ${!currentUser.isTutor ? '<a href="signup.html?role=tutor" class="btn btn-outline btn-sm">Become a Tutor</a>' : '<span class="badge badge-success">Tutor Active</span>'}
            </div>
            <div style="margin-bottom:12px;">
              <button type="button" class="btn btn-outline btn-sm" id="togglePwBtn" aria-expanded="false" aria-controls="pwCollapseSection">
                <i class="fa-solid fa-key"></i> Change Password
              </button>
            </div>
            <div id="pwCollapseSection" class="hidden" style="border-top:1px solid var(--border); padding-top:14px;">
              <form id="userPwForm" class="form-grid">
                <div class="form-group">
                  <label class="form-label" for="uCurPw">Current Password</label>
                  <input id="uCurPw" type="password" class="form-control" required>
                </div>
                <div class="form-group">
                  <label class="form-label" for="uNewPw">New Password (min 8 chars)</label>
                  <input id="uNewPw" type="password" class="form-control" minlength="8" required>
                </div>
                <div id="userPwError" class="badge badge-danger hidden" style="padding:8px 10px; text-transform:none;"></div>
                <button type="submit" class="btn btn-primary btn-sm" style="width:fit-content;">Update Password</button>
              </form>
            </div>
          </div>
        </div>

        <h3 style="margin:0 0 10px;">My Tutoring Bookings</h3>
        <div class="list-stack">
          ${
            bookings.length
              ? bookings
                  .map(
                    (b) => `
                  <div class="list-item">
                    <div>
                      <strong>${escapeHtml(b.subject)}</strong> · Tutor: ${escapeHtml(b.tutor_name || b.tutor_usn)}
                      <div style="font-size:0.85rem; color:var(--text-muted);">${formatDate(b.session_date)} · ${escapeHtml(b.tokens_paid)} T</div>
                    </div>
                    <div style="display:flex; gap:8px; align-items:center;">
                      ${statusBadge(b.booking_status)}
                      ${['PENDING', 'ACCEPTED'].includes(b.booking_status) ? `<button class="btn btn-outline btn-sm" onclick="window.__cancelMyBooking(${b.booking_id})">Cancel</button>` : ''}
                    </div>
                  </div>`
                  )
                  .join('')
              : '<div class="empty-state">No tutoring bookings yet.</div>'
          }
        </div>`;

      const avatarInput = document.getElementById('avatarInput');
      avatarInput.addEventListener('change', () => {
        const file = avatarInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
          document.getElementById('avatarPreviewBox').innerHTML = `<img src="${ev.target.result}" alt="Preview" style="width:100%; height:100%; object-fit:cover;">`;
        };
        reader.readAsDataURL(file);
      });

      document.getElementById('avatarForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const file = avatarInput.files[0];
        if (!file) return showToast('Please select an image file first.', 'warning');
        const btn = document.getElementById('saveAvatarBtn');
        btn.disabled = true;
        try {
          const fd = new FormData();
          fd.append('profileImage', file);
          const res = await api('/api/me/profile-image', 'PUT', fd, true);
          currentUser = res.user;
          updateNavIdentity();
          showToast('Profile picture updated!', 'success');
          loadProfile();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });

      const removeBtn = document.getElementById('removeAvatarBtn');
      if (removeBtn) {
        removeBtn.addEventListener('click', async () => {
          try {
            const res = await api('/api/me/profile-image', 'DELETE');
            currentUser = res.user;
            updateNavIdentity();
            showToast('Profile picture removed.', 'info');
            loadProfile();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }

      const togglePwBtn = document.getElementById('togglePwBtn');
      const pwCollapseSection = document.getElementById('pwCollapseSection');
      const userPwError = document.getElementById('userPwError');

      togglePwBtn.addEventListener('click', () => {
        const isHidden = pwCollapseSection.classList.toggle('hidden');
        togglePwBtn.setAttribute('aria-expanded', String(!isHidden));
        if (!isHidden) {
          userPwError.classList.add('hidden');
          userPwError.textContent = '';
          document.getElementById('uCurPw').focus();
        }
      });

      document.getElementById('userPwForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        userPwError.classList.add('hidden');
        userPwError.textContent = '';
        try {
          const res = await api('/api/me/password', 'PUT', {
            currentPassword: document.getElementById('uCurPw').value,
            newPassword: document.getElementById('uNewPw').value
          });
          showToast(res.message || 'Password updated.', 'success');
          e.target.reset();
          pwCollapseSection.classList.add('hidden');
          togglePwBtn.setAttribute('aria-expanded', 'false');
        } catch (err) {
          const msg = err.message || 'Failed to update password';
          userPwError.textContent = msg;
          userPwError.classList.remove('hidden');
          showToast(msg, 'error');
        }
      });
    } catch (err) {
      el.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }
  window.__cancelMyBooking = async (bookingId) => {
    try {
      await api(`/api/tutor-bookings/${bookingId}/cancel`, 'POST');
      showToast('Booking cancelled and tokens refunded.', 'info');
      loadProfile();
      refreshNavWallet();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // --- 13. SUPPORT & DISPUTES ---
  async function loadSupport() {
    const list = document.getElementById('myDisputesList');
    list.innerHTML = skeletonListHtml(2);
    try {
      const res = await api('/api/disputes');
      const disputes = res.data || [];
      list.innerHTML = disputes.length
        ? disputes
            .map(
              (d) => `
            <div class="list-item">
              <div>
                <strong>Dispute #${d.dispute_id} · JPVM Tx #${d.transaction_id}</strong>
                <div style="font-size:0.86rem; color:var(--text-muted);">${escapeHtml(d.reason)}</div>
              </div>
              ${statusBadge(d.dispute_status)}
            </div>`
            )
            .join('')
        : '<div class="empty-state">No disputes raised.</div>';
    } catch (err) {
      list.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  // --- GLOBAL EVENT LISTENERS ---
  document.addEventListener('click', (e) => {
    const navEl = e.target.closest('[data-nav]');
    if (navEl) {
      showView(navEl.dataset.nav);
      return;
    }
    const card = e.target.closest('.product-card[data-product-id]');
    if (card) {
      openProductDetails(Number(card.dataset.productId));
    }
  });

  document.getElementById('mobileMenuBtn').addEventListener('click', () => {
    document.getElementById('navLinks').classList.toggle('mobile-open');
  });

  document.getElementById('backToMarketBtn').addEventListener('click', () => showView('market'));
  document.getElementById('backFromPayBtn').addEventListener('click', () => showView(activeCheckoutOfferId ? 'offers' : 'cart'));
  document.getElementById('refreshOffersBtn').addEventListener('click', loadBuyerOffers);
  document.getElementById('refreshOrdersBtn').addEventListener('click', loadOrders);
  document.getElementById('refreshWalletBtn').addEventListener('click', loadWallet);

  let searchTimer = null;
  document.getElementById('searchInput').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadProducts, 220);
  });

  document.getElementById('categoryChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    currentCategory = chip.dataset.cat;
    document.querySelectorAll('#categoryChips .chip').forEach((c) => c.classList.toggle('active', c === chip));
    loadProducts();
  });

  document.getElementById('ordersTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    currentOrderTab = btn.dataset.orderTab;
    document.querySelectorAll('#ordersTabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    loadOrders();
  });

  document.getElementById('clearCartBtn').addEventListener('click', async () => {
    try {
      await api('/api/cart', 'DELETE');
      showToast('Cart cleared.', 'info');
      await Promise.all([loadCart(), refreshNavCart()]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('buyAmountInr').addEventListener('input', (e) => {
    const val = Number(e.target.value || 0);
    const tokens = val > 0 ? Math.round(val * (jpvmConfig.tokensPerInr || 1)) : 0;
    document.getElementById('buyTokensPreview').textContent = `${tokens} SwapX Token(s)`;
  });

  let pendingDemoPurchase = null;

  document.getElementById('buyTokensForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('buyTokensBtn');
    const resultBanner = document.getElementById('demoPurchaseResult');
    if (btn.disabled) return;

    const moneyAmount = Number(document.getElementById('buyAmountInr').value);
    const minInr = Number(jpvmConfig.minPurchaseInr || 10);
    const maxInr = Number(jpvmConfig.maxPurchaseInr || 50000);
    if (!Number.isFinite(moneyAmount) || moneyAmount < minInr || moneyAmount > maxInr) {
      showToast(`Amount must be between ₹${minInr} and ₹${maxInr}`, 'error');
      return;
    }

    if (jpvmConfig.demoModeEnabled) {
      const tokens = Math.round(moneyAmount * (jpvmConfig.tokensPerInr || 1));
      if (!pendingDemoPurchase || pendingDemoPurchase.moneyAmount !== moneyAmount) {
        pendingDemoPurchase = {
          moneyAmount,
          tokens,
          idempotencyKey: `pur_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        };
        resultBanner.className = 'badge badge-info';
        resultBanner.textContent = `Confirm Demo Purchase: ${formatInr(moneyAmount)} → ${tokens} SwapX Token(s) (No real money will be charged). Click "Confirm Demo Purchase" to proceed.`;
        resultBanner.classList.remove('hidden');
        btn.textContent = 'Confirm Demo Purchase';
        return;
      }
    }

    btn.disabled = true;
    btn.textContent = 'Processing...';
    resultBanner.classList.add('hidden');

    try {
      if (jpvmConfig.demoModeEnabled) {
        const { idempotencyKey } = pendingDemoPurchase;
        const res = await api('/api/jpvm/demo-purchase', 'POST', { moneyAmount, idempotencyKey });
        const data = res.data || {};
        pendingDemoPurchase = null;
        const msg = `Simulated payment of ${formatInr(data.money_amount ?? moneyAmount)} succeeded — ${data.token_amount} SwapX Token(s) credited to your wallet (DEMO PURCHASE).`;
        resultBanner.className = 'badge badge-success';
        resultBanner.textContent = msg;
        resultBanner.classList.remove('hidden');
        showToast(msg, 'success');
        e.target.reset();
        document.getElementById('buyTokensPreview').textContent = '0 SwapX Tokens';
        await Promise.all([loadWallet(), refreshNavWallet()]);
      } else {
        const idempotencyKey = `pur_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const res = await api('/api/jpvm/purchase', 'POST', { moneyAmount, idempotencyKey });
        const data = res.data || {};
        if (!data.gatewayConfigured) {
          showToast('Purchase request created (CREATED). Live gateway credentials are required to complete payment.', 'warning');
        } else {
          showToast(`Purchase order ${data.gateway_order_id || data.purchase?.gateway_order_id} created! Complete gateway verification.`, 'success');
        }
        e.target.reset();
        document.getElementById('buyTokensPreview').textContent = '0 SwapX Tokens';
        await loadWallet();
      }
    } catch (err) {
      pendingDemoPurchase = null;
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = jpvmConfig.demoModeEnabled ? 'Complete Demo Purchase' : 'Initiate Token Purchase';
    }
  });

  document.getElementById('transferTokensForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('transferTokensBtn');
    btn.disabled = true;
    try {
      await api('/api/jpvm/transfer', 'POST', {
        receiverUsn: document.getElementById('txReceiverUsn').value.trim().toUpperCase(),
        tokenAmount: Number(document.getElementById('txAmount').value),
        notes: document.getElementById('txNotes').value.trim(),
        idempotencyKey: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      });
      showToast('Tokens transferred!', 'success');
      e.target.reset();
      await Promise.all([loadWallet(), refreshNavWallet()]);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Create / Edit Listing Modal
  document.getElementById('openCreateListingBtn').addEventListener('click', () => {
    document.getElementById('listingModalTitle').textContent = 'Create Listing';
    document.getElementById('editProductId').value = '';
    document.getElementById('listingForm').reset();
    document.getElementById('lStock').value = '1';
    document.getElementById('lStatusGroup').classList.add('hidden');
    document.getElementById('listingModal').classList.add('open');
  });
  document.getElementById('closeListingModal').addEventListener('click', () => {
    document.getElementById('listingModal').classList.remove('open');
  });

  document.getElementById('listingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('saveListingBtn');
    btn.disabled = true;
    try {
      const editId = document.getElementById('editProductId').value;
      const fd = new FormData();
      fd.append('title', document.getElementById('lTitle').value.trim());
      fd.append('category', document.getElementById('lCategory').value);
      fd.append('price', document.getElementById('lPrice').value);
      fd.append('stock', document.getElementById('lStock').value);
      fd.append('description', document.getElementById('lDesc').value.trim());
      if (editId) {
        fd.append('product_status', document.getElementById('lStatus').value);
      }
      const imgFile = document.getElementById('lImage').files[0];
      if (imgFile) fd.append('image', imgFile);

      if (editId) {
        await api(`/api/products/${editId}`, 'PUT', fd, true);
        showToast('Listing updated!', 'success');
      } else {
        await api('/api/products', 'POST', fd, true);
        showToast('Listing created!', 'success');
      }
      document.getElementById('listingModal').classList.remove('open');
      loadSellerHub();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Cart Conflict Modal
  document.getElementById('closeConflictModal').addEventListener('click', () => {
    document.getElementById('conflictModal').classList.remove('open');
  });
  document.getElementById('keepCartBtn').addEventListener('click', () => {
    document.getElementById('conflictModal').classList.remove('open');
  });
  document.getElementById('replaceCartBtn').addEventListener('click', async () => {
    document.getElementById('conflictModal').classList.remove('open');
    if (pendingConflictProductId) {
      await addToCart(pendingConflictProductId, true);
      pendingConflictProductId = null;
    }
  });

  // Tutor Subtabs & Filters & Become a Tutor Registration
  const regAvailList = document.getElementById('regAvailList');
  document.getElementById('becomeTutorBtn').addEventListener('click', () => {
    regAvailabilitySlots = [{ day_of_week: 'Monday', time_slot: '16:00 - 17:00' }];
    document.getElementById('tutorRegisterForm').reset();
    document.getElementById('regTutDuration').value = '60';
    document.getElementById('regTutTokens').value = '20';
    document.getElementById('regAvailTime').value = '16:00 - 17:00';
    renderAvailabilitySlots(regAvailList, regAvailabilitySlots);
    document.getElementById('tutorRegisterModal').classList.add('open');
  });
  document.getElementById('closeTutorRegisterModal').addEventListener('click', () => {
    document.getElementById('tutorRegisterModal').classList.remove('open');
  });
  document.getElementById('regAddSlotBtn').addEventListener('click', () => {
    const day = document.getElementById('regAvailDay').value;
    const time = document.getElementById('regAvailTime').value.trim();
    if (!time) return showToast('Enter a time slot (e.g. 16:00 - 17:00).', 'warning');
    if (regAvailabilitySlots.some((s) => s.day_of_week === day && s.time_slot === time)) {
      return showToast('This slot is already added.', 'warning');
    }
    regAvailabilitySlots.push({ day_of_week: day, time_slot: time });
    renderAvailabilitySlots(regAvailList, regAvailabilitySlots);
  });
  regAvailList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-slot]');
    if (!btn) return;
    regAvailabilitySlots.splice(Number(btn.dataset.removeSlot), 1);
    renderAvailabilitySlots(regAvailList, regAvailabilitySlots);
  });
  document.getElementById('tutorRegisterForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!regAvailabilitySlots.length) {
      return showToast('Add at least one weekly availability slot.', 'warning');
    }
    const btn = document.getElementById('regTutorSubmitBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      await api('/api/tutors/listings', 'POST', {
        subjects: document.getElementById('regTutSubjects').value.trim(),
        bio: document.getElementById('regTutBio').value.trim(),
        experience: document.getElementById('regTutExp').value.trim(),
        preferred_location: document.getElementById('regTutLoc').value.trim(),
        session_duration_minutes: Number(document.getElementById('regTutDuration').value),
        tokens_per_session: Number(document.getElementById('regTutTokens').value),
        availability: regAvailabilitySlots
      });
      const me = await api('/api/me');
      currentUser = me.user;
      updateNavIdentity();
      document.getElementById('tutorRegisterModal').classList.remove('open');
      showToast('Tutor profile created! Welcome to Tutor Hub.', 'success');
      showView('tutorDashboard');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('tutorSubTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    const sub = btn.dataset.tutorSub;
    document.querySelectorAll('#tutorSubTabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.getElementById('tutorsBrowsePanel').classList.toggle('hidden', sub !== 'browse');
    document.getElementById('notesBrowsePanel').classList.toggle('hidden', sub !== 'notes');
    if (sub === 'notes') loadAllTutorNotes();
    else loadTutors();
  });
  let tutorTimer = null;
  document.getElementById('tutorSearchInput').addEventListener('input', () => {
    clearTimeout(tutorTimer);
    tutorTimer = setTimeout(loadTutors, 220);
  });
  document.getElementById('tutorDeptFilter').addEventListener('change', loadTutors);

  // Support Forms
  document.getElementById('trackOrderForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const orderId = document.getElementById('trackOrderId').value;
    const resEl = document.getElementById('trackOrderResult');
    try {
      const res = await api(`/api/orders/${orderId}`);
      const o = res.order;
      resEl.innerHTML = `
        <div class="card" style="background:var(--surface-alt);">
          <strong>Order #${o.order_id}</strong> · ${statusBadge(o.order_status)} ${statusBadge(o.payment_status)}
          <div style="font-size:0.86rem; margin-top:6px;">Total: ${formatInr(o.total_amount)} (${escapeHtml(o.payment_method)})</div>
        </div>`;
    } catch (err) {
      resEl.innerHTML = `<div class="form-error">${escapeHtml(err.message)}</div>`;
    }
  });

  document.getElementById('createDisputeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/disputes/create', 'POST', {
        transactionId: Number(document.getElementById('disputeTxId').value),
        reason: document.getElementById('disputeReason').value.trim()
      });
      showToast('Dispute submitted.', 'success');
      e.target.reset();
      loadSupport();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('logoutBtn').addEventListener('click', () => {
    setToken(null);
    window.location.href = 'login.html';
  });

  init();
})();
