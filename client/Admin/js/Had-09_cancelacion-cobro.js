// Had-09 — Cancelación de cobro por incidencia: historial de pérdidas
(function () {
  if (!window.CB || !CB.protectPage(['admin'])) return;

  var API_BASE = CB.CONFIG.API_BASE;

  var state = {
    incidents: [],
    totalLost: 0,
    totalIncidents: 0,
    expandedId: null,
  };

  var startDateInput = document.getElementById('startDate');
  var endDateInput = document.getElementById('endDate');
  var searchBtn = document.getElementById('searchIncidentsBtn');
  var resetBtn = document.getElementById('resetIncidentsBtn');
  var periodLabel = document.getElementById('incidents-period-label');
  var totalLostDisplay = document.getElementById('total-lost-display');
  var totalIncidentsDisplay = document.getElementById('total-incidents-display');
  var avgIncidentDisplay = document.getElementById('avg-incident-display');
  var tbody = document.getElementById('incidents-tbody');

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

  function formatMoney(value) {
    return 'S/ ' + Number(value || 0).toFixed(2);
  }

  function formatDateTime(iso) {
    var d = new Date(iso);
    return d.toLocaleDateString('es-PE') + ' ' + d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
  }

  function locationLabel(incident) {
    return incident.tableNumber === null || incident.tableNumber === undefined
      ? 'Para llevar'
      : 'Mesa ' + incident.tableNumber;
  }

  function typeLabel(incident) {
    return incident.orderItemId ? 'Ítem individual' : 'Mesa completa';
  }

  function renderSummary() {
    totalLostDisplay.textContent = formatMoney(state.totalLost);
    totalIncidentsDisplay.textContent = String(state.totalIncidents);
    var avg = state.totalIncidents > 0 ? state.totalLost / state.totalIncidents : 0;
    avgIncidentDisplay.textContent = formatMoney(avg);
  }

  function renderDetailRow(incident) {
    var items = Array.isArray(incident.itemsSnapshot) ? incident.itemsSnapshot : [];
    if (items.length === 0) {
      return '<tr><td colspan="6" class="px-6 py-3 bg-surface-container text-on-surface-variant text-label-md">Sin detalle de ítems.</td></tr>';
    }
    var rows = items.map(function (it) {
      return '<div class="flex justify-between py-1">' +
        '<span>' + escHtml((it.quantity || 1) + 'x ' + (it.name || '—')) + (it.orderCode ? ' <span class="text-on-surface-variant">(' + escHtml(it.orderCode) + ')</span>' : '') + '</span>' +
        '<span class="font-bold">' + formatMoney(it.subtotal) + '</span></div>';
    }).join('');
    return '<tr><td colspan="6" class="px-6 py-3 bg-surface-container text-label-md">' + rows + '</td></tr>';
  }

  function renderTable() {
    if (state.incidents.length === 0) {
      tbody.innerHTML = '<tr><td class="px-6 py-6 text-center text-on-surface-variant" colspan="6">No hay incidencias registradas en el período seleccionado.</td></tr>';
      return;
    }

    tbody.innerHTML = state.incidents.map(function (incident) {
      var row =
        '<tr class="cursor-pointer hover:bg-surface-container-lowest" data-incident-row="' + escHtml(incident.id) + '">' +
        '<td class="px-6 py-4">' + escHtml(locationLabel(incident)) + '</td>' +
        '<td class="px-6 py-4">' + formatDateTime(incident.createdAt) + '</td>' +
        '<td class="px-6 py-4">' + escHtml(typeLabel(incident)) + '</td>' +
        '<td class="px-6 py-4 font-bold text-error">' + formatMoney(incident.lostAmount) + '</td>' +
        '<td class="px-6 py-4">' + escHtml(incident.reason || '—') + '</td>' +
        '<td class="px-6 py-4">' + escHtml(incident.releasedBy || '—') + '</td>' +
        '</tr>';
      if (state.expandedId === incident.id) {
        row += renderDetailRow(incident);
      }
      return row;
    }).join('');

    tbody.querySelectorAll('[data-incident-row]').forEach(function (row) {
      row.addEventListener('click', function () {
        var id = row.getAttribute('data-incident-row');
        state.expandedId = state.expandedId === id ? null : id;
        renderTable();
      });
    });
  }

  async function loadIncidents() {
    var start = startDateInput.value;
    var end = endDateInput.value;
    var query = '';
    if (start && end) {
      query = '?startDate=' + encodeURIComponent(start) + '&endDate=' + encodeURIComponent(end);
      periodLabel.textContent = start + ' al ' + end;
    } else {
      periodLabel.textContent = 'Todo el historial';
    }

    tbody.innerHTML = '<tr><td class="px-6 py-6 text-center text-on-surface-variant" colspan="6">Cargando...</td></tr>';
    try {
      var result = await apiReq('GET', '/incidents' + query);
      state.incidents = result.incidents || [];
      state.totalLost = result.totalLost || 0;
      state.totalIncidents = result.totalIncidents || 0;
      renderSummary();
      renderTable();
    } catch (err) {
      tbody.innerHTML = '<tr><td class="px-6 py-6 text-center text-error" colspan="6">' + escHtml(err.message || 'Error al cargar incidencias') + '</td></tr>';
    }
  }

  document.getElementById('logoutBtn').addEventListener('click', function () { CB.logout(); });

  searchBtn.addEventListener('click', function () {
    if (!startDateInput.value || !endDateInput.value) {
      loadIncidents();
      return;
    }
    if (startDateInput.value > endDateInput.value) {
      tbody.innerHTML = '<tr><td class="px-6 py-6 text-center text-error" colspan="6">La fecha de inicio debe ser anterior o igual a la fecha fin.</td></tr>';
      return;
    }
    loadIncidents();
  });

  resetBtn.addEventListener('click', function () {
    startDateInput.value = '';
    endDateInput.value = '';
    loadIncidents();
  });

  if (CB.socket) {
    CB.socket.on('incident:table_released', function () { loadIncidents(); });
    CB.socket.on('incident:item_released', function () { loadIncidents(); });
    CB.onReconnect(function () { loadIncidents(); });
  }

  loadIncidents();
})();
