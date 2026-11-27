/* Loaded in the head, before first paint, like js/theme.js on the site. Light
   unless the visitor chose dark here; nothing follows the system setting. */
(function () {
  try {
    if (localStorage.getItem('tools-theme') === 'dark') document.documentElement.dataset.theme = 'dark';
  } catch (error) { /* private window: stay light */ }
}());
