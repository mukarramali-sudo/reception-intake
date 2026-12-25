const $ = (selector) => document.querySelector(selector);
const form = $('#loginForm');
const button = $('#loginButton');
const message = $('#loginMessage');
const next = new URLSearchParams(location.search).get('next') || '/';

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  button.textContent = 'Signing in…';
  message.textContent = '';
  message.className = 'login-message';

  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        username: $('#username').value,
        password: $('#password').value,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'Unable to sign in.');
    location.replace(next.startsWith('/') ? next : '/');
  } catch (error) {
    message.textContent = error.message;
    message.className = 'login-message error';
    button.disabled = false;
    button.textContent = 'Continue →';
  }
});
