// Had-08 — Gráficas de ventas y estadísticas: panel de dashboard
(function () {
  if (!window.CB || !CB.protectPage(['admin'])) return;

  var API_BASE = CB.CONFIG.API_BASE;

  var weeklyChart = null;
  var monthlyChart = null;

  function getToken() {
    return sessionStorage.getItem(CB.CONFIG.STORAGE_KEY_TOKEN);
  }

  async function apiReq(method, path) {
    var response = await fetch(API_BASE + path, { method: method, headers: { Authorization: 'Bearer ' + getToken() } });
    var data = null;
    try { data = await response.json(); } catch (_err) { data = null; }
    if (response.status === 401) {
      CB.clearAuthSession();
      window.location.href = '../Login/acceso-por-rol.html';
      return null;
    }
    if (!response.ok) {
      var message = data && (data.error || data.message);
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

  function formatDayLabel(dateStr) {
    var d = new Date(dateStr + 'T00:00:00Z');
    return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  }

  document.getElementById('logoutBtn').addEventListener('click', function () { CB.logout(); });

  function renderDashboard(dashboard) {
    document.getElementById('kpi-total-today').textContent = formatMoney(dashboard.totalSoldToday);
    document.getElementById('kpi-active-tables').textContent = String(dashboard.activeTables);
    document.getElementById('kpi-orders-kitchen').textContent = String(dashboard.ordersInKitchen);

    var banner = document.getElementById('dashboard-stock-alerts-banner');
    var list = document.getElementById('dashboard-stock-alerts-list');
    var alerts = dashboard.lowStockAlerts || [];
    if (alerts.length === 0) {
      banner.classList.add('hidden');
      list.innerHTML = '';
      return;
    }
    banner.classList.remove('hidden');
    list.innerHTML = alerts.map(function (a) {
      var isOut = a.alert === 'OUT';
      // Had-05 criterio 6: rojo para agotado, amarillo para bajo mínimo.
      var chipClass = isOut
        ? 'bg-error-container border border-error text-on-error-container'
        : 'bg-yellow-100 border border-yellow-500 text-yellow-800';
      var icon = isOut ? 'inventory_2' : 'warning';
      return '<div class="flex items-center gap-1.5 px-3 py-1 rounded-full ' + chipClass + '">' +
        '<span class="material-symbols-outlined text-[18px]">' + icon + '</span>' +
        '<span class="font-label-md text-label-md">' + escHtml(a.supplyName) + (isOut ? ': agotado' : ': bajo mínimo') + '</span></div>';
    }).join('');
  }

  function buildBarChart(canvasId, existingChart, labels, data, barColor) {
    var ctx = document.getElementById(canvasId).getContext('2d');
    if (existingChart) existingChart.destroy();
    return new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{ label: 'Ventas (S/)', data: data, backgroundColor: barColor, borderRadius: 6 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { y: { beginAtZero: true } },
      },
    });
  }

  function renderWeekly(weekly) {
    document.getElementById('week-total-display').textContent = formatMoney(weekly.weekTotal);
    var labels = weekly.days.map(function (d) { return formatDayLabel(d.date); });
    var data = weekly.days.map(function (d) { return d.total; });
    weeklyChart = buildBarChart('weekly-chart', weeklyChart, labels, data, '#3d57ba');
  }

  function renderMonthly(monthly) {
    document.getElementById('month-total-display').textContent = formatMoney(monthly.monthTotal);
    var labels = monthly.days.map(function (d) { return formatDayLabel(d.date); });
    var data = monthly.days.map(function (d) { return d.total; });
    monthlyChart = buildBarChart('monthly-chart', monthlyChart, labels, data, '#016a61');
  }

  async function loadAll() {
    try {
      var results = await Promise.all([
        apiReq('GET', '/reports/dashboard'),
        apiReq('GET', '/reports/weekly'),
        apiReq('GET', '/reports/monthly'),
      ]);
      renderDashboard(results[0]);
      renderWeekly(results[1]);
      renderMonthly(results[2]);
    } catch (err) {
      console.error('[Had-08]', err);
    }
  }

  if (CB.socket) {
    // Had-08 criterio 6: refrescar alertas de stock en tiempo real
    CB.socket.on('inventory:low_stock', loadAll);
    CB.socket.on('inventory:out_of_stock', loadAll);
    CB.onReconnect(loadAll);
  }

  loadAll();
})();
