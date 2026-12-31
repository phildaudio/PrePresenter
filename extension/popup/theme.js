// Theme for the popup. Dark is the default. The choice made with the
// #themeToggle menu row is remembered in this extension's localStorage.
// After a change it dispatches "themechange" on document so the canvases redraw.
(function () {
  var KEY = 'theme';
  var root = document.documentElement;

  function apply(theme) {
    root.dataset.theme = theme;
  }

  apply(localStorage.getItem(KEY) === 'light' ? 'light' : 'dark');

  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('themeToggle');
    if (!btn) return;

    function label() {
      btn.textContent = root.dataset.theme === 'dark' ? 'Theme: Dark' : 'Theme: Light';
    }

    btn.addEventListener('click', function () {
      var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem(KEY, next);
      apply(next);
      label();
      document.dispatchEvent(new CustomEvent('themechange', { detail: { theme: next } }));
    });

    label();
  });
})();
