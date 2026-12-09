/**
 * Maximum size of a generated completion script in bytes.
 */
export const MAX_COMPLETION_BYTES = 200 * 1000;

/**
 * Shells with built-in completion script generators.
 */
export const SUPPORTED_COMPLETION_SHELLS = [
  'bash',
  'zsh',
  'fish',
  'powershell',
];

const SHELL_ALIASES = new Map([
  ['bash', 'bash'],
  ['sh', 'bash'],
  ['zsh', 'zsh'],
  ['fish', 'fish'],
  ['powershell', 'powershell'],
  ['pwsh', 'powershell'],
]);

/**
 * Generate a static shell completion script for a Commander command tree.
 *
 * @param {import('./command.js').Command} command
 * @param {(string | object)} [shellOrOptions]
 * @param {object} [maybeOptions]
 * @returns {string}
 */
export function generateCompletion(
  command,
  shellOrOptions = 'bash',
  maybeOptions = {},
) {
  const options = normalizeOptions(shellOrOptions, maybeOptions);
  const shell = normalizeShell(options.shell || 'bash');
  const spec = buildCompletionSpec(command, options);
  const maxBytes = normalizeMaxBytes(options.maxBytes);
  const script = renderWithinLimit(spec, shell, maxBytes);
  if (Buffer.byteLength(script) <= maxBytes) return script;
  // Only reachable for pathological names or helpers larger than the cap.
  return script.slice(0, maxBytes);
}

/**
 * Alias for `generateCompletion`.
 *
 * @param {import('./command.js').Command} command
 * @param {(string | object)} [shellOrOptions]
 * @param {object} [options]
 * @returns {string}
 */
export function completion(command, shellOrOptions, options) {
  return generateCompletion(command, shellOrOptions, options);
}

export function generateBashCompletion(command, options = {}) {
  return generateCompletion(command, { ...options, shell: 'bash' });
}

export function generateZshCompletion(command, options = {}) {
  return generateCompletion(command, { ...options, shell: 'zsh' });
}

export function generateFishCompletion(command, options = {}) {
  return generateCompletion(command, { ...options, shell: 'fish' });
}

export function generatePowerShellCompletion(command, options = {}) {
  return generateCompletion(command, { ...options, shell: 'powershell' });
}

/**
 * Escape a value for use inside a shell single-quoted string.
 *
 * @param {string} value
 * @param {string} shell
 * @returns {string}
 */
