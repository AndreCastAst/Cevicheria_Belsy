// Had-05 & Had-06 — Control de almacén, insumos y recetas
(function () {
  if (!window.CB || !CB.protectPage(['admin'])) return;

  var API_BASE = CB.CONFIG.API_BASE;
  var unitLabels = { KG: 'kg', G: 'g', L: 'l', ML: 'ml', UNITS: 'und.' };

  var state = {
    categories: [],
    supplies: [],
    menuCategories: [],
    currentRecipeMenuItemId: null,
    currentRecipeIngredients: [],
  };

  function getToken() {
    return sessionStorage.getItem(CB.CONFIG.STORAGE_KEY_TOKEN);
  }

  async function apiReq(method, path, body) {
    var headers = { Authorization: 'Bearer ' + getToken() };
    var opts = { method: method, headers: headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var response = await fetch(API_BASE + path, opts);
    var data = null;
    try { data = await response.json(); } catch (_err) { data = null; }
    if (response.status === 401) {
      CB.clearAuthSession();
      window.location.href = '../Login/acceso-por-rol.html';
      return null;
    }
    if (!response.ok) {
      var message = data && (data.error || data.message);
      if (typeof message === 'object') message = 'Datos inválidos';
      throw new Error(typeof message === 'string' ? message : 'Error en la petición');
    }
    return data;
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  function formatQty(value, unit) {
    return (unit === 'UNITS' ? Number(value).toFixed(0) : Number(value).toFixed(3)) + ' ' + (unitLabels[unit] || unit);
  }

  var feedbackToast = document.getElementById('feedback-toast');
  var toastMessage = document.getElementById('toast-message');
  var toastIcon = document.getElementById('toast-icon');
  function showToast(message, isError) {
    toastMessage.textContent = message;
    toastIcon.textContent = isError ? 'error' : 'check_circle';
    feedbackToast.classList.remove('translate-y-24', 'opacity-0');
    setTimeout(function () { feedbackToast.classList.add('translate-y-24', 'opacity-0'); }, 4000);
  }

  document.getElementById('logoutBtn').addEventListener('click', function () { CB.logout(); });

  // ── Tabs ─────────────────────────────────────────────────────────────────────
  var tabButtons = document.querySelectorAll('.tab-btn');
  var ACTIVE_TAB = 'text-primary border-b-2 border-primary';
  var INACTIVE_TAB = 'text-on-surface-variant border-b-2 border-transparent hover:text-primary hover:bg-surface-container-high rounded-t-lg';

  function switchTab(tab) {
    tabButtons.forEach(function (btn) {
      var isActive = btn.getAttribute('data-tab') === tab;
      btn.className = 'tab-btn flex items-center gap-2 px-6 py-4 font-label-lg text-label-lg transition-colors ' + (isActive ? ACTIVE_TAB : INACTIVE_TAB);
    });
    ['categorias', 'insumos', 'recetas'].forEach(function (t) {
      document.getElementById('panel-' + t).classList.toggle('hidden', t !== tab);
    });
    if (tab === 'recetas' && state.menuCategories.length === 0) {
      loadMenuCategoriesForRecipe();
    }
  }
  tabButtons.forEach(function (btn) {
    btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
  });

  // ── Modales genéricos ────────────────────────────────────────────────────────
  function openModal(id) {
    var modal = document.getElementById(id);
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
  function closeModal(id) {
    var modal = document.getElementById(id);
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
  document.querySelectorAll('.modal-close').forEach(function (btn) {
    btn.addEventListener('click', function () {
      btn.closest('[id$="Modal"]').classList.add('hidden');
      btn.closest('[id$="Modal"]').classList.remove('flex');
    });
  });

  // ── Alertas de stock (Had-05 criterio 3 y 6) ─────────────────────────────────
  function renderStockAlerts() {
    var banner = document.getElementById('stock-alerts-banner');
    var list = document.getElementById('stock-alerts-list');
    var alerts = state.supplies.filter(function (s) { return s.stockAlert !== 'OK'; });

    if (alerts.length === 0) {
      banner.classList.add('hidden');
      list.innerHTML = '';
      return;
    }
    banner.classList.remove('hidden');
    list.innerHTML = alerts.map(function (s) {
      var isOut = s.stockAlert === 'OUT';
      // Had-05 criterio 6: rojo para agotado, AMARILLO para bajo mínimo.
      var chipClass = isOut
        ? 'bg-error-container border border-error text-on-error-container'
        : 'bg-yellow-100 border border-yellow-500 text-yellow-800';
      var icon = isOut ? 'inventory_2' : 'warning';
      return '<div class="flex items-center gap-1.5 px-3 py-1 rounded-full ' + chipClass + '">' +
        '<span class="material-symbols-outlined text-[18px]">' + icon + '</span>' +
        '<span class="font-label-md text-label-md">' + escHtml(s.name) + (isOut ? ': agotado' : ': bajo mínimo') + '</span></div>';
    }).join('');
  }

  // ── Categorías de insumos ─────────────────────────────────────────────────────
  async function loadCategories() {
    try {
      state.categories = await apiReq('GET', '/inventory/categories');
      renderCategoriesTable();
      renderCategorySelectOptions();
    } catch (err) {
      showToast(err.message || 'Error al cargar categorías', true);
    }
  }

  function renderCategoriesTable() {
    var tbody = document.getElementById('categories-tbody');
    if (state.categories.length === 0) {
      tbody.innerHTML = '<tr><td class="px-6 py-6 text-center text-on-surface-variant" colspan="4">No hay categorías de insumos registradas.</td></tr>';
      return;
    }
    tbody.innerHTML = state.categories.map(function (cat) {
      return '<tr>' +
        '<td class="px-6 py-4">' + escHtml(cat.name) + '</td>' +
        '<td class="px-6 py-4">' + cat.sortOrder + '</td>' +
        '<td class="px-6 py-4">' + (cat.supplies ? cat.supplies.length : 0) + '</td>' +
        '<td class="px-6 py-4 flex gap-2">' +
        '<button class="text-primary hover:underline" data-edit-category="' + escHtml(cat.id) + '">Editar</button>' +
        '<button class="text-error hover:underline" data-delete-category="' + escHtml(cat.id) + '">Eliminar</button>' +
        '</td></tr>';
    }).join('');

    tbody.querySelectorAll('[data-edit-category]').forEach(function (btn) {
      btn.addEventListener('click', function () { openCategoryModal(btn.getAttribute('data-edit-category')); });
    });
    tbody.querySelectorAll('[data-delete-category]').forEach(function (btn) {
      btn.addEventListener('click', function () { deleteCategory(btn.getAttribute('data-delete-category')); });
    });
  }

  function openCategoryModal(id) {
    var cat = id ? state.categories.find(function (c) { return c.id === id; }) : null;
    document.getElementById('categoryModalTitle').textContent = cat ? 'Editar categoría de insumos' : 'Nueva categoría de insumos';
    document.getElementById('categoryId').value = cat ? cat.id : '';
    document.getElementById('categoryName').value = cat ? cat.name : '';
    document.getElementById('categorySortOrder').value = cat ? cat.sortOrder : 0;
    openModal('categoryModal');
  }

  document.getElementById('addCategoryBtn').addEventListener('click', function () { openCategoryModal(null); });

  document.getElementById('categoryForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var id = document.getElementById('categoryId').value;
    var payload = {
      name: document.getElementById('categoryName').value.trim(),
      sortOrder: parseInt(document.getElementById('categorySortOrder').value, 10) || 0,
    };
    try {
      if (id) {
        await apiReq('PATCH', '/inventory/categories/' + id, payload);
      } else {
        await apiReq('POST', '/inventory/categories', payload);
      }
      closeModal('categoryModal');
      showToast('Categoría guardada correctamente', false);
      await loadCategories();
    } catch (err) {
      showToast(err.message || 'No se pudo guardar la categoría', true);
    }
  });

  async function deleteCategory(id) {
    if (!confirm('¿Eliminar esta categoría de insumos? Solo se puede si no tiene insumos asociados.')) return;
    try {
      await apiReq('DELETE', '/inventory/categories/' + id);
      showToast('Categoría eliminada', false);
      await loadCategories();
    } catch (err) {
      showToast(err.message || 'No se pudo eliminar la categoría', true);
    }
  }

  function renderCategorySelectOptions() {
    var select = document.getElementById('supplyCategorySelect');
    var previous = select.value;
    select.innerHTML = state.categories.map(function (c) {
      return '<option value="' + escHtml(c.id) + '">' + escHtml(c.name) + '</option>';
    }).join('');
    if (previous) select.value = previous;
  }

  // ── Insumos ───────────────────────────────────────────────────────────────────
  async function loadSupplies() {
    try {
      state.supplies = await apiReq('GET', '/inventory/supplies');
      renderSuppliesTable();
      renderStockAlerts();
      renderRecipeSupplySelectOptions();
    } catch (err) {
      showToast(err.message || 'Error al cargar insumos', true);
    }
  }

  var ALERT_LABEL = { OK: 'Normal', LOW: 'Bajo', OUT: 'Agotado' };
  // Had-05 criterio 6: destacar en rojo los agotados y en AMARILLO los que
  // están bajo el mínimo (antes ambos usaban tonos de la paleta "tertiary",
  // que no es amarillo).
  var ALERT_CLASS = {
    OK: 'bg-secondary-container text-on-secondary-container',
    LOW: 'bg-yellow-100 text-yellow-800',
    OUT: 'bg-error-container text-on-error-container',
  };

  function renderSuppliesTable() {
    var tbody = document.getElementById('supplies-tbody');
    if (state.supplies.length === 0) {
      tbody.innerHTML = '<tr><td class="px-6 py-6 text-center text-on-surface-variant" colspan="6">No hay insumos registrados.</td></tr>';
      return;
    }
    tbody.innerHTML = state.supplies.map(function (s) {
      return '<tr>' +
        '<td class="px-6 py-4">' + escHtml(s.name) + '</td>' +
        '<td class="px-6 py-4">' + escHtml(s.category ? s.category.name : '—') + '</td>' +
        '<td class="px-6 py-4">' + formatQty(s.currentStock, s.unit) + '</td>' +
        '<td class="px-6 py-4">' + formatQty(s.minStock, s.unit) + '</td>' +
        '<td class="px-6 py-4"><span class="px-3 py-1 rounded-full font-label-md text-label-md ' + (ALERT_CLASS[s.stockAlert] || '') + '">' + (ALERT_LABEL[s.stockAlert] || s.stockAlert) + '</span></td>' +
        '<td class="px-6 py-4 flex flex-wrap gap-2">' +
        '<button class="text-secondary hover:underline" data-register-stock="' + escHtml(s.id) + '">Registrar entrada</button>' +
        '<button class="text-primary hover:underline" data-edit-supply="' + escHtml(s.id) + '">Editar</button>' +
        '<button class="text-error hover:underline" data-delete-supply="' + escHtml(s.id) + '">Eliminar</button>' +
        '</td></tr>';
    }).join('');

    tbody.querySelectorAll('[data-register-stock]').forEach(function (btn) {
      btn.addEventListener('click', function () { openStockEntryModal(btn.getAttribute('data-register-stock')); });
    });
    tbody.querySelectorAll('[data-edit-supply]').forEach(function (btn) {
      btn.addEventListener('click', function () { openSupplyModal(btn.getAttribute('data-edit-supply')); });
    });
    tbody.querySelectorAll('[data-delete-supply]').forEach(function (btn) {
      btn.addEventListener('click', function () { deleteSupply(btn.getAttribute('data-delete-supply')); });
    });
  }

  function openSupplyModal(id) {
    var supply = id ? state.supplies.find(function (s) { return s.id === id; }) : null;
    document.getElementById('supplyModalTitle').textContent = supply ? 'Editar insumo' : 'Registrar insumo';
    document.getElementById('supplyId').value = supply ? supply.id : '';
    document.getElementById('supplyName').value = supply ? supply.name : '';
    document.getElementById('supplyUnit').value = supply ? supply.unit : 'KG';
    document.getElementById('supplyCategorySelect').value = supply ? supply.categoryId : (state.categories[0] ? state.categories[0].id : '');
    document.getElementById('supplyMinStock').value = supply ? supply.minStock : 0;
    var currentStockField = document.getElementById('supplyCurrentStock');
    currentStockField.value = supply ? supply.currentStock : 0;
    currentStockField.disabled = !!supply; // el stock actual se ajusta con "Registrar entrada", no editando
    currentStockField.parentElement.classList.toggle('opacity-50', !!supply);
    openModal('supplyModal');
  }

  document.getElementById('addSupplyBtn').addEventListener('click', function () {
    if (state.categories.length === 0) {
      showToast('Primero crea una categoría de insumos', true);
      return;
    }
    openSupplyModal(null);
  });

  document.getElementById('supplyForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var id = document.getElementById('supplyId').value;
    try {
      if (id) {
        await apiReq('PATCH', '/inventory/supplies/' + id, {
          name: document.getElementById('supplyName').value.trim(),
          unit: document.getElementById('supplyUnit').value,
          categoryId: document.getElementById('supplyCategorySelect').value,
          minStock: parseFloat(document.getElementById('supplyMinStock').value) || 0,
        });
      } else {
        await apiReq('POST', '/inventory/supplies', {
          name: document.getElementById('supplyName').value.trim(),
          unit: document.getElementById('supplyUnit').value,
          categoryId: document.getElementById('supplyCategorySelect').value,
          minStock: parseFloat(document.getElementById('supplyMinStock').value) || 0,
          currentStock: parseFloat(document.getElementById('supplyCurrentStock').value) || 0,
        });
      }
      closeModal('supplyModal');
      showToast('Insumo guardado correctamente', false);
      await loadSupplies();
      await loadCategories();
    } catch (err) {
      showToast(err.message || 'No se pudo guardar el insumo', true);
    }
  });

  async function deleteSupply(id) {
    if (!confirm('¿Eliminar este insumo? Solo se puede si no está en la receta de ningún plato.')) return;
    try {
      await apiReq('DELETE', '/inventory/supplies/' + id);
      showToast('Insumo eliminado', false);
      await loadSupplies();
      await loadCategories();
    } catch (err) {
      showToast(err.message || 'No se pudo eliminar el insumo', true);
    }
  }

  function openStockEntryModal(id) {
    var supply = state.supplies.find(function (s) { return s.id === id; });
    if (!supply) return;
    document.getElementById('stockEntrySupplyId').value = supply.id;
    document.getElementById('stockEntrySupplyName').textContent = supply.name + ' — stock actual: ' + formatQty(supply.currentStock, supply.unit);
    document.getElementById('stockEntryQuantity').value = '';
    openModal('stockEntryModal');
  }

  document.getElementById('stockEntryForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var id = document.getElementById('stockEntrySupplyId').value;
    var quantity = parseFloat(document.getElementById('stockEntryQuantity').value);
    try {
      await apiReq('PATCH', '/inventory/supplies/' + id + '/stock', { quantity: quantity });
      closeModal('stockEntryModal');
      showToast('Entrada de mercadería registrada', false);
      await loadSupplies();
    } catch (err) {
      showToast(err.message || 'No se pudo registrar la entrada', true);
    }
  });

  // ── Recetas (Had-06) ──────────────────────────────────────────────────────────
  async function loadMenuCategoriesForRecipe() {
    var select = document.getElementById('recipe-item-select');
    try {
      state.menuCategories = await apiReq('GET', '/menu/admin/categories');
      var options = ['<option value="">Selecciona un plato…</option>'];
      state.menuCategories.forEach(function (cat) {
        if (!cat.items || cat.items.length === 0) return;
        options.push('<optgroup label="' + escHtml(cat.name) + '">');
        cat.items.forEach(function (item) {
          options.push('<option value="' + escHtml(item.id) + '">' + escHtml(item.name) + '</option>');
        });
        options.push('</optgroup>');
      });
      select.innerHTML = options.join('');
    } catch (err) {
      select.innerHTML = '<option value="">Error al cargar platos</option>';
      showToast(err.message || 'Error al cargar el menú', true);
    }
  }

  document.getElementById('recipe-item-select').addEventListener('change', function (e) {
    var menuItemId = e.target.value;
    state.currentRecipeMenuItemId = menuItemId || null;
    if (menuItemId) {
      loadRecipe(menuItemId);
    } else {
      document.getElementById('recipe-detail').classList.add('hidden');
      document.getElementById('recipe-empty-hint').classList.remove('hidden');
    }
  });

  async function loadRecipe(menuItemId) {
    try {
      var recipe = await apiReq('GET', '/menu/admin/items/' + menuItemId + '/recipe');
      state.currentRecipeIngredients = recipe.ingredients || [];
      renderRecipeTable();
      document.getElementById('recipe-detail').classList.remove('hidden');
      document.getElementById('recipe-empty-hint').classList.add('hidden');
    } catch (err) {
      showToast(err.message || 'No se pudo cargar la receta del plato', true);
    }
  }

  function renderRecipeTable() {
    var tbody = document.getElementById('recipe-tbody');
    if (state.currentRecipeIngredients.length === 0) {
      tbody.innerHTML = '<tr><td class="px-6 py-4 text-on-surface-variant" colspan="5">Este plato aún no tiene ingredientes asociados.</td></tr>';
      return;
    }
    tbody.innerHTML = state.currentRecipeIngredients.map(function (ing) {
      return '<tr>' +
        '<td class="px-6 py-4">' + escHtml(ing.supplyName) + '</td>' +
        '<td class="px-6 py-4">' + Number(ing.quantity) + '</td>' +
        '<td class="px-6 py-4">' + (unitLabels[ing.unit] || ing.unit) + '</td>' +
        '<td class="px-6 py-4">' + formatQty(ing.currentStock, ing.unit) + '</td>' +
        '<td class="px-6 py-4"><button class="text-error hover:underline" data-remove-ingredient="' + escHtml(ing.supplyId) + '">Quitar</button></td>' +
        '</tr>';
    }).join('');

    tbody.querySelectorAll('[data-remove-ingredient]').forEach(function (btn) {
      btn.addEventListener('click', function () { removeRecipeIngredient(btn.getAttribute('data-remove-ingredient')); });
    });
  }

  function renderRecipeSupplySelectOptions() {
    var select = document.getElementById('recipe-supply-select');
    if (!select) return;
    var previous = select.value;
    select.innerHTML = state.supplies.map(function (s) {
      return '<option value="' + escHtml(s.id) + '">' + escHtml(s.name) + ' (' + (unitLabels[s.unit] || s.unit) + ')</option>';
    }).join('');
    if (previous) select.value = previous;
  }

  document.getElementById('addRecipeItemBtn').addEventListener('click', async function () {
    if (!state.currentRecipeMenuItemId) return;
    var supplyId = document.getElementById('recipe-supply-select').value;
    var quantity = parseFloat(document.getElementById('recipe-quantity-input').value);
    if (!supplyId) { showToast('Selecciona un insumo', true); return; }
    if (!quantity || quantity <= 0) { showToast('Ingresa una cantidad válida', true); return; }

    // Si el insumo ya está en la receta, se actualiza su cantidad en vez de duplicarlo
    var newIngredients = state.currentRecipeIngredients
      .filter(function (i) { return i.supplyId !== supplyId; })
      .map(function (i) { return { supplyId: i.supplyId, quantity: Number(i.quantity) }; });
    newIngredients.push({ supplyId: supplyId, quantity: quantity });

    try {
      var updated = await apiReq('PUT', '/menu/admin/items/' + state.currentRecipeMenuItemId + '/recipe', newIngredients);
      state.currentRecipeIngredients = updated;
      renderRecipeTable();
      document.getElementById('recipe-quantity-input').value = '';
      showToast('Receta actualizada correctamente', false);
    } catch (err) {
      showToast(err.message || 'No se pudo actualizar la receta', true);
    }
  });

  async function removeRecipeIngredient(supplyId) {
    if (!state.currentRecipeMenuItemId) return;
    if (!confirm('¿Quitar este ingrediente de la receta?')) return;
    try {
      await apiReq('DELETE', '/menu/admin/items/' + state.currentRecipeMenuItemId + '/recipe/' + supplyId);
      showToast('Ingrediente removido de la receta', false);
      await loadRecipe(state.currentRecipeMenuItemId);
    } catch (err) {
      showToast(err.message || 'No se pudo quitar el ingrediente', true);
    }
  }

  // ── Socket ────────────────────────────────────────────────────────────────────
  if (CB.socket) {
    CB.socket.on('inventory:low_stock', function () { loadSupplies(); });
    CB.socket.on('inventory:out_of_stock', function () {
      loadSupplies();
      if (state.currentRecipeMenuItemId) loadRecipe(state.currentRecipeMenuItemId);
    });
    CB.socket.on('menu:updated', function () {
      if (document.getElementById('panel-recetas').classList.contains('hidden')) return;
      loadMenuCategoriesForRecipe();
    });
    CB.onReconnect(function () {
      loadCategories();
      loadSupplies();
    });
  }

  document.getElementById('recipe-empty-hint').classList.remove('hidden');
  loadCategories();
  loadSupplies();
})();
