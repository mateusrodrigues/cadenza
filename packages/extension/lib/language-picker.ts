import { WRITING_LANGUAGES, type WritingLanguage } from '@cadenza/shared';

type Info = (typeof WRITING_LANGUAGES)[number];

interface Group {
  base: string;
  /** The first variant, or the only one. */
  first: Info;
  all: Info[];
}

/** Languages grouped by base (English, Portuguese…), in the order the shared list gives them. */
function groups(): Group[] {
  const byBase = new Map<string, Group>();
  for (const l of WRITING_LANGUAGES) {
    const g = byBase.get(l.base);
    if (g) g.all.push(l);
    else byBase.set(l.base, { base: l.base, first: l, all: [l] });
  }
  return [...byBase.values()];
}

/** A bundled flag. Decorative: the language name next to it is the label. */
export function flag(country: string): HTMLImageElement {
  return Object.assign(document.createElement('img'), {
    className: 'flag',
    src: `/flags/${country.toLowerCase()}.svg`,
    alt: '',
    width: 20,
    height: 15,
    draggable: false,
  });
}

/**
 * "Languages you write in": one row per language with a checkbox, its flag and name, and for
 * languages with variants (English, Portuguese) a variant choice whose flag the row follows.
 * At least one language stays checked: the last one's checkbox refuses to uncheck. Changing the
 * variant of an unchecked language checks it, since that is what picking one means.
 */
export function languagePicker(
  container: HTMLElement,
  current: readonly WritingLanguage[],
  onChange: (languages: WritingLanguage[]) => void,
) {
  const all = groups();
  /** The chosen variant per base, remembered while a language is unchecked. */
  const variant = new Map<string, Info>();
  const checked = new Set<string>();
  for (const g of all) {
    const picked = g.all.find((l) => current.includes(l.id));
    variant.set(g.base, picked ?? g.first);
    if (picked) checked.add(g.base);
  }
  if (checked.size === 0 && all[0]) checked.add(all[0].base);

  const boxes = new Map<string, HTMLInputElement>();
  const value = () =>
    all.flatMap((g) => {
      const v = variant.get(g.base);
      return v && checked.has(g.base) ? [v.id] : [];
    });
  const sync = () => {
    for (const [base, box] of boxes) {
      box.checked = checked.has(base);
      // Not `disabled`: that greys the box out so it reads as unchecked, and drops it from the
      // tab order. It stays checked and focusable; unchecking it is refused below.
      const last = box.checked && checked.size === 1;
      if (last) box.setAttribute('aria-disabled', 'true');
      else box.removeAttribute('aria-disabled');
      box.title = last ? 'Cadenza needs at least one language.' : '';
    }
  };
  const commit = () => {
    sync();
    onChange(value());
  };

  const rows = all.map(({ base, first: fallback, all: group }) => {
    const first = variant.get(base) ?? fallback;
    const row = document.createElement('div');
    row.className = 'lang-row';
    const label = document.createElement('label');
    const box = Object.assign(document.createElement('input'), {
      type: 'checkbox',
      value: base,
    });
    boxes.set(base, box);
    box.addEventListener('change', () => {
      if (box.checked) checked.add(base);
      else if (checked.size > 1) checked.delete(base);
      else return sync(); // the last language: keep it checked
      commit();
    });
    const img = flag(first.flag);
    const name = Object.assign(document.createElement('span'), {
      className: 'lang-name',
      textContent: first.name,
    });
    label.append(box, img, name);
    row.append(label);

    if (group.length > 1) {
      const select = document.createElement('select');
      select.setAttribute('aria-label', `${first.name} variant`);
      select.append(
        ...group.map((l) => new Option(l.variant ?? l.name, l.id, false, l.id === first.id)),
      );
      select.addEventListener('change', () => {
        const chosen = group.find((l) => l.id === select.value);
        if (!chosen) return;
        variant.set(base, chosen);
        img.src = flag(chosen.flag).src;
        checked.add(base);
        commit();
      });
      row.append(select);
    }
    return row;
  });

  container.classList.add('lang-list');
  container.replaceChildren(...rows);
  sync();
}
