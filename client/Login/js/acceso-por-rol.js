(function () {
  var form = document.getElementById('loginForm');
  var errorBox = document.getElementById('errorBox');
  var userInput = document.getElementById('usuario');
  var passInput = document.getElementById('password');
  var togglePass = document.getElementById('togglePass');

  // Mostrar/ocultar contraseña
  togglePass.addEventListener('click', function () {
    var isPwd = passInput.type === 'password';
    passInput.type = isPwd ? 'text' : 'password';
    togglePass.querySelector('span').textContent = isPwd ? 'visibility_off' : 'visibility';
  });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var result = await CB.login(userInput.value, passInput.value);
    if (result.ok) {
      errorBox.classList.add('hidden');
      window.location.href = result.home;
    } else {
      errorBox.classList.remove('hidden');
      passInput.value = '';
      passInput.focus();
    }
  });

  // Si ya hay sesión válida, redirigir a su home
  if (CB.isAuthenticated() && !CB.checkSessionTimeout()) {
    var s = CB.getSession();
    CB.debug('Sesión activa detectada, redirigiendo:', s.rol);
    window.location.href = CB.homeFor(s.rol);
  }

  // ── Password Recovery Modal ─────────────────────────────────────
  var forgotPassBtn = document.getElementById('forgotPassBtn');
  var forgotPassModal = document.getElementById('forgotPassModal');
  var closeResetModal = document.getElementById('closeResetModal');
  var resetRequestForm = document.getElementById('resetRequestForm');
  var resetRequestBtn = document.getElementById('resetRequestBtn');
  var adminUsernameInput = document.getElementById('adminUsername');
  var resetErrorBox = document.getElementById('resetErrorBox');
  var resetErrorMsg = document.getElementById('resetErrorMsg');
  var resetSuccessBox = document.getElementById('resetSuccessBox');
  var resetSuccessMsg = document.getElementById('resetSuccessMsg');

  forgotPassBtn.addEventListener('click', function () {
    forgotPassModal.classList.remove('hidden');
    adminUsernameInput.focus();
  });

  closeResetModal.addEventListener('click', function () {
    forgotPassModal.classList.add('hidden');
    resetRequestForm.classList.remove('hidden');
    resetErrorBox.classList.add('hidden');
    resetSuccessBox.classList.add('hidden');
    adminUsernameInput.value = '';
  });

  forgotPassModal.addEventListener('click', function (e) {
    if (e.target === forgotPassModal) {
      closeResetModal.click();
    }
  });

  resetRequestForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    resetErrorBox.classList.add('hidden');
    resetSuccessBox.classList.add('hidden');

    var username = adminUsernameInput.value.trim();
    if (!username) {
      showResetError('Ingresa tu usuario');
      return;
    }

    resetRequestBtn.disabled = true;
    resetRequestBtn.textContent = 'Enviando...';

    try {
      var response = await fetch('/api/auth/password-reset-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username }),
      });

      var data = await response.json();

      if (!response.ok) {
        showResetError(data.error || 'Error al procesar la solicitud');
        resetRequestBtn.disabled = false;
        resetRequestBtn.textContent = 'Enviar Email de Recuperación';
        return;
      }

      resetRequestForm.classList.add('hidden');
      resetSuccessMsg.textContent = data.message;
      resetSuccessBox.classList.remove('hidden');
    } catch (err) {
      showResetError('Error de conexión. Intenta nuevamente.');
      resetRequestBtn.disabled = false;
      resetRequestBtn.textContent = 'Enviar Email de Recuperación';
    }
  });

  function showResetError(msg) {
    resetErrorMsg.textContent = msg;
    resetErrorBox.classList.remove('hidden');
  }
})();
