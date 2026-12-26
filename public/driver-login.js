const form = document.querySelector('#driverLoginForm');
const message = document.querySelector('#driverLoginMessage');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  message.textContent = 'Signing in…';
  message.className = 'login-message';
  try {
    const response = await fetch('/api/driver/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: document.querySelector('#driverUsername').value,
        password: document.querySelector('#driverPassword').value,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'Driver sign in failed.');
    location.replace('/driver');
  } catch (error) {
    message.textContent = error.message;
    message.className = 'login-message error';
    button.disabled = false;
  }
});