function quote(value, shell) {
  value = String(value);
  if (shell === 'powershell') {
    return `'${value.replace(/'/g, "''")}'`;
  }
  if (shell === 'fish') {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function normalizeOptions(shellOrOptions, maybeOptions) {
  if (typeof shellOrOptions === 'string') {
    return { ...maybeOptions, shell: shellOrOptions };
  }
  if (shellOrOptions && typeof shellOrOptions === 'object') {
    return { ...shellOrOptions, ...maybeOptions };
  }
  return { ...maybeOptions };
}

function normalizeShell(shell) {
  const normalized = SHELL_ALIASES.get(String(shell).toLowerCase());
  if (!normalized) {
    throw new Error(
      `Unsupported completion shell '${shell}'. Supported shells are: ${SUPPORTED_COMPLETION_SHELLS.join(', ')}`,
    );
  }
  return normalized;
}

function normalizeMaxBytes(maxBytes) {
  if (maxBytes === undefined || maxBytes === null) return MAX_COMPLETION_BYTES;
  const value = Number(maxBytes);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error('maxBytes must be a non-negative number');
  }
  return Math.floor(value);
}

function buildCompletionSpec(command, options) {
  if (
    !command ||
    typeof command !== 'object' ||
    !Array.isArray(command.options)
  ) {
    throw new Error('Expected a Commander Command to generate completions');
  }

  const executable = options.executable || command.name() || 'command';
  const records = [];
  const seen = new Set();

  const visit = (
    cmd,
    parentPath,
    inheritedOptions,
    parentIndex,
    isRoot = false,
  ) => {
    if (seen.has(cmd)) return;
    seen.add(cmd);

    const path = isRoot
      ? ''
      : parentPath
        ? `${parentPath} ${cmd.name()}`
        : cmd.name();
    const optionEntries = mergeOptions(inheritedOptions, visibleOptions(cmd));
    const record = {
      index: records.length,
      parentPath: parentPath || '',
      path,
      command: cmd,
      names: visibleNames(cmd),
      options: optionEntries,
      arguments: visibleArguments(cmd),
      children: [],
    };
    records.push(record);
    if (parentIndex !== undefined) {
      records[parentIndex].children.push(record.index);
    }

    for (const child of visibleCommands(cmd)) {
      visit(child, path, optionEntries, record.index);
    }
  };

  visit(command, '', [], undefined, true);

  return { executable: String(executable), records };
}

function visibleNames(command) {
  const names = [command.name(), ...command.aliases()].filter(Boolean);
  return [...new Set(names)];
}

function visibleCommands(command) {
  const commands = command.commands.filter((child) => !child._hidden);
  const helpCommand =
    typeof command._getHelpCommand === 'function'
      ? command._getHelpCommand()
      : null;
  if (helpCommand && !helpCommand._hidden && !commands.includes(helpCommand)) {
    commands.push(helpCommand);
  }
  return commands;
}

function visibleOptions(command) {
  const options = command.options.filter((option) => !option.hidden);
  const helpOption =
    typeof command._getHelpOption === 'function'
      ? command._getHelpOption()
      : null;
  if (!helpOption || helpOption.hidden) return options;

  const shortInUse =
    helpOption.short &&
    options.some((option) => option.short === helpOption.short);
  const longInUse =
    helpOption.long &&
    options.some((option) => option.long === helpOption.long);

  if (!shortInUse && !longInUse) {
    options.push(helpOption);
  } else if (helpOption.long && !longInUse) {
    options.push(command.createOption(helpOption.long, helpOption.description));
  } else if (helpOption.short && !shortInUse) {
    options.push(
      command.createOption(helpOption.short, helpOption.description),
    );
  }
  return options;
}

function mergeOptions(inheritedOptions, localOptions) {
  const entries = [];
  const usedFlags = new Set();

  for (const option of [...inheritedOptions, ...localOptions]) {
    const flags = [option.short, option.long].filter(
      (flag) => flag && !usedFlags.has(flag),
    );
    if (flags.length === 0) continue;
    flags.forEach((flag) => usedFlags.add(flag));
    entries.push({
      flags,
      takesValue: !!(option.required || option.optional),
      choices:
        option.argChoices && option.argChoices.length
          ? option.argChoices.slice()
          : null,
    });
  }
  return entries;
}

function visibleArguments(command) {
  return command.registeredArguments.map((argument) => ({
    choices:
      argument.argChoices && argument.argChoices.length
        ? argument.argChoices.slice()
        : null,
    variadic: argument.variadic,
  }));
}

function includedRecords(spec, limit) {
  return spec.records.slice(
    0,
    Math.max(0, Math.min(limit, spec.records.length)),
  );
}

function childNames(spec, record, limit) {
  return record.children
    .filter((index) => index < limit)
    .flatMap((index) => spec.records[index].names);
}

function flattenFlags(record) {
  return record.options.flatMap((option) => option.flags);
}

function valueFlags(record) {
  return record.options
    .filter((option) => option.takesValue)
    .flatMap((option) => option.flags);
}

function choiceEntries(record) {
  return record.options
    .filter((option) => option.choices)
    .map((option) => ({ flags: option.flags, choices: option.choices }));
}

function renderWithinLimit(spec, shell, maxBytes) {
  const render = (renderSpec, limit) => renderScript(shell, renderSpec, limit);
  let fullBytes;
  {
    const full = render(spec, spec.records.length);
    fullBytes = Buffer.byteLength(full);
    if (fullBytes <= maxBytes) return full;
  }

  const maxChoices = spec.records.reduce((max, record) => {
    const optionChoices = record.options.reduce(
      (optionMax, option) =>
        Math.max(optionMax, option.choices ? option.choices.length : 0),
      0,
    );
    const argumentChoices = record.arguments.reduce(
      (argumentMax, argument) =>
        Math.max(argumentMax, argument.choices ? argument.choices.length : 0),
      0,
    );
    return Math.max(max, optionChoices, argumentChoices);
  }, 0);

  let noChoicesBytes;
  if (maxChoices > 0) {
    const noChoicesSpec = limitSpecChoices(spec, 0);
    const noChoices = render(noChoicesSpec, spec.records.length);
    noChoicesBytes = Buffer.byteLength(noChoices);
    if (noChoicesBytes <= maxBytes) {
      let low = 0;
      let high = maxChoices;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const candidate = render(
          limitSpecChoices(spec, mid),
          spec.records.length,
        );
        if (Buffer.byteLength(candidate) <= maxBytes) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }
      return render(limitSpecChoices(spec, low), spec.records.length);
    }
  }

  const reducedSpec = maxChoices > 0 ? limitSpecChoices(spec, 0) : spec;
  return renderLargestFitting(
    (limit) => render(reducedSpec, limit),
    spec.records.length,
    noChoicesBytes ?? fullBytes,
    maxBytes,
  );
}

