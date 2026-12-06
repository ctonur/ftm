// Test-only: runs integration files in reverse alphabetical order to detect order dependence.
const Sequencer = require('@jest/test-sequencer').default;
module.exports = class Reverse extends Sequencer {
  sort(tests) { return [...tests].sort((a, b) => b.path.localeCompare(a.path)); }
};
