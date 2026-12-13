import { expect, it } from 'vitest';
import { changedPrompt, snapshotPrompt } from '../../src/pixflow/direct-prompt-context.js';

it('omits unavailable snapshot fields and clears a previously available snapshot on resume', () => {
  const parts = { instructions: 'Use the canvas', browser: { bricksOpeningSnapshot: undefined }, request: 'Build here' };
  const empty = snapshotPrompt(parts);
  expect(empty.context).toEqual({});
  const previous = snapshotPrompt({ ...parts, browser: { bricksOpeningSnapshot: { postId: 42 } } });
  expect(changedPrompt(parts, empty, previous)).toContain('"removed":["bricksOpeningSnapshot"]');
});