function renderLargestFitting(render, recordCount, fullBytes, maxBytes) {
  let limit =
    fullBytes === 0
      ? recordCount
      : Math.floor((recordCount * maxBytes) / fullBytes);
  limit = Math.max(0, Math.min(limit, recordCount));

  while (limit > 0) {
    const candidate = render(limit);
    const candidateBytes = Buffer.byteLength(candidate);
    if (candidateBytes <= maxBytes) return candidate;
    const next = Math.min(
      limit - 1,
      Math.floor((limit * maxBytes) / candidateBytes),
    );
    limit = Math.max(0, next);
  }

  if (recordCount > 0) {
    const first = render(1);
    if (Buffer.byteLength(first) <= maxBytes) return first;
  }
  return render(0);
}

function limitSpecChoices(spec, limit) {
  return {
    executable: spec.executable,
    records: spec.records.map((record) => ({
      ...record,
      options: record.options.map((option) => ({
        ...option,
        choices: option.choices ? option.choices.slice(0, limit) : null,
      })),
      arguments: record.arguments.map((argument) => ({
        ...argument,
        choices: argument.choices ? argument.choices.slice(0, limit) : null,
      })),
    })),
  };
}

function renderScript(shell, spec, limit) {
  switch (shell) {
    case 'bash':
      return renderBash(spec, limit);
    case 'zsh':
      return renderZsh(spec, limit);
    case 'fish':
      return renderFish(spec, limit);
    case 'powershell':
      return renderPowerShell(spec, limit);
    default:
      throw new Error(`Unsupported completion shell '${shell}'`);
  }
}

function safeIdentifier(value) {
  return String(value).replace(/[^a-zA-Z0-9_]/g, '_');
}

function bashCase(key, arms, indent = '        ') {
  if (arms.length === 0) return '';
  let output = `${indent}case ${key} in\n`;
  for (const arm of arms) {
    output += `${indent}  ${arm.pattern})\n`;
    output += arm.lines.map((line) => `${indent}    ${line}`).join('\n');
    output += `\n${indent}    ;;\n`;
  }
  output += `${indent}esac\n`;
  return output;
}

