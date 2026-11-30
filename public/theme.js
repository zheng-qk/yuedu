(() => {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let saved;try { saved = localStorage.getItem('appearance'); } catch {}
  let selected = ['light', 'dark'].includes(saved) ? saved : null;
  const current = () => document.documentElement.dataset.theme || 'light';
  function apply(mode) {
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? '#151b18' : '#f6f4ed');
    try { window.NativeStudio?.setTheme?.(mode); } catch {}
    window.dispatchEvent(new CustomEvent('studio-theme', {detail:mode}));
  }
  window.StudioTheme = {current, toggle() {
    selected = current() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('appearance', selected); } catch {}
    apply(selected);
  }};
  const changed = () => {if (!selected) apply(media.matches ? 'dark' : 'light');};
  if (media.addEventListener) media.addEventListener('change', changed); else media.addListener(changed);
  apply(selected || (media.matches ? 'dark' : 'light'));
})();
