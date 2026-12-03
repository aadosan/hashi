/**
 * Presets (Anki deck option presets), the one place to manage them, like
 * "Manage note types": every preset with the decks using it; each opens the
 * preset editor (decks, options, rename / clone / delete). Reached from the
 * Decks screen header and from Settings.
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';
import { DEFAULT_CONFIG_ID } from '../../core/model/defaults.js';
import { toast, toastError } from '../components/toast.js';
import { promptDialog } from '../components/confirm.js';
import { listGroup, linkRow } from '../components/form-rows.js';

const t = strings.presets;

/** @param {import('../../app/context.js').AppContext} app */
export function presetsScreen(app) {
  const section = h(
    'section',
    { class: 'screen presets' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  build(app, section).catch(toastError);
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 */
async function build(app, section) {
  const { col } = app;
  const [presets, snap] = await Promise.all([col.listPresets(), col.snapshot()]);

  /** @param {import('../../core/model/types.js').DeckConfig & {usage: number}} p */
  const presetRow = (p) => {
    const decks = snap.decks
      .filter((d) => d.configId === p.id)
      .map((d) => d.name.replaceAll('::', ' › '))
      .sort((a, b) => a.localeCompare(b));
    // the Default preset is marked unless its name already says so
    const label =
      p.id === DEFAULT_CONFIG_ID && p.name.toLowerCase() !== t.isDefault.toLowerCase()
        ? `${p.name} · ${t.isDefault}`
        : p.name;
    return linkRow({
      label,
      hint: decks.length ? t.usedBy(decks.length, decks.join(', ')) : t.unused,
      href: `/presets/${p.id}`,
    });
  };

  mount(
    section,
    h(
      'div',
      { class: 'screen-header' },
      h(
        'a',
        { class: 'btn btn-text back-link', href: '/', 'data-link': true },
        `‹ ${strings.decks.title}`,
      ),
      h('h1', null, t.title),
    ),
    listGroup(null, presets.map(presetRow), { footer: t.footer }),
    listGroup(null, [
      linkRow({
        label: t.add,
        hint: t.addHint,
        onClick: async () => {
          const name = await promptDialog(t.name);
          if (name === null) return;
          try {
            const id = await col.addPreset(name);
            toast(t.added);
            app.navigate(`/presets/${id}`);
          } catch (e) {
            toastError(e);
          }
        },
      }),
    ]),
  );
}