function renderBash(spec, limit) {
  const records = includedRecords(spec, limit);
  const functionName = `_${safeIdentifier(spec.executable)}_completion`;
  const executable = quote(spec.executable, 'bash');

  const resolveArms = [];
  const skipArms = [];
  for (const record of records) {
    if (record.path) {
      for (const name of record.names) {
        resolveArms.push({
          pattern: quote(`${record.parentPath}:${name}`, 'bash'),
          lines: [`path=${quote(record.path, 'bash')}`, 'pos=0'],
        });
      }
    }
    for (const flag of valueFlags(record)) {
      skipArms.push({
        pattern: quote(`${record.path}:${flag}`, 'bash'),
        lines: ['skip=1', 'continue'],
      });
    }
  }

  const flagArms = [];
  const commandCandidates = new Map();
  const pendingArms = [];
  const choiceArms = [];
  const addCommandCandidates = (pattern, values) => {
    const existing = commandCandidates.get(pattern) || [];
    commandCandidates.set(pattern, existing.concat(values));
  };
  for (const record of records) {
    const flags = flattenFlags(record);
    const children = childNames(spec, record, limit);
    if (flags.length) {
      flagArms.push({
        pattern: quote(record.path, 'bash'),
        lines: [
          `cands=(${flags.map((flag) => quote(flag, 'bash')).join(' ')})`,
        ],
      });
    }
    if (children.length) {
      addCommandCandidates(`${record.path}:0`, children);
    }
    record.arguments.forEach((argument, index) => {
      if (!argument.choices) return;
      addCommandCandidates(`${record.path}:${index}`, argument.choices);
    });
    for (const flag of valueFlags(record)) {
      pendingArms.push({
        pattern: quote(`${record.path}:${flag}`, 'bash'),
        lines: ['pending=1'],
      });
    }
    for (const entry of choiceEntries(record)) {
      for (const flag of entry.flags) {
        choiceArms.push({
          pattern: quote(`${record.path}:${flag}`, 'bash'),
          lines: [
            `cands=(${entry.choices.map((value) => quote(value, 'bash')).join(' ')})`,
          ],
        });
      }
    }
  }
  const commandArms = [...commandCandidates].map(([pattern, values]) => ({
    pattern: quote(pattern, 'bash'),
    lines: [
      `cands=(${[...new Set(values)].map((value) => quote(value, 'bash')).join(' ')})`,
    ],
  }));

  let output = `# bash completion for ${spec.executable}\n`;
  output += `${functionName}() {\n`;
  output += `  local cur prev path word skip i pos pending c\n`;
  output += `  local -a cands=()\n`;
  output += `  COMPREPLY=()\n`;
  output += `  cur="\${COMP_WORDS[COMP_CWORD]}"\n`;
  output += `  prev="\${COMP_WORDS[COMP_CWORD-1]}"\n`;
  output += `  path=""\n`;
  output += `  skip=0\n`;
  output += `  pos=0\n`;
  output += `  pending=0\n\n`;
  output += `  for ((i = 1; i < COMP_CWORD; i++)); do\n`;
  output += `    word="\${COMP_WORDS[i]}"\n`;
  output += `    if (( skip )); then\n`;
  output += `      skip=0\n`;
  output += `      continue\n`;
  output += `    fi\n`;
  output += `    if [[ $word == -- ]]; then\n`;
  output += `      continue\n`;
  output += `    fi\n`;
  output += `    if [[ $word == -* ]]; then\n`;
  output += bashCase('"$path:$word"', skipArms, '      ');
  output += `      continue\n`;
  output += `    fi\n`;
  const resolveArmsWithDefault = resolveArms.concat([
    { pattern: '*', lines: ['pos=$((pos + 1))'] },
  ]);
  output += bashCase('"$path:$word"', resolveArmsWithDefault, '    ');
  output += `  done\n\n`;

  output += `  if [[ $cur == --*=* ]]; then\n`;
  output += `    word="\${cur%%=*}"\n`;
  output += bashCase('"$path:$word"', choiceArms, '    ');
  output += `    if (( \${#cands[@]} )); then\n`;
  output += `      for c in "\${cands[@]}"; do\n`;
  output += `        if [[ $c == "\${cur#*=}"* ]]; then\n`;
  output += `          COMPREPLY+=("$word=$c")\n`;
  output += `        fi\n`;
  output += `      done\n`;
  output += `      return 0\n`;
  output += `    fi\n`;
  output += `  fi\n\n`;

  output += `  if [[ $prev == -* ]]; then\n`;
  const pendingArmsWithAction = pendingArms.concat([
    { pattern: '*', lines: [] },
  ]);
  output += bashCase('"$path:$prev"', pendingArmsWithAction, '    ');
  output += bashCase('"$path:$prev"', choiceArms, '    ');
  output += `  fi\n`;
  output += `  if (( pending )) && (( \${#cands[@]} == 0 )); then\n`;
  output += `    return 0\n`;
  output += `  fi\n\n`;

  output += `  if (( \${#cands[@]} == 0 )); then\n`;
  output += `    if [[ $cur == -* ]]; then\n`;
  output += bashCase('"$path"', flagArms, '      ');
  output += `    else\n`;
  output += bashCase('"$path:$pos"', commandArms, '      ');
  output += `    fi\n`;
  output += `  fi\n\n`;
  output += `  if (( \${#cands[@]} )); then\n`;
  output += `    for c in "\${cands[@]}"; do\n`;
  output += `      if [[ $c == "$cur"* ]]; then\n`;
  output += `        COMPREPLY+=("$c")\n`;
  output += `      fi\n`;
  output += `    done\n`;
  output += `  fi\n`;
  output += `  return 0\n`;
  output += `}\n`;
  output += `complete -o default -F ${functionName} -- ${executable}\n`;
  return output;
}

