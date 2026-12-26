/**
 * Runs inside pages, in a JavaScript world of its own: it sees the same page, but the page can't see
 * or change it. Kept as text, because the engine's build would rewrite a function.
 */
export const PAGE_SCRIPT = String.raw`(() => {
  if (globalThis.pv) return;
  const USES = 'a[href],button,input,select,textarea,summary,[contenteditable=""],[contenteditable="true"],[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[role=textbox],[role=combobox],[onclick]';
  const tidy = (s, max) => (s || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const all = (root, out = []) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.matches(USES)) out.push(el);
      if (el.shadowRoot) all(el.shadowRoot, out);
    }
    return out;
  };
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    return el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
  };
  const typeOf = (el) => (el.tagName === 'INPUT' ? el.type : '');
  const kindOf = (el) => {
    const role = el.getAttribute('role');
    const t = typeOf(el);
    if (el.tagName === 'SELECT') return 'choice';
    if (t === 'checkbox' || t === 'radio' || role === 'checkbox' || role === 'switch' || role === 'radio') return 'check';
    if (el.tagName === 'TEXTAREA' || el.isContentEditable || role === 'textbox') return 'field';
    if (el.tagName === 'INPUT' && !['button', 'submit', 'reset', 'image', 'color', 'range', 'file', 'hidden'].includes(t)) return 'field';
    if (el.tagName === 'A' && el.href && !role) return 'link';
    return 'button';
  };
  const nameOf = (el) => {
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && el.getRootNode().getElementById?.(id)?.textContent).filter(Boolean).join(' ');
    const label = el.labels && [...el.labels].map((l) => l.innerText).join(' ');
    const own = el.tagName === 'SELECT' || kindOf(el) === 'field' ? '' : el.innerText;
    const value = ['submit', 'button', 'reset'].includes(typeOf(el)) ? el.value || typeOf(el) : '';
    const picture = el.querySelector && el.querySelector('img[alt],svg[aria-label],svg title');
    return tidy(el.getAttribute('aria-label') || by || label || own || value || el.getAttribute('placeholder') || el.title || el.alt || (picture && (picture.alt || picture.getAttribute('aria-label') || picture.textContent)) || el.name, 120);
  };
  /** Only the person may fill these in. */
  const secret = (el) => typeOf(el) === 'password' || /^(cc-|one-time-code|current-password|new-password)/.test(el.autocomplete || '');
  /** A form that only looks something up: it sends nothing but an address. */
  const lookup = (form) => !!form && form.method === 'get' && ![...form.elements].some(secret);
  const isSubmit = (el) => !!el.form && (typeOf(el) === 'submit' || typeOf(el) === 'image' || (el.tagName === 'BUTTON' && el.type === 'submit'));
  /** Follows a link or sends a search, as opposed to doing something. */
  const plain = (el) => {
    if (kindOf(el) === 'link') return /^https?:/.test(el.href) && !el.hasAttribute('download');
    if (kindOf(el) === 'check') return !!el.form;
    return isSubmit(el) && !el.hasAttribute('formmethod') && lookup(el.form);
  };
  const info = (el) => ({
    kind: kindOf(el),
    name: nameOf(el),
    plain: plain(el),
    secret: secret(el),
    enterPlain: lookup(el.form),
    ...(kindOf(el) === 'field' && !secret(el) ? { value: tidy(el.value ?? el.innerText, 80) } : {}),
    ...(kindOf(el) === 'check' ? { value: el.checked || el.getAttribute('aria-checked') === 'true' ? 'on' : 'off' } : {}),
    ...(el.tagName === 'SELECT' ? { value: tidy(el.selectedOptions[0]?.label, 80), options: [...el.options].slice(0, 40).map((o) => tidy(o.label, 80)) } : {}),
    ...(kindOf(el) === 'link' ? { href: el.href.slice(0, 300) } : {}),
  });
  const css = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && parts.length < 8; e = e.parentElement) {
      if (e.id && /^[A-Za-z][\w-]*$/.test(e.id) && !/\d{4,}/.test(e.id)) {
        parts.unshift('#' + e.id);
        break;
      }
      const same = e.parentElement ? [...e.parentElement.children].filter((c) => c.tagName === e.tagName) : [e];
      parts.unshift(e.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(e) + 1) + ')' : ''));
    }
    return parts.join(' > ');
  };
  const pv = {
    list: [],
    changes: 0,
    look(find) {
      const words = tidy(find, 100).toLowerCase();
      this.list = all(document).filter((el) => shown(el) && typeOf(el) !== 'file' && !el.disabled);
      const items = this.list.map((el, ref) => ({ ref, ...info(el) })).filter((i) => i.name || i.kind === 'field' || i.kind === 'choice');
      const text = (document.body?.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n');
      return {
        url: location.href,
        title: tidy(document.title, 200),
        items: words ? items.filter((i) => (i.name + ' ' + (i.value || '')).toLowerCase().includes(words)) : items,
        text: words ? text.split('\n').filter((l) => l.toLowerCase().includes(words)).join('\n') : text,
        signIn: this.list.some((el) => typeOf(el) === 'password'),
      };
    },
    /** What a recorded target is now: by its place if it still says the same, else by what it says. */
    find(t) {
      let el = null;
      try {
        el = t.css ? document.querySelector(t.css) : null;
      } catch {}
      if (t.kind === 'text') return el ? this.list.push(el) - 1 : -1;
      const same = (e) => kindOf(e) === t.kind && nameOf(e) === t.name;
      if (!el || !same(el) || !shown(el)) {
        const found = t.name ? all(document).filter((e) => same(e) && shown(e)) : [];
        // Two that say the same: guessing could press the wrong one.
        el = found.length === 1 ? found[0] : null;
      }
      return el ? this.list.push(el) - 1 : -1;
    },
    info(ref) {
      const el = this.list[ref];
      return el && el.isConnected ? info(el) : null;
    },
    text(ref) {
      return (this.list[ref]?.innerText || '').trim();
    },
    /** Where to press, or what is in the way. */
    async point(ref) {
      const el = this.list[ref];
      const tab = el.closest('a[target]') || (isSubmit(el) && el.form);
      if (tab && tab.target) tab.target = '_self';
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => r()));
      const box = [...el.getClientRects()].find((r) => r.width > 0 && r.height > 0);
      if (!box) return { covered: 'It is hidden.' };
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const root = el.getRootNode();
      const top = (root.elementFromPoint ? root : document).elementFromPoint(x, y);
      if (top && top !== el && !el.contains(top) && !top.contains(el) && ![...(el.labels || [])].some((l) => l.contains(top))) return { covered: 'Something is in front of it: ' + (nameOf(top) || tidy(top.innerText, 80) || top.tagName.toLowerCase()) };
      return { x, y };
    },
    focus(ref) {
      const el = this.list[ref];
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      el.focus();
      if (el.select) el.select();
      else getSelection().selectAllChildren(el);
      return el.getRootNode().activeElement === el;
    },
    choose(ref, wanted) {
      const el = this.list[ref];
      const w = tidy(wanted, 500).toLowerCase();
      const o = [...el.options].find((o) => tidy(o.label, 500).toLowerCase() === w) || [...el.options].find((o) => o.value.toLowerCase() === w);
      if (!o) return false;
      el.value = o.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    down() {
      const before = scrollY;
      scrollBy({ top: innerHeight * 0.9, behavior: 'instant' });
      return scrollY > before;
    },
  };
  globalThis.pv = pv;
  const watch = () => document.documentElement && new MutationObserver(() => pv.changes++).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  watch() ?? document.addEventListener('readystatechange', watch, { once: true });

  // Recording: only what the person really does (isTrusted), and never what they type into a password field.
  if (typeof pvRecord !== 'function' || window !== top) return;
  const tell = (event) => pvRecord(JSON.stringify(event));
  const target = (el) => ({ css: css(el), kind: kindOf(el), name: nameOf(el) });
  const usable = (e) => e.composedPath().find((n) => n.nodeType === 1 && n.matches(USES));
  let picking = false;
  pv.pick = (on) => void (picking = on);
  const typed = new WeakMap();
  const field = (el, enter) => {
    if (secret(el)) return tell({ do: 'secret' });
    const text = el.value ?? el.innerText;
    if (!enter && typed.get(el) === text) return;
    typed.set(el, text);
    tell({ do: 'type', target: target(el), text, enter });
  };
  addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    if (picking) {
      e.preventDefault();
      e.stopImmediatePropagation();
      picking = false;
      const el = e.composedPath()[0];
      return tell({ do: 'read', target: { css: css(el), kind: 'text', name: tidy(el.innerText, 60) } });
    }
    const el = usable(e);
    // Enter in a form also "clicks" its button; that has no pointer.
    if (!el || e.detail === 0 && isSubmit(el)) return;
    const kind = kindOf(el);
    if (kind !== 'field' && kind !== 'choice' && typeOf(el) !== 'file') tell({ do: 'click', target: target(el) });
  }, true);
  addEventListener('change', (e) => {
    const el = e.target;
    if (!e.isTrusted || !el.matches) return;
    if (el.tagName === 'SELECT') tell({ do: 'choose', target: target(el), option: tidy(el.selectedOptions[0]?.label, 500) });
    else if (kindOf(el) === 'field') field(el, false);
  }, true);
  addEventListener('focusout', (e) => e.isTrusted && e.target.isContentEditable && field(e.target, false), true);
  addEventListener('keydown', (e) => {
    const el = e.composedPath()[0];
    if (e.isTrusted && e.key === 'Enter' && !e.isComposing && el.tagName === 'INPUT' && kindOf(el) === 'field') field(el, true);
  }, true);
})()`;
