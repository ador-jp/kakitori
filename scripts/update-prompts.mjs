import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const meta = JSON.parse(fs.readFileSync(path.join(root, 'public/data/meta.json'), 'utf8'));
const joyo = new Set(meta.joyo);
const promptsPath = path.join(root, 'public/data/prompts.json');
const prompts = JSON.parse(fs.readFileSync(promptsPath, 'utf8'));
const unregistered = meta.joyo.filter(char => !Object.hasOwn(prompts, char));
if (!unregistered.length) {
  console.log(`全${meta.joyo.length}字の問題が登録済みです。`);
  process.exit(0);
}
const response = await fetch('https://www.bunka.go.jp/kokugo_nihongo/sisaku/joho/joho/kijun/naikaku/kanji/joyokanjisakuin/');
if (!response.ok) throw new Error(`文化庁の常用漢字表を取得できませんでした: ${response.status}`);
const html = new TextDecoder('shift_jis').decode(await response.arrayBuffer());
const text = value => value.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
for (const row of html.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
  const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(match => text(match[1]));
  if (cells.length < 3) continue;
  const char = [...cells[0]].find(value => joyo.has(value));
  if (!char || Object.hasOwn(prompts, char)) continue;
  const readings = cells[1].split('\n').map(value => value.trim());
  const examples = cells[2].split('\n').map(value => value.trim());
  const notes = (cells[3] || '').split('\n').map(value => value.trim());
  const choices = readings.map((reading, index) => ({ reading, examples: (examples[index] || notes[index] || '').split('，').filter(example => example.includes(char)) })).filter(choice => choice.reading && choice.examples.length);
  const choice = choices.find(item => /[ぁ-ゖ]/.test(item.reading) && item.examples.some(example => [...example].length > 1)) || choices.find(item => item.examples.some(example => [...example].length > 1)) || choices.find(item => /[ぁ-ゖ]/.test(item.reading)) || choices[0];
  if (choice) prompts[char] = { reading: choice.reading, example: choice.examples.find(example => [...example].length > 1) || choice.examples[0] };
}
const missing = unregistered.filter(char => !Object.hasOwn(prompts, char));
if (missing.length) throw new Error(`問題データがありません: ${missing.join('')}`);
const entries = Object.entries(prompts).map(([char, prompt]) => `  ${JSON.stringify(char)}: ${JSON.stringify(prompt)}`);
fs.writeFileSync(promptsPath, `{\n${entries.join(',\n')}\n}\n`);
console.log(`文化庁「常用漢字表」から${unregistered.length}字の用例を補いました。例文を短い文に整えてください。`);
