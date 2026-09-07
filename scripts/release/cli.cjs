'use strict';

const fs = require('node:fs');
const path = require('node:path');

function parseArgs(args, allowed, required = []) {
  const options = Object.create(null);
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!allowed.includes(flag)) throw new Error('Unknown release argument');
    if (Object.hasOwn(options, flag)) throw new Error('Repeated release argument');
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw new Error('Missing release argument value');
    options[flag] = args[i + 1];
  }
  for (const flag of required) {
    if (!options[flag]) throw new Error('Required release argument is missing: ' + flag);
  }
  return options;
}

function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function main(run) {
  try {
    run();
  } catch (error) {
    console.error('release: ' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, writeJSON, main };
