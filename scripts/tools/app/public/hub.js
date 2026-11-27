/* The films row appears only when the server knows where Seerr lives. */
(async function () {
  try {
    const response = await fetch('/api/hub', { headers: { accept: 'application/json' } });
    const hub = await response.json();
    const row = document.getElementById('films');
    if (hub.films && /^https?:\/\//.test(hub.films)) {
      row.querySelector('a').href = hub.films;
      row.classList.remove('hidden');
    }
  } catch (error) { /* the other rows still work */ }
}());
