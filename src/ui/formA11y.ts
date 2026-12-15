/**
 * Shared vanilla DOM form-accessibility contract helpers for super-cli Mission Control.
 * Mirrors @superhypersource/form-a11y-contract/dom without adding runtime dependencies.
 */

export function mergeDescribedBy(
  ...ids: Array<string | null | undefined | false>
): string | undefined {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const entry of ids) {
    if (!entry) continue;
    for (const token of String(entry).trim().split(/\s+/)) {
      if (token && !seen.has(token)) {
        seen.add(token);
        tokens.push(token);
      }
    }
  }
  return tokens.length > 0 ? tokens.join(" ") : undefined;
}

export function getDashboardFormA11yScript(): string {
  return `
    function mergeDescribedBy() {
      const seen = new Set();
      const tokens = [];
      for (let i = 0; i < arguments.length; i += 1) {
        const entry = arguments[i];
        if (!entry) continue;
        const parts = String(entry).trim().split(/\\s+/);
        for (const token of parts) {
          if (token && !seen.has(token)) {
            seen.add(token);
            tokens.push(token);
          }
        }
      }
      return tokens.length > 0 ? tokens.join(' ') : undefined;
    }

    function bindFieldDescription(el, descId) {
      if (!el || !descId) return;
      const merged = mergeDescribedBy(el.getAttribute('aria-describedby'), descId);
      if (merged) {
        el.setAttribute('aria-describedby', merged);
      }
    }

    function unbindFieldDescription(el, descId) {
      if (!el || !descId) return;
      const current = el.getAttribute('aria-describedby');
      if (!current) return;
      const remaining = current
        .trim()
        .split(/\\s+/)
        .filter((token) => token && token !== descId);
      if (remaining.length > 0) {
        el.setAttribute('aria-describedby', remaining.join(' '));
      } else {
        el.removeAttribute('aria-describedby');
      }
    }

    function setFieldError(el, errorId) {
      if (!el || !errorId) return;
      el.setAttribute('aria-invalid', 'true');
      bindFieldDescription(el, errorId);
    }

    function clearFieldError(el, errorId) {
      if (!el) return;
      el.removeAttribute('aria-invalid');
      if (errorId) {
        unbindFieldDescription(el, errorId);
      }
    }
  `;
}