function renderZsh(spec, limit) {
  const records = includedRecords(spec, limit);
  const functionName = `_${safeIdentifier(spec.executable)}`;

  const resolveArms = [];
  const skipArms = [];
  for (const record of records) {
    if (record.path) {
      for (const name of record.names) {
        resolveArms.push({
          pattern: quote(`${record.parentPath}:${name}`, 'zsh'),
          lines: [`path=${quote(record.path, 'zsh')}`, 'pos=0'],
        });
      }
    }
    for (const flag of valueFlags(record)) {
      skipArms.push({
        pattern: quote(`${record.path}:${flag}`, 'zsh'),
        lines: ['skip=1', 'continue'],
      });
    }
  }

  const flagArms = [];
  const commandCandidates = new Map();
  const pendingArms = [];
  const choiceArms = [];
  const addCommandCandidates = (pattern, values) => {
    const existing = commandCandidates.get(pattern) || [];
    commandCandidates.set(pattern, existing.concat(values));
  };
  for (const record of records) {
    const flags = flattenFlags(record);
    const children = childNames(spec, record, limit);
    if (flags.length) {
      flagArms.push({
        pattern: quote(record.path, 'zsh'),
        lines: [`cands=(${flags.map((flag) => quote(flag, 'zsh')).join(' ')})`],
      });
    }
    if (children.length) {
      addCommandCandidates(`${record.path}:0`, children);
    }
    record.arguments.forEach((argument, index) => {
      if (!argument.choices) return;
      addCommandCandidates(`${record.path}:${index}`, argument.choices);
    });
    for (const flag of valueFlags(record)) {
      pendingArms.push({
        pattern: quote(`${record.path}:${flag}`, 'zsh'),
        lines: ['pending=1'],
      });
    }
    for (const entry of choiceEntries(record)) {
      for (const flag of entry.flags) {
        choiceArms.push({
          pattern: quote(`${record.path}:${flag}`, 'zsh'),
          lines: [
            `cands=(${entry.choices.map((value) => quote(value, 'zsh')).join(' ')})`,
          ],
        });
      }
    }
  }
  const commandArms = [...commandCandidates].map(([pattern, values]) => ({
    pattern: quote(pattern, 'zsh'),
    lines: [
      `cands=(${[...new Set(values)].map((value) => quote(value, 'zsh')).join(' ')})`,
    ],
  }));

  let output = `#compdef ${spec.executable}\n\n`;
  output += `${functionName}() {\n`;
  output += `  local cur prev path word skip i pos pending c\n`;
  output += `  local -a cands=() matches=()\n`;
  output += `  cur="\${words[CURRENT]}"\n`;
  output += `  prev="\${words[CURRENT-1]}"\n`;
  output += `  path=""\n`;
  output += `  skip=0\n`;
  output += `  pos=0\n`;
  output += `  pending=0\n\n`;
  output += `  for ((i = 2; i < CURRENT; i++)); do\n`;
  output += `    word="\${words[i]}"\n`;
  output += `    if (( skip )); then\n`;
  output += `      skip=0\n`;
  output += `      continue\n`;
  output += `    fi\n`;
  output += `    if [[ $word == -- ]]; then\n`;
  output += `      continue\n`;
  output += `    fi\n`;
  output += `    if [[ $word == -* ]]; then\n`;
  output += bashCase('"$path:$word"', skipArms, '      ');
  output += `      continue\n`;
  output += `    fi\n`;
  const resolveArmsWithDefault = resolveArms.concat([
    { pattern: '*', lines: ['pos=$((pos + 1))'] },
  ]);
  output += bashCase('"$path:$word"', resolveArmsWithDefault, '    ');
  output += `  done\n\n`;

  output += `  if [[ $cur == --*=* ]]; then\n`;
  output += `    word="\${cur%%=*}"\n`;
  output += bashCase('"$path:$word"', choiceArms, '    ');
  output += `    if (( \${#cands[@]} )); then\n`;
  output += `      for c in "\${cands[@]}"; do\n`;
  output += `        if [[ $c == "\${cur#*=}"* ]]; then\n`;
  output += `          matches+=("$word=$c")\n`;
  output += `        fi\n`;
  output += `      done\n`;
  output += `      compadd -- "\${matches[@]}"\n`;
  output += `      return 0\n`;
  output += `    fi\n`;
  output += `  fi\n\n`;

  output += `  if [[ $prev == -* ]]; then\n`;
  const pendingArmsWithAction = pendingArms.concat([
    { pattern: '*', lines: [] },
  ]);
  output += bashCase('"$path:$prev"', pendingArmsWithAction, '    ');
  output += bashCase('"$path:$prev"', choiceArms, '    ');
  output += `  fi\n`;
  output += `  if (( pending )) && (( \${#cands[@]} == 0 )); then\n`;
  output += `    _files\n`;
  output += `    return 0\n`;
  output += `  fi\n\n`;

  output += `  if (( \${#cands[@]} == 0 )); then\n`;
  output += `    if [[ $cur == -* ]]; then\n`;
  output += bashCase('"$path"', flagArms, '      ');
  output += `    else\n`;
  output += bashCase('"$path:$pos"', commandArms, '      ');
  output += `    fi\n`;
  output += `  fi\n\n`;
  output += `  if (( \${#cands[@]} )); then\n`;
  output += `    compadd -- "\${cands[@]}"\n`;
  output += `  else\n`;
  output += `    _files\n`;
  output += `  fi\n`;
  output += `}\n`;
  output += `${functionName} "$@"\n`;
  return output;
}

