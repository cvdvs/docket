// A task's note is plain text. Docket reads two things out of it:
//   a line that starts with "- " is a step you can cross off ("- [x] " once it's done)
//   a line that starts with "#", or a short line that ends in ":", is a section heading
// Every other line is text. The note stays readable as it is, in any editor.

const STEP = /^(\s*)[-*]\s+(?:\[([ xX])\]\s*)?(\S.*)$/;
const HEAD = /^\s*#{1,6}\s+(\S.*)$/;
const lines = (note) => String(note || '').replace(/\r\n?/g, '\n').split('\n');

// The note as a list of {type: 'step' | 'head' | 'text', text}. A step also carries
// `done` and `line`, the line it sits on, which is what toggleStep takes.
export function noteParts(note) {
  const out = [];
  lines(note).forEach((raw, line) => {
    const text = raw.trim();
    if (!text) return;
    const step = STEP.exec(raw);
    if (step) { out.push({ type: 'step', text: step[3].trim(), done: Boolean(step[2] && step[2] !== ' '), line }); return; }
    const head = HEAD.exec(raw);
    if (head) out.push({ type: 'head', text: head[1].trim() });
    else if (text.length <= 60 && text.endsWith(':') && text.length > 1) out.push({ type: 'head', text: text.slice(0, -1).trim() });
    else out.push({ type: 'text', text });
  });
  return out;
}

// How many steps there are and how many are crossed off, or null for a note without steps.
export function noteProgress(note) {
  const steps = noteParts(note).filter((p) => p.type === 'step');
  return steps.length ? { done: steps.filter((p) => p.done).length, total: steps.length } : null;
}

// The note with the step on that line crossed off, or opened again. Every other line
// comes back untouched; a line that isn't a step changes nothing.
export function toggleStep(note, line) {
  const all = lines(note);
  const step = STEP.exec(all[line] ?? '');
  if (!step) return String(note || '');
  const done = Boolean(step[2] && step[2] !== ' ');
  all[line] = `${step[1]}- [${done ? ' ' : 'x'}] ${step[3]}`;
  return all.join('\n');
}
