// A Board: its Saves, newest first, in both views. From here the User renames
// it, deletes it after a confirmation, and removes a Save, with an undo in the
// dock. A Board holding an Image runway has Hidden counts it, and says so.

import { api, asApiError } from '../api.js';
import { asBoard, boardDeleted, boardRenamed, freshBoards } from '../boards.js';
import { asImagesPage, lookName } from '../catalogue.js';
import { h } from '../dom.js';
import { field, message, onSubmit } from '../forms.js';
import { say, sayOnArrival } from '../frame.js';
import { imageList } from '../image-list.js';
import { isSaved, onSave, toggleSave } from '../marks.js';
import { confirmPanel, open } from '../panel.js';
import { navigate } from '../router.js';
import { door, SITE, saysOf } from '../words.js';
import { savesOf } from './boards.js';

/**
 * The page of a Board that is not there, or is another User's.
 *
 * @param {import('../api.js').ApiError | null} [failure]
 */
function missing(failure = null) {
  return door('Not found', [
    h('p', { class: 'lead' }, [
      failure ? saysOf(failure) : 'There’s nothing here: it doesn’t exist, or it isn’t yours.',
    ]),
    h('p', { class: 'acts' }, [h('a', { class: 'btn go', href: '/boards' }, ['Open your Boards'])]),
  ]);
}

/**
 * What the Board page keeps for Back: its list, and how many Saves the Board held when the User left.
 *
 * @typedef {object} BoardSnapshot
 * @property {number} total
 * @property {unknown} list
 */

/** @param {unknown} value @returns {value is BoardSnapshot} */
const isBoardSnapshot = (value) =>
  typeof value === 'object' &&
  value !== null &&
  'total' in value &&
  typeof value.total === 'number' &&
  'list' in value;

/**
 * The Board page: its Saves in a list of the two views, under its name and count.
 *
 * @param {import('../router.js').Context} context
 * @returns {Promise<import('../router.js').Page>}
 */
export async function boardPage({ match, restored }) {
  const id = Number(match[1]);
  const board = (await freshBoards()).find((mine) => mine.id === id);
  // The API has no read of one Board: a Board missing from the list is not the User's, or was deleted.
  if (!board) return missing();

  let { name } = board;
  let total = board.save_count;
  // A list drawn again from what the User left is true only while the Board holds as many Saves:
  // one made or lost since would show as a false Hidden ghost, so the list loads afresh.
  const again = isBoardSnapshot(restored) && restored.total === total ? restored.list : undefined;

  const title = h('span', { class: 'yours-type name' }, [name]);
  const count = h('span', { class: 'n' }, [savesOf(total)]);
  const rename = h('button', { type: 'button', class: 'btn rename' }, ['Rename']);
  const remove = h('button', { type: 'button', class: 'btn delete' }, ['Delete this Board']);

  /** @param {number} shown */
  const hiddenNote = (shown) => {
    const hidden = total - shown;
    const one = hidden === 1;
    return `${one ? 'One more Save is' : `${hidden} more Saves are`} on this Board, but the catalogue has taken ${one ? 'that Image' : 'those Images'} out for now. ${one ? 'It comes' : 'They come'} back here if the catalogue puts ${one ? 'it' : 'them'} back.`;
  };

  const list = imageList({
    load: async (cursor) =>
      asImagesPage(await api('GET', `/boards/${id}/saves`, { query: { cursor } })),
    empty: (shown) =>
      total > shown
        ? hiddenNote(shown)
        : {
            title: 'An empty Board',
            text: `Save an Image to ${name} from the Feed or any list, and it shows up here.`,
          },
    end: (shown) => (total > shown ? hiddenNote(shown) : 'That’s every Save on this Board.'),
    badLink: { href: `/boards/${id}`, text: 'Open the Board from its newest Save' },
    holds: {
      is: (image) => isSaved(image, id),
      on: onSave,
      left: (image) => `${lookName(image)} by ${image.collection.designer.name} left ${name}.`,
      again: 'Put it back',
      restore: (imageId) => void toggleSave(imageId, id),
    },
    onCount(by) {
      total += by;
      count.textContent = savesOf(total);
    },
    ghosts: (shown) => total - shown,
    restored: again,
  });

  /** Asks for a new name in a panel, and renames the Board. */
  function renaming() {
    const named = field('Name', {
      name: 'name',
      required: true,
      maxlength: '100',
      autocomplete: 'off',
      value: name,
    });
    const msg = message();
    msg.node.id = `${named.input.id}-msg`;
    named.input.setAttribute('aria-describedby', msg.node.id);
    named.input.addEventListener('input', () => named.input.removeAttribute('aria-invalid'));
    const form = h('form', {}, [
      named.nodes[0],
      h('span', { class: 'row-in' }, [
        named.input,
        h('button', { type: 'submit', class: 'btn' }, ['Rename']),
      ]),
      msg.node,
    ]);
    const panel = open({
      label: 'Rename the Board',
      heading: `Rename ${name}`,
      content: [form],
      opener: rename,
    });
    onSubmit(
      form,
      msg,
      async () => {
        const renamed = asBoard(
          await api('PATCH', `/boards/${id}`, { body: { name: named.input.value.trim() } }),
        );
        name = renamed.name;
        boardRenamed(renamed);
        title.textContent = name;
        list.refresh();
        document.title = `${name} · ${SITE}`;
        panel.dialog.close();
      },
      (refusal) => {
        if (refusal.code !== 'board_name_taken' && refusal.code !== 'invalid_name') return;
        named.input.setAttribute('aria-invalid', 'true');
        named.input.focus();
      },
    );
  }

  /** Asks first, then deletes the Board and goes to My Boards. */
  async function deleting() {
    const saves =
      total === 0
        ? 'It has no Saves.'
        : `${total === 1 ? 'Its one Save goes' : `Its ${total} Saves go`} with it, for good. The Images stay Liked, and stay on your other Boards.`;
    const sure = await confirmPanel({
      title: `Delete ${name}?`,
      text: `${saves} This can’t be undone.`,
      yes: 'Delete it',
      no: 'Keep it',
    });
    if (!sure) return;
    try {
      await api('DELETE', `/boards/${id}`);
    } catch (error) {
      say(`${name} isn’t deleted. ${saysOf(asApiError(error))}`);
      return;
    }
    boardDeleted();
    sayOnArrival(`${name} is deleted.`);
    navigate('/boards', { replace: true });
  }

  rename.addEventListener('click', renaming);
  remove.addEventListener('click', () => void deleting());

  return {
    title: name,
    node: h('div', { class: 'page board' }, [
      h('header', { class: 'head' }, [
        h('h1', { class: 'huge', tabindex: '-1' }, [title]),
        h('p', { class: 'sub' }, [count, ', newest first. Only you see this Board.']),
        h('p', { class: 'tools' }, [rename, remove]),
      ]),
      list.node,
    ]),
    line: list.line,
    dispose: list.dispose,
    save: () => ({ total, list: list.save() }),
    attached: list.attached,
    restoreFocus: list.restoreFocus,
  };
}
