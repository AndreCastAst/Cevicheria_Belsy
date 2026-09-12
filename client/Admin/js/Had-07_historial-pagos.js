(function () {
  if (!window.CB || !CB.protectPage(['admin'])) return;

  var API_BASE = CB.CONFIG.API_BASE;

  var startDateInput = document.getElementById('startDateInput');
  var endDateInput   = document.getElementById('endDateInput');
  var searchBtn      = document.getElementById('searchHistoryBtn');
  var resetBtn       = document.getElementById('resetHistoryBtn');
  var exportBtn      = document.getElementById('exportHistoryBtn');
  var logoutBtn      = document.getElementById('logoutBtn');
  var statTotal      = document.getElementById('statTotalAmount');
  var statCount      = document.getElementById('statTotalPayments');
  var statLosses     = document.getElementById('statTotalLosses');
  var statAvg        = document.getElementById('statAvgPayment');
  var tableBody      = document.getElementById('paymentsTableBody');

  var METHOD_LABEL = { CASH: 'Efectivo', QR: 'QR / Yape', YAPE: 'Yape' };

  // Último rango efectivamente buscado (tras presionar "Buscar"). Exportar Excel
  // siempre usa este rango, no el valor actual de los inputs si aún no se buscó.
  var lastSearchedStart = null;
  var lastSearchedEnd   = null;

  // ── Auth helper ───────────────────────────────────────────────────────────────

  function getToken() {
    return sessionStorage.getItem(CB.CONFIG.STORAGE_KEY_TOKEN);
  }

  // ── Fetch wrapper (handles 401 + object errors uniformly) ────────────────────

  async function apiReq(method, path, body) {
    var headers = { Authorization: 'Bearer ' + getToken() };
    var opts = { method: method, headers: headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var response = await fetch(API_BASE + path, opts);
    var data = null;
    try { data = await response.json(); } catch (_) { data = null; }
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

  // ── Utilities ─────────────────────────────────────────────────────────────────

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  function formatDate(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('es-PE');
  }

  function formatTime(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
  }

  function formatMoney(amount) {
    return 'S/ ' + Number(amount || 0).toFixed(2);
  }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  function renderEmpty(msg) {
    tableBody.innerHTML = '<tr><td class="px-6 py-4 text-on-surface-variant" colspan="9">' + escHtml(msg) + '</td></tr>';
    statTotal.textContent = '—';
    statCount.textContent = '—';
    statLosses.textContent = '—';
    statAvg.textContent   = '—';
  }

  function downloadReceipt(paymentId) {
    fetch(API_BASE + '/payments/receipt/' + paymentId, {
      headers: { Authorization: 'Bearer ' + getToken() },
    }).then(function (r) {
      if (!r.ok) throw new Error('Comprobante no encontrado');
      return r.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'comprobante-' + paymentId + '.pdf';
      a.click();
      URL.revokeObjectURL(url);
    }).catch(function (err) { CB.alert(err.message || 'No se pudo descargar el comprobante'); });
  }

  function renderPayments(data) {
    statTotal.textContent = formatMoney(data.totalAmount);
    statCount.textContent = data.totalPayments;
    statLosses.textContent = formatMoney(data.totalLosses);
    var avg = data.totalPayments > 0 ? data.totalAmount / data.totalPayments : 0;
    statAvg.textContent = formatMoney(avg);

    if (!data.records || data.records.length === 0) {
      tableBody.innerHTML = '<tr><td class="px-6 py-4 text-on-surface-variant" colspan="9">No hay pagos ni pérdidas en el período seleccionado.</td></tr>';
      return;
    }

    tableBody.innerHTML = data.records.map(function (r) {
      var isLoss = r.type === 'LOSS';
      var mesa = r.isTakeaway ? 'Para llevar' : 'Mesa ' + (r.tableNumber || '?');
      var tipoTag = isLoss
        ? '<span class="px-2 py-1 rounded-full text-xs font-bold uppercase bg-error-container text-on-error-container">Pérdida</span>'
        : '<span class="px-2 py-1 rounded-full text-xs font-bold uppercase bg-secondary-container text-on-secondary-container">Pago</span>';
      var comprobante = isLoss
        ? (r.reason ? escHtml(r.reason) : '—')
        : escHtml((r.documentType || '—') + (r.documentNumber ? ' ' + r.documentNumber : ''));
      var metodo = isLoss ? '—' : escHtml(METHOD_LABEL[r.method] || r.method || '—');
      var vuelto = isLoss ? '—' : escHtml(formatMoney(r.changeAmount));
      var montoClass = isLoss ? 'text-error' : '';
      var pdfBtn = (!isLoss)
        ? '<button type="button" class="download-receipt-btn text-primary hover:underline text-label-md" data-payment-id="' + escHtml(r.id) + '">Ver comprobante</button>'
        : '—';
      return '<tr>' +
        '<td class="px-6 py-4">' + tipoTag + '</td>' +
        '<td class="px-6 py-4">' + escHtml(mesa) + '</td>' +
        '<td class="px-6 py-4">' + escHtml(formatDate(r.createdAt)) + '</td>' +
        '<td class="px-6 py-4">' + escHtml(formatTime(r.createdAt)) + '</td>' +
        '<td class="px-6 py-4">' + metodo + '</td>' +
        '<td class="px-6 py-4">' + comprobante + '</td>' +
        '<td class="px-6 py-4">' + vuelto + '</td>' +
        '<td class="px-6 py-4 font-label-lg ' + montoClass + '">' + escHtml(formatMoney(r.amount)) + '</td>' +
        '<td class="px-6 py-4">' + pdfBtn + '</td>' +
        '</tr>';
    }).join('');

    tableBody.querySelectorAll('.download-receipt-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        downloadReceipt(btn.getAttribute('data-payment-id'));
      });
    });
  }

  // ── Search ────────────────────────────────────────────────────────────────────

  async function search() {
    var start = startDateInput.value;
    var end   = endDateInput.value;
    if (!start || !end) {
      CB.alert('Selecciona una fecha de inicio y una fecha de fin.');
      return;
    }
    if (end < start) {
      CB.alert('La fecha fin debe ser mayor o igual al inicio.');
      return;
    }
    searchBtn.disabled = true;
    searchBtn.textContent = 'Buscando...';
    try {
      var data = await apiReq('GET', '/reports/payments?startDate=' + start + '&endDate=' + end);
      if (data !== null) {
        renderPayments(data);
        lastSearchedStart = start;
        lastSearchedEnd   = end;
      }
    } catch (err) {
      CB.alert(err.message || 'Error al cargar el historial.');
      renderEmpty('Error al cargar los pagos.');
    } finally {
      searchBtn.disabled = false;
      searchBtn.textContent = 'Buscar';
    }
  }

  function reset() {
    startDateInput.value = '';
    endDateInput.value   = '';
    lastSearchedStart = null;
    lastSearchedEnd   = null;
    renderEmpty('Selecciona un rango de fechas y presiona Buscar.');
  }

  // ── Export Excel (blob download — no apiReq) ──────────────────────────────────
  // Exporta siempre el mismo rango que se muestra en pantalla (el último buscado
  // con el botón Buscar), no el valor sin confirmar de los inputs de fecha.

  function exportExcel() {
    var start = lastSearchedStart;
    var end   = lastSearchedEnd;
    if (!start || !end) {
      CB.alert('Presiona Buscar antes de exportar para definir el rango a exportar.');
      return;
    }
    fetch(API_BASE + '/reports/payments/export?startDate=' + start + '&endDate=' + end, {
      headers: { Authorization: 'Bearer ' + getToken() },
    })
      .then(function (r) {
        if (!r.ok) throw new Error('No se pudo generar el Excel');
        return r.blob();
      })
      .then(function (blob) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'pagos_' + start + '_' + end + '.xlsx';
        a.click();
        URL.revokeObjectURL(a.href);
      })
      .catch(function (err) { CB.alert(err.message); });
  }

  // ── Event listeners ───────────────────────────────────────────────────────────

  searchBtn.addEventListener('click', search);
  resetBtn.addEventListener('click', reset);
  exportBtn.addEventListener('click', exportExcel);
  if (logoutBtn) logoutBtn.addEventListener('click', function () { CB.logout(); });

  // Las pérdidas por cancelación de cobro (Had-09) se registran aquí mismo;
  // refrescar en tiempo real cuando ocurren.
  if (CB.socket) {
    CB.socket.on('incident:table_released', function () {
      if (startDateInput.value && endDateInput.value) search();
    });
    CB.socket.on('incident:item_released', function () {
      if (startDateInput.value && endDateInput.value) search();
    });
    CB.onReconnect(function () {
      if (startDateInput.value && endDateInput.value) search();
    });
  }

  // ── Boot: load today's payments on open ───────────────────────────────────────
  var today = todayISO();
  startDateInput.value = today;
  endDateInput.value   = today;
  search();
})();