function renderFish(spec, limit) {
  const records = includedRecords(spec, limit);
  const executable = quote(spec.executable, 'fish');
  const pathFunction = `__${safeIdentifier(spec.executable)}_path`;
  const pathIs = `${pathFunction}_is`;
  const prevIs = `__${safeIdentifier(spec.executable)}_prev_is`;

  const resolveArms = [];
  const skipArms = [];
  for (const record of records) {
    if (record.path) {
      for (const name of record.names) {
        resolveArms.push({
          pattern: quote(`${record.parentPath}:${name}`, 'fish'),
          lines: [`set path ${quote(record.path, 'fish')}`, 'set pos 0'],
        });
      }
    }
    for (const flag of valueFlags(record)) {
      skipArms.push({
        pattern: quote(`${record.path}:${flag}`, 'fish'),
        lines: ['set skip 1'],
      });
    }
  }

  let output = `# fish completion for ${spec.executable}\n`;
  output += `function ${pathFunction}\n`;
  output += `    set -l tokens (commandline -opc)\n`;
  output += `    set -l path ""\n`;
  output += `    set -l skip 0\n`;
  output += `    if test (count $tokens) -le 1\n`;
  output += `        echo "$path"\n`;
  output += `        return 0\n`;
  output += `    end\n`;
  output += `    for word in $tokens[2..-1]\n`;
  output += `        if test $skip -eq 1\n`;
  output += `            set skip 0\n`;
  output += `            continue\n`;
  output += `        end\n`;
  output += `        if test "$word" = "--"\n`;
  output += `            continue\n`;
  output += `        end\n`;
  output += `        if string match -q -- "-*" "$word"\n`;
  output += fishSwitch('"$path:$word"', skipArms, '            ');
  output += `            continue\n`;
  output += `        end\n`;
  output += fishSwitch(
    '"$path:$word"',
    resolveArms.concat([{ pattern: '*', lines: ['set pos (math $pos + 1)'] }]),
    '        ',
  );
  output += `    end\n`;
  output += `    echo "$path"\n`;
  output += `end\n\n`;

  output += `function ${pathIs}\n`;
  output += `    test (${pathFunction}) = "$argv[1]"\n`;
  output += `end\n\n`;
  output += `function ${prevIs}\n`;
  output += `    set -l tokens (commandline -opc)\n`;
  output += `    if test (count $tokens) -gt 0\n`;
  output += `        test "$tokens[-1]" = "$argv[1]"\n`;
  output += `    else\n`;
  output += `        return 1\n`;
  output += `    end\n`;
  output += `end\n\n`;

  for (const record of records) {
    const pathCondition = `${pathIs} ${quote(record.path, 'fish')}`;
    const flags = flattenFlags(record);
    const children = childNames(spec, record, limit);
    if (children.length) {
      output += `complete -c ${executable} -f -n ${quote(pathCondition, 'fish')} -a ${quote(children.join(' '), 'fish')}\n`;
    }
    if (flags.length) {
      output += `complete -c ${executable} -f -n ${quote(pathCondition, 'fish')} -a ${quote(flags.join(' '), 'fish')}\n`;
    }
    for (const entry of choiceEntries(record)) {
      for (const flag of entry.flags) {
        const valueCondition = `${pathCondition}; and ${prevIs} ${quote(flag, 'fish')}`;
        output += `complete -c ${executable} -f -n ${quote(valueCondition, 'fish')} -a ${quote(entry.choices.join(' '), 'fish')}\n`;
      }
    }
    for (const argument of record.arguments) {
      if (!argument.choices) continue;
      output += `complete -c ${executable} -f -n ${quote(pathCondition, 'fish')} -a ${quote(argument.choices.join(' '), 'fish')}\n`;
    }
  }
  return output;
}

