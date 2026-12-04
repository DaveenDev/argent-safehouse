// The Mission Board write verbs, shared by bin/board.mjs (command line) and wire/board-routes.mjs (the Ops Room), so
// both change a board the same way. applyVerb changes the parsed board through bin/board-lib.mjs and returns what to say.
import { addPhase, addItem, editItem, setStatus, setPriority, addNote, moveItem, followUp, findItem } from './board-lib.mjs';

const EM = String.fromCharCode(0x2014);

export class UsageError extends Error {}

const needId = (v, usage) => { if (!v) throw new UsageError(`usage: argent board ${usage}`); return v.toUpperCase(); };
const needText = (words, usage) => { if (!words.length) throw new UsageError(`usage: argent board ${usage}`); return words.join(' '); };
export const needInt = (v, what, min) => {
  if (!/^\d+$/.test(String(v)) || Number(v) < min) throw new UsageError(`${what} must be a whole number of at least ${min}, not "${v}"`);
  return Number(v);
};

/** One write verb: changes the board through the library, returns the lines to print. */
export function applyVerb(board, verb, args, flags) {
  switch (verb) {
    case 'add-phase': {
      const name = needText(args, 'add-phase <name>');
      const n = addPhase(board, name);
      return [`added Phase ${n} ${EM} ${name}`];
    }
    case 'add': {
      if (args.length < 2) throw new UsageError('usage: argent board add <phase> <title> [--priority P] [--depends ID,ID] [--parent ID] [--status S] [--note TEXT]');
      const phase = needInt(args[0], 'phase', 0);
      const fields = { title: args.slice(1).join(' ') };
      if (flags.priority !== undefined) fields.priority = flags.priority.toLowerCase();
      if (flags.depends !== undefined) fields.depends_on = flags.depends.toUpperCase();
      if (flags.parent !== undefined) fields.parent = flags.parent.toUpperCase();
      if (flags.status !== undefined) fields.status = flags.status.toUpperCase();
      if (flags.note !== undefined) fields.notes = flags.note;
      const id = addItem(board, phase, fields);
      return [`added ${id} to Phase ${phase}: ${fields.title.trim()}`];
    }
    case 'edit': {
      const id = needId(args[0], 'edit <id> <title>');
      const it = editItem(board, id, { title: needText(args.slice(1), 'edit <id> <title>') });
      return [`${id} is now titled: ${it.title}`];
    }
    case 'move': {
      const id = needId(args[0], 'move <id> [--phase N] [--index I]');
      if (flags.phase === undefined && flags.index === undefined) throw new UsageError('usage: argent board move <id> [--phase N] [--index I] (give at least one)');
      const opts = {};
      if (flags.phase !== undefined) opts.phase = needInt(flags.phase, '--phase', 0);
      if (flags.index !== undefined) opts.index = needInt(flags.index, '--index', 1) - 1;
      moveItem(board, id, opts);
      const p = board.phases.find((ph) => ph.items.some((it) => it.id === id));
      return [`moved ${id} to Phase ${p.number}, position ${p.items.findIndex((it) => it.id === id) + 1}`];
    }
    case 'status': {
      const id = needId(args[0], 'status <id> <STATUS>');
      if (!args[1]) throw new UsageError('usage: argent board status <id> <STATUS>');
      setStatus(board, id, args[1].toUpperCase());
      return [`${id} is now ${args[1].toUpperCase()}`];
    }
    case 'done': {
      const id = needId(args[0], 'done <id> [--evidence TEXT]');
      setStatus(board, id, 'DONE');
      if (flags.evidence !== undefined) addNote(board, id, flags.evidence);
      return [`${id} is now DONE${flags.evidence !== undefined ? ' (evidence noted)' : ''}`];
    }
    case 'reopen': {
      const id = needId(args[0], 'reopen <id> [--reason TEXT]');
      setStatus(board, id, 'READY');
      if (flags.reason !== undefined) addNote(board, id, `reopened: ${flags.reason}`);
      return [`${id} is now READY`, `hint: new work found after an item is done is usually a follow-up: argent board follow-up ${id} <title>`];
    }
    case 'priority': {
      const id = needId(args[0], 'priority <id> <P>');
      if (!args[1]) throw new UsageError('usage: argent board priority <id> <P>');
      setPriority(board, id, args[1].toLowerCase());
      return [`${id} priority is now ${args[1].toLowerCase()}`];
    }
    case 'note': {
      const id = needId(args[0], 'note <id> <text>');
      addNote(board, id, needText(args.slice(1), 'note <id> <text>'));
      return [`added a note to ${id}`];
    }
    case 'follow-up': {
      const parent = needId(args[0], 'follow-up <id> <title> [--priority P]');
      const fields = { title: needText(args.slice(1), 'follow-up <id> <title> [--priority P]') };
      if (flags.priority !== undefined) fields.priority = flags.priority.toLowerCase();
      const id = followUp(board, parent, fields);
      return [`added ${id} (follow-up of ${parent}): ${findItem(board, id).title}`];
    }
    default:
      throw new UsageError(`unknown verb "${verb}". Try argent board help`);
  }
}
