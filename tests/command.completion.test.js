import * as commander from '../index.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const shells = ['bash', 'zsh', 'fish', 'powershell'];

function createProgram() {
  const program = new commander.Command('mycli');
  program
    .option('-v, --verbose', 'show extra output')
    .addOption(
      new commander.Option('-t, --target <name>', 'deployment target').choices([
        'dev',
        'production',
      ]),
    );
  program.command('deploy').alias('d').option('-f, --force', 'force deploy');
  return program;
}

describe('command completion generation', () => {
  test('generates scripts for supported shells including commands and options', () => {
    const program = createProgram();
    const scripts = shells.map((shell) => program.completion(shell));

    assert.ok(scripts.every((script) => /mycli/.test(script)));
    assert.ok(scripts.every((script) => /deploy/.test(script)));
    assert.ok(scripts.every((script) => /--verbose/.test(script)));
    assert.ok(scripts.every((script) => /--target/.test(script)));
    assert.ok(scripts.every((script) => /--force/.test(script)));
  });

  test('includes aliases and fixed option choices', () => {
    const program = createProgram();
    const scripts = shells.map((shell) => program.completion(shell));

    assert.ok(scripts.every((script) => /dev/.test(script)));
    assert.ok(scripts.every((script) => /production/.test(script)));
    assert.ok(scripts.every((script) => /:d/.test(script)));
  });

  test('uses the current option list so removed options do not reappear', () => {
    const program = new commander.Command('mycli');
    program.addOption(new commander.Option('--old-flag'));
    assert.match(program.completion('bash'), /--old-flag/);

    program.options.splice(0, program.options.length);
    const script = program.completion('bash');
    assert.doesNotMatch(script, /--old-flag/);
  });

  test('picks up newly added commands on the next generation', () => {
    const program = new commander.Command('mycli');
    const before = program.completion('bash');
    assert.doesNotMatch(before, /new-command/);

    program.command('new-command').option('--new-flag');
    const after = program.completion('bash');
    assert.match(after, /new-command/);
    assert.match(after, /--new-flag/);
  });

  test('does not embed descriptions or help text', () => {
    const program = new commander.Command('mycli');
    program.description('DESCRIPTION_SENTINEL '.repeat(500));
    program.command('deploy').description('COMMAND_SENTINEL '.repeat(500));

    const script = program.completion('bash');
    assert.doesNotMatch(script, /DESCRIPTION_SENTINEL/);
    assert.doesNotMatch(script, /COMMAND_SENTINEL/);
  });

  test('supports the exported generator and explicit executable name', () => {
    const program = createProgram();
    const script = commander.generateCompletion(program, {
      shell: 'bash',
      executable: 'other-cli',
    });
    assert.match(script, /other-cli/);
    assert.doesNotMatch(script, /complete -o default -F _mycli_completion/);
  });

  test('keeps generated scripts within the size limit', () => {
    const program = new commander.Command('large-cli');
    for (let i = 0; i < 5000; i++) {
      program.command(`command-${i}`).option(`--option-${i} <value>`);
    }

    const sizes = shells.map((shell) =>
      Buffer.byteLength(program.completion(shell)),
    );
    assert.ok(
      sizes.every((size) => size <= commander.MAX_COMPLETION_BYTES),
      `completion sizes exceeded limit: ${sizes.join(', ')}`,
    );
  });

  test('generates a completion script quickly', () => {
    const program = new commander.Command('large-cli');
    for (let i = 0; i < 2000; i++) {
      program.command(`command-${i}`).option(`--option-${i} <value>`);
    }

    const start = performance.now();
    const script = program.completion('bash');
    const elapsed = performance.now() - start;
    assert.ok(script.length > 0);
    assert.ok(elapsed < 200, `completion generation took ${elapsed}ms`);
  });

  test('rejects an unsupported shell', () => {
    const program = new commander.Command('mycli');
    assert.throws(
      () => program.completion('unknown-shell'),
      /Unsupported completion shell/,
    );
  });
});