function fishSwitch(key, arms, indent) {
  if (arms.length === 0) return '';
  let output = `${indent}switch ${key}\n`;
  for (const arm of arms) {
    output += `${indent}    case ${arm.pattern}\n`;
    for (const line of arm.lines) {
      output += `${indent}        ${line}\n`;
    }
  }
  output += `${indent}end\n`;
  return output;
}

function renderPowerShell(spec, limit) {
  const records = includedRecords(spec, limit);
  const executable = quote(spec.executable, 'powershell');

  const resolveArms = [];
  const skipArms = [];
  for (const record of records) {
    if (record.path) {
      for (const name of record.names) {
        resolveArms.push({
          pattern: quote(`${record.parentPath}:${name}`, 'powershell'),
          lines: [`$path = ${quote(record.path, 'powershell')}`],
        });
      }
    }
    for (const flag of valueFlags(record)) {
      skipArms.push({
        pattern: quote(`${record.path}:${flag}`, 'powershell'),
        lines: ['$skip = $true'],
      });
    }
  }

  let output = `# powershell completion for ${spec.executable}\n`;
  output += `Register-ArgumentCompleter -Native -CommandName ${executable} -ScriptBlock {\n`;
  output += `    param($wordToComplete, $commandAst, $cursorPosition)\n`;
  output += `    $path = ''\n`;
  output += `    $prev = ''\n`;
  output += `    $skip = $false\n`;
  output += `    $elements = @($commandAst.CommandElements)\n`;
  output += `    for ($i = 1; $i -lt ($elements.Count - 1); $i++) {\n`;
  output += `        $word = $elements[$i].ToString()\n`;
  output += `        if ($skip) { $skip = $false; continue }\n`;
  output += `        if ($word -eq '--') { continue }\n`;
  output += `        if ($word.StartsWith('-')) {\n`;
  output += powerShellSwitch('"${path}:$word"', skipArms, '            ');
  output += `            continue\n`;
  output += `        }\n`;
  output += powerShellSwitch('"${path}:$word"', resolveArms, '        ');
  output += `    }\n`;
  output += `    if ($elements.Count -gt 1) { $prev = $elements[$elements.Count - 2].ToString() }\n`;
  output += `    $candidates = @()\n`;
  output += `    if ($wordToComplete -like '-*') {\n`;
  output += powerShellSwitch('$path', powerShellFlagArms(records), '        ');
  output += `    } else {\n`;
  output += powerShellSwitch(
    '$path',
    powerShellCommandArms(spec, records, limit),
    '        ',
  );
  output += `    }\n`;
  for (const record of records) {
    for (const entry of choiceEntries(record)) {
      for (const flag of entry.flags) {
        output += `    if ($path -eq ${quote(record.path, 'powershell')} -and $prev -eq ${quote(flag, 'powershell')}) { $candidates = @(${entry.choices.map((value) => quote(value, 'powershell')).join(', ')}) }\n`;
      }
    }
  }
  output += `    $candidates | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {\n`;
  output += `        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)\n`;
  output += `    }\n`;
  output += `}\n`;
  return output;
}

