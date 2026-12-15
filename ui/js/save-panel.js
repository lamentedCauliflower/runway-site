// The Save panel: the User's Boards, each pressed when it holds the Image. A
// press Saves the Image there or removes it, at once; a new Board can be made
// while Saving. It is a panel (a modal `<dialog>`), so Escape closes it, Tab
// stays inside it, and the Save button gets the focus back.

import { api, asApiError } from './api.js';
import { asBoard, boardMade, myBoards } from './boards.js';
import { lookName } from './catalogue.js';
import { h } from './dom.js';
import { field, message, onSubmit } from './forms.js';
import { timer } from './loading.js';
import { isSaved, knownImage, onSave, toggleSave } from './marks.js';
import { open } from './panel.js';
import { saysOf } from './words.js';

/**
 * Opens the Save panel for an Image.
 *
 * @param {number} id
 * @param {HTMLElement | null} opener The Save button, which gets the focus back.
 * @returns {Promise<void>} Settled when the panel is closed.
 */
export async function openSave(id, opener) {
  const known = knownImage(id);
  if (!known) return;
  const image = known;

  /** @type {import('./boards.js').Board[]} */
  let boards = [];
  const list = h('ul', { class: 'choices boards-pick' }, [h('li', {}, [timer()])]);
  const saved = message();
  const named = field('A new Board', {
    name: 'name',
    required: true,
    maxlength: '100',
    autocomplete: 'off',
  });
  const made = message();
  made.node.id = `${named.input.id}-msg`;
  named.input.setAttribute('aria-describedby', made.node.id);
  named.input.addEventListener('input', () => named.input.removeAttribute('aria-invalid'));
  const form = h('form', { class: 'new-board' }, [
    named.nodes[0],
    h('span', { class: 'row-in' }, [
      named.input,
      h('button', { type: 'submit', class: 'btn' }, ['Make it and Save']),
    ]),
    made.node,
  ]);

  /** The list as it stands: a button for each Board, pressed when it holds the Image. */
  function draw() {
    if (!boards.length) {
      list.replaceChildren(h('li', { class: 'note' }, ['You have no Boards yet. Name one below.']));
      return;
    }
    list.replaceChildren(
      ...boards.map((board) =>
        h('li', {}, [
          h('button', { type: 'button', class: 'choice pick', 'data-board': String(board.id) }, [
            board.name,
          ]),
        ]),
      ),
    );
    press();
  }

  /** Sets each Board's pressed state as the store says, without redrawing the list. */
  function press() {
    for (const button of list.querySelectorAll('[data-board]')) {
      const board = Number(button.getAttribute('data-board'));
      button.setAttribute('aria-pressed', String(isSaved(image, board)));
    }
  }

  /** @param {Promise<string | undefined>} saving */
  async function tell(saving) {
    saved.say('');
    const failed = await saving;
    if (failed) saved.say(failed, true);
  }

  list.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-board]') : null;
    if (button) void tell(toggleSave(id, Number(button.getAttribute('data-board'))));
  });

  onSubmit(
    form,
    made,
    async () => {
      const name = named.input.value.trim();
      const board = asBoard(await api('POST', '/boards', { body: { name } }));
      boardMade(board);
      boards = [board, ...boards];
      named.input.value = '';
      draw();
      const failed = await toggleSave(id, board.id);
      if (failed) saved.say(failed, true);
      else made.say(`Made ${board.name}, and Saved to it.`);
    },
    (refusal) => {
      if (refusal.code !== 'board_name_taken' && refusal.code !== 'invalid_name') return;
      named.input.setAttribute('aria-invalid', 'true');
      named.input.focus();
    },
  );

  const life = new AbortController();
  onSave((saidId) => saidId === id && press(), life.signal);

  const panel = open({
    label: 'Save to Boards',
    content: [list, saved.node, form],
    opener,
    heading: `Save ${lookName(image)} by ${image.collection.designer.name} to`,
    closeLabel: 'Done',
    closeClass: 'btn',
  });
  myBoards().then(
    (found) => {
      boards = [...boards, ...found.filter((b) => !boards.some((mine) => mine.id === b.id))];
      draw();
      // The focus waited on the field while the Boards came; it goes to the first one, unless the User has begun to type.
      const first = list.querySelector('button');
      if (first && document.activeElement === named.input && !named.input.value) first.focus();
    },
    (error) => {
      list.replaceChildren(h('li', { class: 'err' }, [saysOf(asApiError(error))]));
    },
  );
  await panel.closed;
  life.abort();
}
