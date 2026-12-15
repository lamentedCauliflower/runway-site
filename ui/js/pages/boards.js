// My Boards: every Board of the User, the one Saved to last first, each with
// its name, its Save count and its Cover; and a field to make a new one.

import { api } from '../api.js';
import { asBoard, boardMade, freshBoards } from '../boards.js';
import { h } from '../dom.js';
import { field, message, onSubmit } from '../forms.js';
import { sayOnArrival } from '../frame.js';
import { bigWords } from '../list-tail.js';
import { navigate } from '../router.js';
import { thumb } from '../thumb.js';

/** @param {number} count */
export const savesOf = (count) => `${count} Save${count === 1 ? '' : 's'}`;

/**
 * The My Boards page.
 *
 * @returns {Promise<import('../router.js').Page>}
 */
export async function boardsPage() {
  const boards = await freshBoards();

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
      h('button', { type: 'submit', class: 'btn' }, ['Make it']),
    ]),
    made.node,
  ]);
  onSubmit(
    form,
    made,
    async () => {
      const board = asBoard(
        await api('POST', '/boards', { body: { name: named.input.value.trim() } }),
      );
      boardMade(board);
      sayOnArrival(`Made ${board.name}.`);
      navigate('/boards', { replace: true });
    },
    (refusal) => {
      if (refusal.code !== 'board_name_taken' && refusal.code !== 'invalid_name') return;
      named.input.setAttribute('aria-invalid', 'true');
      named.input.focus();
    },
  );

  const node = h('div', { class: 'page boards-page' }, [
    h('header', { class: 'head' }, [
      h('h1', { class: 'huge', tabindex: '-1' }, [h('span', { class: 'yours-type' }, ['Boards'])]),
      h('p', { class: 'sub' }, ['The one Saved to last comes first. Only you see them.']),
      form,
    ]),
  ]);
  if (boards.length) {
    node.append(
      h(
        'ol',
        { class: 'boards' },
        boards.map((board) =>
          h('li', {}, [
            h('a', { class: 'tile', href: `/boards/${board.id}` }, [
              thumb(board.cover),
              h('span', { class: 'name' }, [board.name]),
              h('span', { class: 'count' }, [savesOf(board.save_count)]),
            ]),
          ]),
        ),
      ),
    );
  } else {
    node.append(bigWords('No Boards yet', 'Name one above, or make one while you Save an Image.'));
  }
  return { title: 'Boards', node };
}