function powerShellFlagArms(records) {
  return records
    .map((record) => {
      const flags = flattenFlags(record);
      if (!flags.length) return null;
      return {
        pattern: quote(record.path, 'powershell'),
        lines: [
          `$candidates = @(${flags.map((flag) => quote(flag, 'powershell')).join(', ')})`,
        ],
      };
    })
    .filter(Boolean);
}

function powerShellCommandArms(spec, records, limit) {
  const candidates = new Map();
  const addCandidates = (path, values) => {
    const existing = candidates.get(path) || [];
    candidates.set(path, existing.concat(values));
  };
  for (const record of records) {
    const children = childNames(spec, record, limit);
    if (children.length) {
      addCandidates(record.path, children);
    }
    for (const argument of record.arguments) {
      if (!argument.choices) continue;
      addCandidates(record.path, argument.choices);
    }
  }
  return [...candidates].map(([path, values]) => ({
    pattern: quote(path, 'powershell'),
    lines: [
      `$candidates = @(${[...new Set(values)].map((value) => quote(value, 'powershell')).join(', ')})`,
    ],
  }));
}

function powerShellSwitch(key, arms, indent) {
  if (arms.length === 0) return '';
  let output = `${indent}switch (${key}) {\n`;
  for (const arm of arms) {
    output += `${indent}    ${arm.pattern} {\n`;
    for (const line of arm.lines) {
      output += `${indent}        ${line}\n`;
    }
    output += `${indent}    }\n`;
  }
  output += `${indent}}\n`;
  return output;
}
